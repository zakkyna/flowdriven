import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createClaudeAdapter } from "../claude/adapter.ts";
import { setSchedule } from "../starts/schedules.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { FAKE_CLAUDE_PATH, makeFakeHome, readFakeCalls } from "../test-helpers/fake-claude-script.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { oneStepFlow } from "../test-helpers/flows.ts";
import { makeFlow } from "../test-helpers/review-flow.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createTriggerService } from "../triggers/service.ts";

const extraDirs: string[] = [];

afterEach(() => {
  for (const dir of extraDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  cleanup();
});

test("TC-AGT-28 TC-j25-31 turning permission off stops runs and records a due slot without replay", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-19T09:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.permission-schedule",
      name: "Scheduled",
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    setSchedule(
      { store: h.store, now: h.clock.now },
      { flowId: manifest.id, hash, schedule: { type: "daily", time: "10:00" }, by: "window" },
    );
    const at = h.clock.now().toISOString();
    for (const [id, state] of [
      ["one", "running"],
      ["two", "queued"],
      ["three", "waiting_approval"],
    ] as const)
      h.store.createRun({
        id,
        flowId: manifest.id,
        flowHash: hash,
        flowVersion: manifest.version,
        state,
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: at,
      });
    h.store.createApproval({
      id: "permission-decision",
      runId: "three",
      stepId: "alerts",
      itemKey: "",
      kind: "result_sign_off",
      summary: "Review",
      payload: "Review",
      approves: [],
      onExpiry: "end",
      createdAt: at,
      expiresAt: "2026-11-20T09:00:00.000Z",
      state: "pending",
    });
    const trigger = createTriggerService({
      store: h.store,
      now: h.clock.now,
      zone: () => "UTC",
      dayOf: (date) => date.toISOString().slice(0, 10),
      projectDir: h.dataDir,
      request: h.service.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (item) => item.kind,
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("settings.update", { patch: { agentPermission: "off" } });
    h.clock.advance(3_600_000);
    await trigger.tick();
    expect(h.store.listRuns({ flowId: manifest.id })).toHaveLength(3);
    expect(
      h.store
        .listRuns({ flowId: manifest.id })
        .every((run) => run.state === "stopped" && run.cause?.code === "permission_off"),
    ).toBe(true);
    expect(h.store.listStarts()).toMatchObject([{ outcome: "missed", reason: "permission_off" }]);
    expect(h.store.getApproval("permission-decision")).toMatchObject({
      state: "expired",
      resolvedVia: "permission_off",
    });
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "permission_changed",
        detail: expect.objectContaining({ source: "window" }),
      }),
    );
    await expect(h.call("chats.send", { chatId, text: "Hello" })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    const activity = (await h.call("activity.summary", {})) as {
      needsYou: unknown[];
      running: unknown[];
      earlier: unknown[];
    };
    expect(activity.needsYou).toEqual([]);
    expect(activity.running).toEqual([]);
    expect(activity.earlier).toHaveLength(3);
    await h.call("settings.update", { patch: { agentPermission: "on" } });
    await trigger.tick();
    expect(h.store.listStarts()).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("TC-SR8-04 turning permission off stops runs, chat turns, expires decisions, and blocks starts", {
  timeout: 20_000,
}, async () => {
  const home = makeFakeHome({
    plays: [{ when: "", actions: [{ do: "pause", ms: 30_000 }] }],
  });
  extraDirs.push(home);
  const dataDir = dirname(tempPath());
  mkdirSync(join(dataDir, "project"), { recursive: true });
  let idSeq = 0;
  let permissionOn = true;
  const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
  const adapter = createClaudeAdapter({
    claudePath: () => FAKE_CLAUDE_PATH,
    env: () => ({ HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir() }),
    controlRoot: join(dataDir, "control"),
    audit: () => {},
    newId: () => `cc-${++idSeq}`,
    newSessionId: () => `session-${++idSeq}`,
    graceMs: 50,
    allowed: () => (permissionOn ? undefined : "Permission is off."),
    killGroup: (pid, signal) => {
      signals.push({ pid, signal });
      process.kill(-pid, signal);
    },
  });
  const h = await createServiceHarness(dirname(tempPath()), {
    dataDir,
    harness: adapter,
    instant: "2026-11-19T09:59:50.000Z",
    zone: "UTC",
  });
  try {
    const at = h.clock.now().toISOString();
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: at,
      billing: "plan",
      models: {
        list: [{ id: "claude-sonnet-5-5", name: "Sonnet 5.5", note: "allRound", isDefault: true }],
        at,
        source: "catalog",
      },
    });

    const flowA = makeFlow(
      [{ id: "step-a", do: "worker", instructions: "Run A", checks: [{ type: "contains", pattern: "ok" }] }],
      { id: "example.run-a" },
    );
    const flowB = makeFlow(
      [{ id: "step-b", do: "worker", instructions: "Run B", checks: [{ type: "contains", pattern: "ok" }] }],
      { id: "example.run-b" },
    );
    const hashA = `sha256:${"a".repeat(64)}`;
    const hashB = `sha256:${"b".repeat(64)}`;
    h.service.engine.registerFlow(flowA, hashA);
    h.service.engine.registerFlow(flowB, hashB);

    const schedFlow = flowWithRules(h.store, [], { id: "example.sched", name: "Scheduled flow" });
    h.store.confirmFlow({
      confirmation: {
        flowId: schedFlow.manifest.id,
        hash: schedFlow.hash,
        at,
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    setSchedule(
      { store: h.store, now: h.clock.now },
      {
        flowId: schedFlow.manifest.id,
        hash: schedFlow.hash,
        schedule: { type: "daily", time: "10:00" },
        by: "window",
      },
    );

    const qBase = oneStepFlow("example.q-flow");
    const qFlow = flowWithRules(h.store, [], {
      id: "example.q-flow",
      name: "Question flow",
      steps: qBase.steps,
      inputs: fillTimesheetInputs,
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: qFlow.manifest.id,
        hash: qFlow.hash,
        at,
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const asked = h.service.starts.request(qFlow.manifest.id, "schedule", {
      slotAt: "2026-11-19T09:00:00.000Z",
    });
    if (asked.outcome !== "asked") throw new Error("Expected open question");

    const trigger = createTriggerService({
      store: h.store,
      now: h.clock.now,
      zone: () => "UTC",
      dayOf: (date) => date.toISOString().slice(0, 10),
      projectDir: join(dataDir, "project"),
      request: h.service.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (item) => item.kind,
    });

    const runA = h.service.engine.beginStart(flowA.id, { project: join(dataDir, "project") });
    const runB = h.service.engine.beginStart(flowB.id, { project: join(dataDir, "project") });
    await vi.waitFor(() =>
      expect(readFakeCalls(home).filter((c) => c.kind === "init").length).toBeGreaterThanOrEqual(2),
    );
    for (const [id, runId, stepId] of [
      ["ap-a", runA.run.id, "step-a"],
      ["ap-b", runB.run.id, "step-b"],
    ] as const) {
      h.store.createApproval({
        id,
        runId,
        stepId,
        itemKey: "",
        kind: "result_sign_off",
        summary: "Review",
        payload: "Review",
        approves: [],
        onExpiry: "end",
        createdAt: at,
        expiresAt: "2026-11-20T09:59:50.000Z",
        state: "pending",
      });
    }

    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const m1 = (await h.call("chats.send", { chatId, text: "First turn" })) as { messageId: string };
    await vi.waitFor(() =>
      expect(readFakeCalls(home).filter((c) => c.kind === "init").length).toBeGreaterThanOrEqual(3),
    );
    const m2 = (await h.call("chats.send", { chatId, text: "Second turn" })) as { messageId: string };

    const callsBeforeOff = readFakeCalls(home).filter((c) => c.kind === "call");
    const initCountBeforeOff = readFakeCalls(home).filter((c) => c.kind === "init").length;
    expect(callsBeforeOff.length).toBe(3);

    permissionOn = false;
    await h.call("settings.update", { patch: { agentPermission: "off" } });

    await vi.waitFor(
      () => {
        for (const entry of callsBeforeOff) {
          if (entry.kind !== "call") continue;
          expect(() => process.kill(entry.pid, 0)).toThrow();
          expect(() => process.kill(-entry.pid, 0)).toThrow();
        }
      },
      { timeout: 2_000 },
    );

    await Promise.all([runA.settled, runB.settled]);
    expect(h.store.getRun(runA.run.id)).toMatchObject({
      state: "stopped",
      cause: { code: "permission_off" },
    });
    expect(h.store.getRun(runB.run.id)).toMatchObject({
      state: "stopped",
      cause: { code: "permission_off" },
    });
    expect(h.store.getApproval("ap-a")).toMatchObject({ state: "expired", resolvedVia: "permission_off" });
    expect(h.store.getApproval("ap-b")).toMatchObject({ state: "expired", resolvedVia: "permission_off" });

    await vi.waitFor(() => {
      expect(h.store.getMessage(m1.messageId)?.turn).toMatchObject({
        state: "interrupted",
        failure: "interrupted",
      });
      expect(h.store.getMessage(m2.messageId)?.turn).toMatchObject({
        state: "interrupted",
        failure: "interrupted",
      });
    }, WAIT);
    const messages = h.store.listMessages(chatId);
    const failCard1 = messages.find(
      (m) =>
        m.card?.type === "turn_failed" && (m.card as { forMessageId?: string }).forMessageId === m1.messageId,
    );
    const failCard2 = messages.find(
      (m) =>
        m.card?.type === "turn_failed" && (m.card as { forMessageId?: string }).forMessageId === m2.messageId,
    );
    expect(failCard1?.card).toMatchObject({ type: "turn_failed", failure: "interrupted" });
    expect(failCard2?.card).toMatchObject({ type: "turn_failed", failure: "interrupted" });
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "chat_turn_failed",
        detail: expect.objectContaining({ chatId, messageId: m1.messageId, failure: "interrupted" }),
      }),
    );
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "chat_turn_failed",
        detail: expect.objectContaining({ chatId, messageId: m2.messageId, failure: "interrupted" }),
      }),
    );

    if (!failCard1) throw new Error("Missing turn_failed card");
    await expect(
      h.call("chats.act", { chatId, messageId: failCard1.id, action: "retry_turn" }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "permission_off" });

    h.clock.advance(20_000);
    await trigger.tick();
    expect(h.store.listStarts()).toContainEqual(
      expect.objectContaining({
        flowId: schedFlow.manifest.id,
        outcome: "missed",
        reason: "permission_off",
      }),
    );
    expect(h.store.listQuestions().find((q) => q.id === asked.questionId)?.state).toBe("open");

    const countBeforeBlocked = h.store.listMessages(chatId).length;
    await expect(h.call("chats.send", { chatId, text: "Blocked" })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    expect(h.store.listMessages(chatId)).toHaveLength(countBeforeBlocked);
    expect(readFakeCalls(home).filter((c) => c.kind === "init")).toHaveLength(initCountBeforeOff);
  } finally {
    await h.close();
  }
});

