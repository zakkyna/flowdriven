import { dirname } from "node:path";
import type { RunnerTopic } from "@flowdriven/contracts";
import { DEFAULT_KEEPER } from "@flowdriven/contracts/v1";
import { afterEach, expect, test, vi } from "vitest";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import * as engineModule from "../engine.ts";
import type { HarnessAdapter, StepRequest } from "../harness.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { RunRow } from "../storage.ts";
import { gate, OK } from "../test-helpers/flows.ts";
import { makeFlow } from "../test-helpers/review-flow.ts";
import { cleanup as cleanupFolders, tempPath } from "../test-helpers/tmp.ts";
import { readKeeperSettings, wireKeeper } from "./keeper-wiring.ts";
import { createRunnerService } from "./service.ts";

const NOW = "2026-11-11T09:00:00.000Z";
const cleanup: (() => void)[] = [];
const probes = {
  refresh: async () => {},
  availableMb: () => 8000,
  pressureLevel: () => 1,
  groupRssMb: () => undefined,
  totalMb: () => 16000,
};
afterEach(() => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0)) close();
  cleanupFolders();
});
async function rig(reportCall = false) {
  const store = await openSqliteStore(":memory:");
  const latch = gate();
  const marks: RunnerTopic[] = [];
  const inner: HarnessAdapter = {
    id: "claude-code",
    name: "Claude Code",
    runStep: async () => {
      await latch.wait();
      return reportCall ? { ...OK, call: { models: [], turns: 1, wallMs: 1, limits: [] } } : OK;
    },
    judge: async () => ({ verdict: "passed", reasons: "ok", evidence: "" }),
    replan: async () => undefined,
    probe: async () => ({ ok: true, detail: "" }),
  };
  const again = () => {
    const wired = wireKeeper({
      store,
      now: () => new Date(NOW),
      harness: inner,
      probes,
      every: () => () => {},
      markChanged: (t) => marks.push(t),
    });
    cleanup.unshift(() => wired.keeper.stop());
    return wired;
  };
  cleanup.push(() => store.close());
  const wired = again();
  const run = (id: string, over: Partial<RunRow> = {}): RunRow => ({
    id,
    flowId: "f",
    flowHash: "h",
    flowVersion: "1.0.0",
    state: "running",
    project: "/p",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: NOW,
    ...over,
  });
  const req = (runId: string): StepRequest => ({
    runId,
    stepId: "a",
    itemKey: "",
    attempt: 1,
    replan: false,
    kind: "worker",
    title: "t",
    instructions: "i",
    uses: [],
    project: "/p",
    requirements: [],
    outputs: [],
    maxDurationMs: 1000,
    signal: new AbortController().signal,
  });
  return { store, wired, again, marks, gate: latch, req, run };
}

test("settings default, junk gives the floor, and a stored change applies at the next decision", async () => {
  const w = await rig();
  expect(readKeeperSettings(w.store)).toEqual(DEFAULT_KEEPER);
  w.store.putSetting("keeper", { ceiling: "many" });
  expect(readKeeperSettings(w.store).ceiling).toBe(1);
  w.store.putSetting("keeper", { ceiling: 1 });
  expect(w.wired.keeper.snapshot().ceiling).toBe(1);
});
test("a run with a trigger other than manual is class 2 and waits at the stored weekly line; the owner's run goes on", async () => {
  const w = await rig();
  const far = Date.parse(NOW) / 1000 + 86400;
  w.store.createRun(w.run("own"));
  w.store.createRun(w.run("trig", { trigger: { kind: "schedule" } }));
  w.store.putSetting("quota:claude-code", { sevenDay: { utilization: 0.95, resetsAt: far } });
  const k = w.again();
  const own = k.harness.runStep(w.req("own"));
  const trig = k.harness.runStep(w.req("trig"));
  await k.keeper.settled();
  expect(k.keeper.snapshot().rows.map((r) => `${r.ticket.runId}:${r.state}:${r.ticket.cls}`)).toEqual([
    "own:running:1",
    "trig:waiting:2",
  ]);
  w.gate.release();
  await own;
  k.keeper.stop();
  await trig;
});
test("the weight is the largest recent peak times 1.25, else the default", async () => {
  const w = await rig();
  for (const id of ["r1", "r2", "r3"]) w.store.createRun(w.run(id));
  const row = (runId: string, peak: number) => ({
    at: NOW,
    runId,
    stepId: "a",
    itemKey: "",
    attempt: 1,
    kind: "worker" as const,
    harness: "claude-code",
    models: [],
    turns: 0,
    wallMs: 1,
    queuedMs: 0,
    memoryPeakMb: peak,
    exit: "ok" as const,
  });
  w.store.addUsage(row("r1", 100));
  w.store.addUsage(row("r2", 200));
  void w.wired.harness.runStep(w.req("r3"));
  await w.wired.keeper.settled();
  expect(w.wired.keeper.snapshot().rows.at(0)?.ticket.weightMb).toBe(250);
  void w.wired.harness.runStep({ ...w.req("r3"), stepId: "b" });
  await w.wired.keeper.settled();
  expect(w.wired.keeper.snapshot().rows.at(1)?.ticket.weightMb).toBe(200);
  w.gate.release();
  w.gate.release();
});
test("a change of the queue marks the runs topic, and waiting changes no run state", async () => {
  const w = await rig();
  w.store.putSetting("keeper", { ceiling: 1 });
  for (const id of ["r1", "r2"]) w.store.createRun(w.run(id));
  void w.wired.harness.runStep(w.req("r1"));
  void w.wired.harness.runStep(w.req("r2"));
  await w.wired.keeper.settled();
  expect(w.wired.keeper.waitingOf("r2")).toHaveLength(1);
  expect(w.marks).toContain("runs");
  expect(w.store.getRun("r2")?.state).toBe("running");
  w.gate.release();
  w.gate.release();
});

