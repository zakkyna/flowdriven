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

async function spendingRig(ceiling: number, { judge = false, suppliedBrain = false } = {}) {
  const dataDir = dirname(tempPath());
  const store = await openSqliteStore(":memory:");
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
      ...(suppliedBrain ? { catalog: AGENT_CATALOG.map((entry) => ({ ...entry, toolFreeChat: true })) } : {}),
    },
    readBilling: async (id) => store.getHarnessState(id)?.billing ?? "unknown",
    now: () => new Date(NOW),
    zone: "UTC",
    keeper: { probes, every: () => () => {} },
  });
  readiness.mockRestore();
  cleanup.push(() => {
    service.stop();
    store.close();
  });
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