test("TC-AGT-26 spending includes per-use and unknown costs in the local month", async () => {
  const h = await createServiceHarness(dirname(tempPath()), {
    instant: "2026-11-20T09:00:00Z",
    zone: "Asia/Bangkok",
  });
  try {
    for (const [billing, costUsd] of [
      ["per_use", 3.25],
      [undefined, 0.75],
      ["plan", 12],
    ] as const) {
      h.store.addUsage({
        at: "2026-11-19T00:00:00Z",
        runId: "usage",
        stepId: "step",
        itemKey: "",
        attempt: 1,
        kind: "brain",
        harness: "claude-code",
        models: [],
        turns: 1,
        wallMs: 0,
        queuedMs: 0,
        exit: "ok",
        billing,
        costUsd,
      });
    }
    expect(await h.call("settings.get", {})).toMatchObject({
      spending: { month: "2026-11", spentUsd: 4, limitUsd: 10, state: "ok", allOnPlans: false },
    });
    h.store.putHarnessState({ id: "claude-code", state: "ready", billing: "plan" });
    expect(await h.call("settings.get", {})).toMatchObject({ spending: { allOnPlans: true } });
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "extra",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 4,
    });
    expect(await h.call("settings.get", {})).toMatchObject({ spending: { spentUsd: 8, state: "warning" } });
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "extra2",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 2,
    });
    expect(await h.call("settings.get", {})).toMatchObject({ spending: { spentUsd: 10, state: "reached" } });
  } finally {
    await h.close();
  }
});