test("a stored keeper value that does not parse gives a ceiling of 1, never the default of 4", async () => {
  const w = await rig();
  w.store.putSetting("keeper", { ceiling: "many" });
  expect(readKeeperSettings(w.store)).toEqual({
    ...DEFAULT_KEEPER,
    ceiling: 1,
    quotaLines: { fiveHour: 0.9, sevenDay: 0.9 },
  });
  expect(w.wired.keeper.snapshot().ceiling).toBe(1);
});

test("invalid settings are audited once when the keeper starts", async () => {
  const w = await rig();
  w.store.putSetting("keeper", { ceiling: "bad" });
  w.again();
  expect(w.store.listAudit().filter((entry) => entry.kind === "keeper_settings_invalid")).toMatchObject([
    { detail: "The stored keeper settings could not be read; the ceiling is 1 until they are saved again." },
  ]);
});

test("a malformed stored quota row is dropped and the service still starts", async () => {
  const w = await rig();
  w.store.putSetting("quota:claude-code", { sevenDay: "invalid" });
  const k = w.again();
  expect(w.store.getSetting("quota:claude-code")).toBeUndefined();
  expect(k.keeper.snapshot().ceiling).toBe(DEFAULT_KEEPER.ceiling);
  w.store.createRun(w.run("r1"));
  void k.harness.runStep(w.req("r1"));
  await k.keeper.settled();
  expect(k.keeper.snapshot().rows.at(0)?.state).toBe("running");
  w.gate.release();
});

test("TC-j31-22 extra Codex adapter reloads its quota and backs off independently", async () => {
  const w = await rig();
  const codex: HarnessAdapter = {
    id: "codex",
    name: "Codex",
    async runStep() {
      return { exit: "quota", outputs: {}, text: "" };
    },
    async judge() {
      return { verdict: "failed", reasons: "", evidence: "" };
    },
    async probe() {
      return { ok: false, detail: "" };
    },
    async replan() {
      return undefined;
    },
  };
  const id = "codex-run";
  w.store.createRun(w.run(id));
  const far = Date.parse(NOW) / 1000 + 120;
  w.store.putSetting("quota:codex", { fiveHour: { utilization: 0.5, resetsAt: far } });
  const { keeper, keptFor } = wireKeeper({
    store: w.store,
    now: () => new Date(NOW),
    harness: w.wired.harness,
    extra: [codex],
    probes: w.wired.probes,
    every: () => () => {},
  });
  try {
    expect(keeper.quotaOf("codex").fiveHour).toMatchObject({ utilization: 0.5, resetsAt: far });
    expect((await keptFor("codex")?.runStep(w.req(id)))?.exit).toBe("quota");
    expect(keeper.quotaOf("codex").rejectedUntil).toBeGreaterThan(Date.parse(NOW));
    expect(keeper.quotaOf("claude-code").rejectedUntil).toBeUndefined();
  } finally {
    keeper.stop();
  }
});

test("B-24.T8 retains billing from the start of a call", async () => {
  const w = await rig(true);
  w.store.createRun(w.run("billing"));
  const row = { id: "claude-code", state: "ready" as const, stateAt: NOW };
  w.store.putHarnessState({ ...row, billing: "plan" });
  const pending = w.wired.harness.runStep(w.req("billing"));
  await w.wired.keeper.settled();
  w.store.putHarnessState({ ...row, billing: "per_use" });
  w.gate.release();
  await pending;
  expect(w.store.listUsage({ runId: "billing" })).toMatchObject([{ billing: "plan" }]);
});

test("B-24.T8 rechecks billing after waiting for a keeper slot", async () => {
  const w = await rig();
  w.store.createRun(w.run("first"));
  w.store.createRun(w.run("second"));
  w.store.putSetting("keeper", { ceiling: 1 });
  let allow = true;
  let calls = 0;
  const inner: HarnessAdapter = {
    id: "codex",
    name: "Codex",
    runStep: async () => {
      calls++;
      await w.gate.wait();
      return OK;
    },
    judge: async () => ({ verdict: "passed", reasons: "", evidence: "" }),
    replan: async () => undefined,
    probe: async () => ({ ok: true, detail: "" }),
  };
  const wired = wireKeeper({
    store: w.store,
    now: () => new Date(NOW),
    harness: inner,
    probes: w.wired.probes,
    every: () => () => {},
    checkBeforeCall: async () => allow,
  });
  try {
    const first = wired.harness.runStep(w.req("first"));
    await wired.keeper.settled();
    const second = wired.harness.runStep(w.req("second"));
    const rejected = expect(second).rejects.toThrow();
    await wired.keeper.settled();
    expect(calls).toBe(1);
    allow = false;
    w.gate.release();
    await first;
    await rejected;
    expect(calls).toBe(1);
  } finally {
    wired.keeper.stop();
  }
});

async function spendingRig(
  ceiling: number,
  { judge = false, suppliedBrain = false, persistent = false } = {},
) {
  const dataDir = dirname(tempPath());
  const db = persistent ? tempPath() : ":memory:";
  let store = await openSqliteStore(db);
  const finish = gate();
  const workers: { runId: string; spent: number }[] = [];
  const judges: string[] = [];
  const chats: string[] = [];
  const call = { models: [], turns: 1, wallMs: 1, limits: [], costUsd: 6 };
  const chat = async ({ chatId }: { chatId: string }) => {
    chats.push(chatId);
    await finish.wait();
    return {
      exit: "ok" as const,
      text: JSON.stringify({ intent: "answer", reply: "Hi", language: "en" }),
      call,
    };
  };
  const harness: HarnessAdapter = {
    id: "claude-code",
    name: "Claude Code",
    async runStep(req) {
      const spent = store.listUsage().reduce((total, row) => total + (row.costUsd ?? 0), 0);
      workers.push({ runId: req.runId, spent });
      await finish.wait();
      return { ...OK, call };
    },
    async judge(req) {
      judges.push(req.runId);
      return { verdict: "passed", reasons: "", evidence: "x" };
    },
    replan: async () => undefined,
    probe: async () => ({ ok: true, detail: "" }),
    chat,
  };
  // The injected adapter has no real readiness probe. Keep the live engine and keeper wiring.
  const createEngine = engineModule.createEngine;
  const makeService = () => {
    const readiness = vi
      .spyOn(engineModule, "createEngine")
      .mockImplementationOnce((deps) => createEngine({ ...deps, readiness: () => ({ ready: true }) }));
    const service = createRunnerService({
      store,
      mode: "live",
      harness,
      ...(suppliedBrain ? { brain: chat } : {}),
      dataDir,
      env: { PATH: "", HOME: dataDir },
      agents: {
        extraDirs: [],
        ...(suppliedBrain
          ? { catalog: AGENT_CATALOG.map((entry) => ({ ...entry, toolFreeChat: true })) }
          : {}),
      },
      readBilling: async (id) => store.getHarnessState(id)?.billing ?? "unknown",
      now: () => new Date(NOW),
      zone: "UTC",
      keeper: { probes, every: () => () => {} },
    });
    readiness.mockRestore();
    return service;
  };
  const service = makeService();
  cleanup.push(() => {
    service.stop();
  });
  cleanup.push(() => store.close());
  store.putSetting("agentPermission", "on");
  store.putSetting("keeper", { ceiling });
  store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
  const billAs = (billing: "plan" | "per_use") =>
    store.putHarnessState({ id: harness.id, state: "ready", stateAt: NOW, billing });
  billAs("per_use");
  const start = (index: number) => {
    const flow = makeFlow(
      [
        {
          id: "work",
          do: "worker",
          instructions: "Work",
          limits: { max_duration: "1m" },
          checks: judge ? [{ type: "judge", rubric: "rubric.md" }] : [{ type: "contains", pattern: "x" }],
        },
      ],
      { id: `local.spending-${index}` },
    );
    service.engine.registerFlow(flow, `sha256:${"a".repeat(64)}`, judge ? { "rubric.md": "Look for x" } : {});
    return service.engine.beginStart(flow.id, { project: dataDir });
  };
  const queueEight = async () => {
    const runs = Array.from({ length: 8 }, (_, index) => start(index));
    await vi.waitFor(() => {
      expect(workers).toHaveLength(ceiling);
      expect(runs.filter(({ run }) => service.engine.waitingOf(run.id).steps.length > 0)).toHaveLength(
        8 - ceiling,
      );
    }, WAIT);
    return runs;
  };
  const waitForPause = () =>
    vi.waitFor(() => {
      expect(store.getSetting("spending-pause")).toMatchObject({ state: "pending" });
    }, WAIT);
  const sendChat = async () => {
    const { chatId } = (await service.call("chats.create", {})) as { chatId: string };
    const { messageId } = (await service.call("chats.send", { chatId, text: "Hello" })) as {
      messageId: string;
    };
    return { chatId, messageId };
  };
  return {
    store,
    service,
    async restart() {
      service.stop();
      store.close();
      store = await openSqliteStore(db);
      const restarted = makeService();
      cleanup.unshift(() => restarted.stop());
      return { service: restarted, store };
    },
    workers,
    judges,
    chats,
    finish,
    start,
    queueEight,
    waitForPause,
    billAs,
    sendChat,
  };
}