test("TC-AGT-25 TC-SR9-05 raises only above the current limit and releases only above spending", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-20T09:00:00Z", zone: "UTC" });
  try {
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "usage",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10.5,
    });
    h.store.putSetting("spending-pause", {
      id: "ap-9",
      month: "2026-11",
      reachedAt: "2026-11-19T00:00:00Z",
      limitUsd: 10,
      expiresAt: "2026-12-01T00:00:00Z",
      state: "pending",
    });
    for (const limit of [10, 5])
      await expect(h.call("settings.update", { patch: { spendingLimit: limit } })).rejects.toMatchObject({
        code: "invalid_input",
        reason: "limit_not_above",
        params: { limit: 10 },
      });
    await expect(h.call("settings.update", { patch: { spendingLimit: 10001 } })).rejects.toMatchObject({
      code: "invalid_input",
      reason: "limit_too_high",
    });
    await h.call("settings.update", { patch: { spendingLimit: 10.25 } });
    expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "pending" });
    await h.call("settings.update", { patch: { spendingLimit: 25.004 } });
    expect(h.store.getSetting("spendingLimit")).toBe(25);
    expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "approved", resolvedVia: "window" });
    expect(await h.call("approvals.list", { state: "approved" })).toContainEqual(
      expect.objectContaining({ id: "ap-9", state: "approved", resolvedVia: "window" }),
    );
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "limit_raised",
        detail: expect.objectContaining({ from: 10.25, to: 25 }),
      }),
    );
  } finally {
    await h.close();
  }
});

test("TC-SR2-13 TC-j12-26 TC-RUL-23 spending decision requires a window Settings raise", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("spending-pause", {
      id: "ap-9",
      month: "2026-11",
      reachedAt: "2026-11-19T00:00:00Z",
      limitUsd: 10,
      expiresAt: "2026-12-01T00:00:00Z",
      state: "pending",
    });
    for (const [caller, reason] of [
      ["window", "raise_in_settings"],
      ["phone", "caller_not_allowed"],
      ["tool", "caller_not_allowed"],
    ] as const) {
      await expect(
        h.service.call("approvals.resolve", { approvalId: "ap-9", decision: "approve" }, caller),
      ).rejects.toMatchObject({ code: "not_allowed", reason });
    }
    expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "pending" });
  } finally {
    await h.close();
  }
});

test("TC-j12-24 TC-SR9-05 raising above spending approves the pause and audits it", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-20T09:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("spending-pause", {
      id: "budget",
      month: "2026-11",
      reachedAt: "2026-11-19T00:00:00Z",
      limitUsd: 10,
      expiresAt: "2026-12-01T00:00:00Z",
      state: "pending",
    });
    await h.call("settings.update", { patch: { spendingLimit: 25 } });
    expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "approved", resolvedVia: "window" });
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "limit_raised",
        detail: expect.objectContaining({ from: 10, to: 25 }),
      }),
    );
  } finally {
    await h.close();
  }
});