const WAIT = { timeout: 1000, interval: 10 };

async function pausedAtRestart(judge = false) {
  const w = await spendingRig(1, { judge, persistent: true });
  const paid = w.start(0);
  await vi.waitFor(() => expect(w.workers).toHaveLength(1), WAIT);
  const next = w.start(1);
  await vi.waitFor(() => expect(w.service.engine.waitingOf(next.run.id).steps).toHaveLength(1), WAIT);
  w.finish.release();
  await vi.waitFor(() => expect(w.workers).toHaveLength(2), WAIT);
  const paused = judge ? paid : w.start(2);
  w.finish.release();
  const runId = paused.run.id;
  await vi.waitFor(() => {
    expect(w.store.getRun(runId)).toMatchObject({
      state: "waiting_approval",
      cause: { code: "spending_limit" },
    });
  }, WAIT);
  return { w, runId };
}

test("R-6 a raised spending limit resumes the persisted worker once and records the restart", async () => {
  const { w, runId } = await pausedAtRestart();
  const { service, store } = await w.restart();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  const first = service.start().settled;
  const second = service.start().settled;
  w.finish.release();
  await Promise.all([first, second]);
  expect(store.getRun(runId)?.state).toBe("done");
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(1);
  expect(store.getStep(runId, "work")?.attempts).toMatchObject([{ number: 1, exit: "ok" }]);
  const audit = await service.call("audit.list", { runId });
  expect(audit).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "run_continued_after_restart", runId })]),
  );
  expect(
    store.listAuditRecords({ runId }).filter((row) => row.kind === "run_continued_after_restart"),
  ).toHaveLength(1);
});

test("R-6 the same limit keeps the run paused with its reason in Activity", async () => {
  const { w, runId } = await pausedAtRestart();
  const { service } = await w.restart();
  await service.start().settled;
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(0);
  expect(await service.call("activity.summary", {})).toMatchObject({
    needsYou: expect.arrayContaining([
      expect.objectContaining({ decision: expect.objectContaining({ kind: "budget_raise" }) }),
    ]),
    running: expect.arrayContaining([
      expect.objectContaining({ id: runId, state: "waiting_approval", cause: { code: "spending_limit" } }),
    ]),
  });
});

test("R-6 a run left paused at restart continues after the limit is raised", async () => {
  const { w, runId } = await pausedAtRestart();
  const { service, store } = await w.restart();
  await service.start().settled;
  expect(store.getRun(runId)?.state).toBe("waiting_approval");
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(0);

  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  w.finish.release();
  await vi.waitFor(() => expect(store.getRun(runId)?.state).toBe("done"), WAIT);
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(1);
  expect(
    store.listAuditRecords({ runId }).filter((row) => row.kind === "run_continued_after_restart"),
  ).toHaveLength(1);
});

async function expiredDecisionAfterRestart() {
  const { w, runId } = await pausedAtRestart();
  const { service, store } = await w.restart();
  await service.start().settled;
  const pause = store.getSetting("spending-pause") as { state: string } | undefined;
  if (!pause) throw new Error("Missing spending pause");
  store.putSetting("spending-pause", { ...pause, state: "expired", resolvedVia: "expiry" });
  expect(store.getRun(runId)?.state).toBe("waiting_approval");
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(0);
  return { w, runId, service, store };
}

test("R-11(b) a run left paused at restart continues when the limit is raised after the decision expired", async () => {
  const { w, runId, service, store } = await expiredDecisionAfterRestart();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  w.finish.release();
  await vi.waitFor(() => expect(store.getRun(runId)?.state).toBe("done"), WAIT);
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(1);
});

test("R-11(b) a raise that stays below what was spent is checked and leaves the run paused", async () => {
  const { w, runId, service, store } = await expiredDecisionAfterRestart();
  const check = vi.spyOn(service.engine, "recoverSpendingPaused");
  await service.call("settings.update", { patch: { spendingLimit: 10.01 } });
  expect(check).toHaveBeenCalledTimes(1);
  await check.mock.results[0]?.value;
  expect(store.getRun(runId)?.state).toBe("waiting_approval");
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(0);
});

test("R-6 the paused run goes before a later run queued for the same flow", async () => {
  const { w, runId } = await pausedAtRestart();
  const paused = w.store.getRun(runId);
  if (!paused) throw new Error("Missing paused run");
  const later = w.service.engine.beginStart(paused.flowId, { project: paused.project });
  expect(later.run.state).toBe("queued");
  const { service, store } = await w.restart();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  w.finish.release();
  w.finish.release();
  await service.start().settled;
  expect(w.workers.slice(2).map(({ runId }) => runId)).toEqual([runId, later.run.id]);
  expect(store.getRun(later.run.id)?.state).toBe("done");
});

test("R-6 startup leaves approval, answer, login, and stopped or cancelled runs alone", async () => {
  const { w, runId } = await pausedAtRestart();
  const paused = w.store.getRun(runId);
  if (!paused) throw new Error("Missing paused run");
  for (const id of ["approval", "answer", "login", "cancelled"]) {
    w.store.createRun({
      ...paused,
      id,
      state: id === "login" ? "needs_login" : id === "cancelled" ? "stopped" : "waiting_approval",
    });
  }
  for (const [id, kind] of [
    ["approval", "result_sign_off"],
    ["answer", "ask"],
  ] as const) {
    w.store.createApproval({
      id: `ap-${id}`,
      runId: id,
      kind,
      stepId: "work",
      itemKey: "",
      state: "pending",
      summary: "Waiting for the owner",
      payload: kind === "ask" ? { question: "Which one?", options: [], maxPick: 1 } : "Review the result",
      approves: [],
      onExpiry: "fail",
      createdAt: NOW,
      expiresAt: "2026-11-12T09:00:00.000Z",
    });
  }
  await w.service.call("runs.stop", { runId });
  const { service, store } = await w.restart();
  const before = store.listRuns();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  await service.start().settled;
  expect(store.listRuns()).toEqual(before);
  expect(w.workers).toHaveLength(2);
});

test("R-6 a judge resumes after restart without rerunning its worker", async () => {
  const { w, runId } = await pausedAtRestart(true);
  w.store.updateRun(runId, {
    notes: [{ id: "late-note", text: "Use this next", at: NOW, state: "waiting", outside: false }],
  });
  const { service, store } = await w.restart();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  await service.start().settled;
  expect(store.getRun(runId)?.state).toBe("done");
  expect(w.judges.filter((id) => id === runId)).toHaveLength(1);
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(1);
  expect(store.getStep(runId, "work")?.attempts).toMatchObject([{ number: 1, exit: "ok" }]);
  expect(store.getRun(runId)?.notes).toMatchObject([{ id: "late-note", state: "not_used" }]);
  expect(store.listAuditRecords({ runId }).filter((row) => row.kind === "run_note_used")).toEqual([]);
});

test("R-6 a legacy judge pause with no saved output cannot replay the worker", async () => {
  const { w, runId } = await pausedAtRestart(true);
  const step = w.store.getStep(runId, "work");
  if (!step) throw new Error("Missing paused step");
  w.store.upsertStep({ ...step, spendingPause: undefined });
  const { service, store } = await w.restart();
  await service.call("settings.update", { patch: { spendingLimit: 25 } });
  await service.start().settled;
  expect(store.getRun(runId)).toMatchObject({ state: "waiting_approval", cause: { code: "spending_limit" } });
  expect(w.workers.filter((worker) => worker.runId === runId)).toHaveLength(1);
  expect(w.judges).not.toContain(runId);
});

test("B-24.T9 TC-SR9-01 one slot starts exactly two paid calls and shares one pause", async () => {
  const w = await spendingRig(1);
  const runs = await w.queueEight();
  w.finish.release();
  await vi.waitFor(() => expect(w.workers).toHaveLength(2), WAIT);
  w.finish.release();
  await vi.waitFor(() => {
    expect(w.workers).toHaveLength(2);
    expect(w.store.listRuns({ state: "waiting_approval" })).toHaveLength(6);
  }, WAIT);
  expect(w.store.listUsage()).toHaveLength(2);
  expect(await w.service.call("approvals.list", { state: "pending" })).toMatchObject([
    { kind: "budget_raise" },
  ]);
  for (const { run } of runs.filter(({ run }) => !w.workers.some(({ runId }) => runId === run.id))) {
    expect(w.store.getRun(run.id)?.cause).toEqual({ code: "spending_limit" });
    expect(w.store.getStep(run.id, "work", "")?.attempts).toEqual([]);
  }
});

test("B-24.T9 TC-SR9-01 four slots admit no paid call after recorded spend reaches the cap", async () => {
  const w = await spendingRig(4);
  const runs = await w.queueEight();
  w.finish.release();
  await vi.waitFor(() => expect(w.workers).toHaveLength(5), WAIT);
  w.finish.release();
  await vi.waitFor(() => {
    expect(w.workers.filter(({ spent }) => spent >= 10)).toEqual([]);
    expect(w.store.listRuns({ state: "waiting_approval" })).toHaveLength(3);
  }, WAIT);
  for (let i = 0; i < 3; i++) w.finish.release();
  await Promise.all(
    runs.filter(({ run }) => w.workers.some(({ runId }) => runId === run.id)).map(({ settled }) => settled),
  );
  expect(w.store.listUsage()).toHaveLength(5);
  expect(await w.service.call("approvals.list", { state: "pending" })).toMatchObject([
    { kind: "budget_raise" },
  ]);
});

test("B-24.T9 TC-SR9-05 raising the cap runs queued calls on their original attempt", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const w = await spendingRig(1);
  const runs = await w.queueEight();
  for (let i = 0; i < 2; i++) w.finish.release();
  await vi.waitFor(() => expect(w.store.listRuns({ state: "waiting_approval" })).toHaveLength(6), WAIT);
  expect(w.store.listUsage()).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(w.store.listRuns({ state: "waiting_approval" })).toHaveLength(6);
  await w.service.call("settings.update", { patch: { spendingLimit: 60 } });
  for (let i = 0; i < 6; i++) w.finish.release();
  expect((await Promise.all(runs.map(({ settled }) => settled))).map(({ state }) => state)).toEqual(
    Array(8).fill("done"),
  );
  expect(w.store.listUsage().map(({ attempt }) => attempt)).toEqual(Array(8).fill(1));
  for (const { run } of runs)
    expect(w.store.getStep(run.id, "work", "")?.attempts).toMatchObject([{ number: 1, exit: "ok" }]);
});

test("B-24.T9 TC-j25-33 Stop ends a paused run and its slot is free for plan billing", async () => {
  const w = await spendingRig(1, { suppliedBrain: true });
  const runs = await w.queueEight();
  for (let i = 0; i < 2; i++) w.finish.release();
  await w.waitForPause();
  const stopped = runs.find(({ run }) => w.store.getRun(run.id)?.state === "waiting_approval");
  if (!stopped) throw new Error("Missing paused run");
  w.store.putHarnessState({ id: "codex", state: "ready", stateAt: NOW, billing: "plan" });
  w.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
  const planChat = await w.sendChat();
  await vi.waitFor(() => expect(w.chats).toEqual([planChat.chatId]), WAIT);
  expect(w.store.getChat(planChat.chatId)?.agent).toBe("codex");
  await w.service.call("runs.stop", { runId: stopped.run.id });
  expect((await stopped.settled).state).toBe("stopped");
  expect(w.store.getStep(stopped.run.id, "work", "")?.attempts).toEqual([]);
  expect(w.store.listUsage({ runId: stopped.run.id })).toEqual([]);
  w.finish.release();
  await vi.waitFor(
    () => expect(w.store.listUsage({ runId: planChat.chatId })).toMatchObject([{ billing: "plan" }]),
    WAIT,
  );
  expect(w.store.getSetting("spending-pause")).toMatchObject({ state: "pending" });
});

test("B-24.T9 TC-SR9-02 plan-billed calls never create a pause", async () => {
  const w = await spendingRig(1);
  w.billAs("plan");
  const runs = await w.queueEight();
  for (let i = 0; i < 8; i++) w.finish.release();
  await Promise.all(runs.map(({ settled }) => settled));
  expect(w.workers).toHaveLength(8);
  expect(await w.service.call("settings.get", {})).toMatchObject({ spending: { spentUsd: 0 } });
  expect(w.store.getSetting("spending-pause")).toBeUndefined();
});

test("B-24.T9 TC-SR9-01 a judge rechecks after queueing and keeps the worker's attempt", async () => {
  const w = await spendingRig(1, { judge: true });
  const first = w.start(0);
  await vi.waitFor(() => expect(w.workers).toHaveLength(1), WAIT);
  const second = w.start(1);
  await vi.waitFor(() => expect(w.service.engine.waitingOf(second.run.id).steps).toHaveLength(1), WAIT);
  w.finish.release();
  await vi.waitFor(() => expect(w.workers).toHaveLength(2), WAIT);
  await vi.waitFor(() => expect(w.service.engine.waitingOf(first.run.id).steps).toHaveLength(1), WAIT);
  w.finish.release();
  await vi.waitFor(() => {
    expect(w.judges).toEqual([]);
    expect(w.store.listRuns({ state: "waiting_approval" })).toHaveLength(2);
  }, WAIT);
  await w.service.call("settings.update", { patch: { spendingLimit: 25 } });
  await Promise.all([first.settled, second.settled]);
  expect(w.judges).toHaveLength(2);
  for (const { run } of [first, second])
    expect(w.store.getStep(run.id, "work", "")?.attempts).toMatchObject([{ number: 1, exit: "ok" }]);
});

test.each([false, true])(
  "B-24.T9 TC-SR9-03 queued chat refuses at the cap after a chat records cost (supplied brain: %s)",
  async (suppliedBrain) => {
    const w = await spendingRig(1, { suppliedBrain });
    const first = w.start(0);
    await vi.waitFor(() => expect(w.workers).toHaveLength(1), WAIT);
    const paid = await w.sendChat();
    w.finish.release();
    await first.settled;
    await vi.waitFor(() => expect(w.chats).toEqual([paid.chatId]), WAIT);
    const queued = await w.sendChat();
    expect(queued.chatId).not.toBe(paid.chatId);
    await vi.waitFor(
      () => expect(w.store.getMessage(queued.messageId)?.turn).toMatchObject({ state: "queued" }),
      WAIT,
    );
    w.finish.release();
    await vi.waitFor(() => {
      expect(w.chats).toEqual([paid.chatId]);
      expect(w.store.listMessages(queued.chatId)).toContainEqual(
        expect.objectContaining({
          card: expect.objectContaining({ type: "turn_failed", failure: "spending_limit" }),
        }),
      );
    }, WAIT);
    expect(w.store.getMessage(paid.messageId)?.turn).toMatchObject({ state: "done", attempts: 1 });
    expect(w.store.getMessage(queued.messageId)?.turn).toMatchObject({ attempts: 0 });
    expect(w.store.listUsage({ runId: queued.chatId })).toEqual([]);
    expect(w.store.listUsage({ runId: paid.chatId })).toMatchObject([{ costUsd: 6 }]);
  },
);
