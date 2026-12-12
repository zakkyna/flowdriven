import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ChatView } from "@flowdriven/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { callGrant, digestCall } from "../connectors/grants.ts";
import type { HarnessAdapter, StepRequest, StepResult } from "../harness.ts";
import { scriptedHarness } from "../scripted-harness.ts";
import { createRunnerService, type ServiceOptions } from "../service/service.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { flowWithRules, pendingDecision } from "../test-helpers/builders.ts";
import { createClock, createIdGenerator } from "../test-helpers/clock.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { gate } from "../test-helpers/flows.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";

afterEach(() => cleanup());

async function openService(
  dataDir: string,
  options: {
    clock: ReturnType<typeof createClock>;
    newId: ReturnType<typeof createIdGenerator>;
    brain?: ServiceOptions["brain"];
    harness?: ServiceOptions["harness"];
    waitForStart?: boolean;
  },
) {
  const dbPath = join(dataDir, "flowdriven.sqlite");
  const store = await openSqliteStore(dbPath);
  const bin = join(dataDir, ".test-bin");
  await mkdir(bin, { recursive: true });
  await symlink(process.execPath, join(bin, "node")).catch(() => {});
  const turnTicks = new Set<() => void>();
  const service = createRunnerService({
    store,
    brain: options.brain,
    harness: options.harness,
    dataDir,
    mode: "demo",
    languages: ["en", "id"],
    now: options.clock.now,
    newId: options.newId,
    agents: { extraDirs: [] },
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dataDir },
    turns: {
      every: (_ms, fn) => {
        turnTicks.add(fn);
        return () => turnTicks.delete(fn);
      },
    },
  });
  const startup = service.start().settled;
  if (options.waitForStart !== false) await startup;
  return {
    startup,
    store,
    service,
    call: (name: string, input: unknown) => service.call(name, input, "window"),
  };
}

function seedReadyChatAgent(
  h: Awaited<ReturnType<typeof openService>>,
  clock: ReturnType<typeof createClock>,
) {
  h.store.putSetting("agentPermission", "on");
  h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
  h.store.putHarnessState({
    id: "claude-code",
    state: "ready",
    stateAt: clock.now().toISOString(),
    billing: "plan",
  });
}

function seedConfirmedFlow(
  h: Awaited<ReturnType<typeof openService>>,
  clock: ReturnType<typeof createClock>,
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
) {
  const { manifest, hash } = flowWithRules(h.store, [], {
    id,
    name,
    steps: [{ id: "work", do: "worker", instructions: `Run ${name}.`, checks: [] }],
    ...extra,
  });
  h.store.confirmFlow({
    confirmation: {
      flowId: manifest.id,
      hash,
      at: clock.now().toISOString(),
      by: "confirm_dialog",
      onItsOwn: [],
      pins: { skills: {}, folders: {} },
    },
    rules: [],
  });
  return { manifest, hash };
}

async function sendAndWait(h: Awaited<ReturnType<typeof openService>>, chatId: string, text: string) {
  const { messageId } = (await h.call("chats.send", { chatId, text })) as { messageId: string };
  await vi.waitFor(() => expect(h.store.getMessage(messageId)?.turn).toMatchObject({ state: "done" }), WAIT);
}

function hangingHarness(
  onStep: (req: StepRequest) => Promise<StepResult>,
  onStop?: () => void,
): HarnessAdapter & { calls: StepRequest[] } {
  const calls: StepRequest[] = [];
  return {
    id: "scripted",
    name: "Scripted harness",
    calls,
    stop: onStop,
    async runStep(req) {
      calls.push(req);
      return onStep(req);
    },
    async replan() {
      return undefined;
    },
    async judge() {
      throw new Error("no scripted judge");
    },
    async probe() {
      throw new Error("no scripted probe");
    },
  };
}

test("TC-j20-51 (a) crash during non-idempotent chain step interrupts run, keeps chat and pending decision, and stops chain", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const stepEntered = gate();
  let releaseHang: (() => void) | undefined;
  const harness1 = hangingHarness(
    () =>
      new Promise<StepResult>((resolve) => {
        stepEntered.release();
        releaseHang = () => resolve({ exit: "interrupted", text: "", outputs: {} });
      }),
  );
  const brain1 = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flows: [
          { flowId: "example.build-apk" },
          { flowId: "example.fill-timesheet", values: { duration: "2 hours", did: "release build" } },
        ],
        reply: "",
        language: "en",
      },
    },
  ]);

  const h1 = await openService(dataDir, { clock, newId, brain: brain1, harness: harness1 });
  let chatId = "";
  let planMsgId = "";
  let run1Id = "";
  let pendingId = "";
  let preCrashMessageIds: string[] = [];

  try {
    seedReadyChatAgent(h1, clock);
    seedConfirmedFlow(h1, clock, "example.build-apk", "Build APK and upload it", {
      steps: [{ id: "build", do: "worker", instructions: "Build APK.", idempotent: false, checks: [] }],
    });
    seedConfirmedFlow(h1, clock, "example.fill-timesheet", "Fill timesheet", {
      inputs: fillTimesheetInputs,
    });
    const pending = pendingDecision(h1.store, {
      id: "ap-other",
      createdAt: clock.now().toISOString(),
      kind: "risky_action",
      effect: "send",
    });
    pendingId = pending.id;

    ({ chatId } = (await h1.call("chats.create", {})) as { chatId: string });
    await sendAndWait(h1, chatId, "Run Build APK and upload it, then fill my timesheet");
    const planMsg = ((await h1.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    planMsgId = planMsg.id;

    await h1.call("chats.act", { chatId, messageId: planMsgId, action: "start" });
    await stepEntered.wait();
    await vi.waitFor(() => {
      const r = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
      expect(r?.state).toBe("running");
      expect(r && h1.store.getStep(r.id, "build")?.state).toBe("running");
    }, WAIT);

    const run1 = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
    if (!run1) throw new Error("Missing run1");
    run1Id = run1.id;
    preCrashMessageIds = ((await h1.call("chats.get", { chatId })) as ChatView).messages.map((m) => m.id);

    // Unclean crash: close SQLite directly without calling service.stop().
    h1.store.close();
  } finally {
    releaseHang?.();
    h1.service.stop();
  }

  const harness2 = scriptedHarness({
    steps: {
      build: { exit: "ok", text: "ok" },
      work: { exit: "ok", text: "ok" },
    },
  });
  const h2 = await openService(dataDir, { clock, newId, harness: harness2 });
  try {
    expect(harness2.calls).toEqual([]);
    const recoveredRun = h2.store.getRun(run1Id);
    expect(recoveredRun).toMatchObject({ state: "interrupted", cause: { code: "crash" } });
    expect(h2.store.getStep(run1Id, "build")?.state).toBe("interrupted");
    expect(h2.store.listAudit(run1Id)).toContainEqual(expect.objectContaining({ kind: "run_interrupted" }));
    expect(h2.store.listRuns().some((r) => r.flowId === "example.fill-timesheet")).toBe(false);
    expect(h2.store.listStarts().some((s) => s.key === `chain:${planMsgId}:1`)).toBe(false);

    const view = (await h2.call("chats.get", { chatId })) as ChatView;
    const interruptedLines = view.messages.filter((m) => m.line?.key === "chat.chainInterrupted");
    expect(interruptedLines).toHaveLength(1);
    expect(interruptedLines[0]?.line).toEqual({
      key: "chat.chainInterrupted",
      params: { flow: "Build APK and upload it", names: "Fill timesheet" },
    });
    for (const id of preCrashMessageIds) {
      expect(view.messages.some((m) => m.id === id)).toBe(true);
    }
    const runsCard = view.messages.find((m) => m.card?.type === "runs");
    expect(runsCard?.card).toMatchObject({
      type: "runs",
      notStarted: ["Fill timesheet"],
      runs: [expect.objectContaining({ id: run1Id, state: "interrupted" })],
    });
    expect(h2.store.getApproval(pendingId)?.state).toBe("pending");
    expect(h2.store.getRun("run-ap-other")?.state).toBe("waiting_approval");
  } finally {
    h2.service.stop();
    h2.store.close();
  }

  // A subsequent restart does not duplicate chat.chainInterrupted or start anything.
  const harness3 = scriptedHarness({});
  const h3 = await openService(dataDir, { clock, newId, harness: harness3 });
  try {
    const view3 = (await h3.call("chats.get", { chatId })) as ChatView;
    expect(view3.messages.filter((m) => m.line?.key === "chat.chainInterrupted")).toHaveLength(1);
    expect(harness3.calls).toEqual([]);
  } finally {
    h3.service.stop();
    h3.store.close();
  }
});

test("TC-j20-51 (b) crash during approved submit step never repeats the tool call even after a minute", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const submitStarted = gate();
  let releaseSubmit: (() => void) | undefined;
  let toolCallCount = 0;

  const tool = "mcp__timesheet__submit_entry";
  const toolInput = { hours: 2 };
  const digest = digestCall(tool, toolInput);

  const harness1 = hangingHarness(async (req) => {
    if (req.stepId === "build") {
      return { exit: "ok", text: "built", outputs: {} };
    }
    if (!req.approvedCalls?.length) {
      return {
        exit: "ok",
        text: "",
        outputs: {},
        hold: {
          requirementId: "ts",
          tool,
          input: toolInput,
          digest,
          action: "send",
          effect: "send",
        },
      };
    }
    toolCallCount += 1;
    submitStarted.release();
    return new Promise<StepResult>((resolve) => {
      releaseSubmit = () => resolve({ exit: "interrupted", text: "", outputs: {} });
    });
  });

  const brain1 = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flows: [
          { flowId: "example.build-apk" },
          { flowId: "example.fill-timesheet", values: { duration: "2 hours", did: "release build" } },
        ],
        reply: "",
        language: "en",
      },
    },
  ]);

  const h1 = await openService(dataDir, { clock, newId, brain: brain1, harness: harness1 });
  let chatId = "";
  let run2Id = "";

  try {
    seedReadyChatAgent(h1, clock);
    seedConfirmedFlow(h1, clock, "example.build-apk", "Build APK and upload it", {
      steps: [{ id: "build", do: "worker", instructions: "Build APK.", checks: [] }],
    });
    seedConfirmedFlow(h1, clock, "example.fill-timesheet", "Fill timesheet", {
      inputs: fillTimesheetInputs,
      requirements: [{ id: "ts", type: "mcp_server", ref: "connector:gmail", tools: ["send_message"] }],
      steps: [
        {
          id: "submit",
          do: "worker",
          instructions: "Submit timesheet.",
          uses: ["ts"],
          idempotent: true,
          checks: [],
        },
      ],
    });

    ({ chatId } = (await h1.call("chats.create", {})) as { chatId: string });
    await sendAndWait(h1, chatId, "Run Build APK and upload it, then fill my timesheet");
    const planMsg = ((await h1.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    await h1.call("chats.act", { chatId, messageId: planMsg.id, action: "start" });

    await vi.waitFor(() => {
      const tsRun = h1.store.listRuns().find((r) => r.flowId === "example.fill-timesheet");
      expect(tsRun?.state).toBe("waiting_approval");
    }, WAIT);
    const tsRun = h1.store.listRuns().find((r) => r.flowId === "example.fill-timesheet");
    if (!tsRun) throw new Error("Missing tsRun");
    run2Id = tsRun.id;

    const approval = h1.store.listApprovals({ runId: run2Id, state: "pending" })[0];
    if (!approval) throw new Error("Missing pending approval");
    expect(approval.approves).toEqual([callGrant("ts", tool, digest)]);

    await h1.call("approvals.resolve", { approvalId: approval.id, decision: "approve" });
    await submitStarted.wait();
    await vi.waitFor(() => {
      expect(toolCallCount).toBe(1);
      expect(h1.store.getRun(run2Id)?.state).toBe("running");
      expect(h1.store.getStep(run2Id, "submit")?.state).toBe("running");
    }, WAIT);

    // Crash mid-submit without clean end.
    h1.store.close();
  } finally {
    releaseSubmit?.();
    h1.service.stop();
  }

  const harness2 = hangingHarness(async (req) => {
    if (req.stepId === "submit") toolCallCount += 1;
    return { exit: "ok", text: "ok", outputs: {} };
  });
  const h2 = await openService(dataDir, { clock, newId, harness: harness2 });
  try {
    expect(h2.store.getRun(run2Id)).toMatchObject({
      state: "interrupted",
      cause: { code: "crash", params: { step: "submit" } },
    });
    expect(toolCallCount).toBe(1);
    expect(harness2.calls).toEqual([]);

    clock.advance(60_000);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(toolCallCount).toBe(1);
    expect(harness2.calls).toEqual([]);
    expect(h2.store.getRun(run2Id)?.state).toBe("interrupted");
  } finally {
    h2.service.stop();
    h2.store.close();
  }
});

test("TC-j20-51 (c) crash during idempotent step resumes automatically and continues the chain", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const stepEntered = gate();
  let releaseHang: (() => void) | undefined;
  const harness1 = hangingHarness(
    () =>
      new Promise<StepResult>((resolve) => {
        stepEntered.release();
        releaseHang = () => resolve({ exit: "interrupted", text: "", outputs: {} });
      }),
  );
  const brain1 = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flows: [
          { flowId: "example.build-apk" },
          { flowId: "example.fill-timesheet", values: { duration: "2 hours", did: "release build" } },
        ],
        reply: "",
        language: "en",
      },
    },
  ]);

  const h1 = await openService(dataDir, { clock, newId, brain: brain1, harness: harness1 });
  let chatId = "";
  let planMsgId = "";
  let run1Id = "";
  let preCrashMessageIds: string[] = [];

  try {
    seedReadyChatAgent(h1, clock);
    seedConfirmedFlow(h1, clock, "example.build-apk", "Build APK and upload it", {
      steps: [{ id: "build", do: "worker", instructions: "Build APK.", idempotent: true, checks: [] }],
    });
    seedConfirmedFlow(h1, clock, "example.fill-timesheet", "Fill timesheet", {
      inputs: fillTimesheetInputs,
      steps: [{ id: "submit", do: "worker", instructions: "Submit.", checks: [] }],
    });

    ({ chatId } = (await h1.call("chats.create", {})) as { chatId: string });
    await sendAndWait(h1, chatId, "Run Build APK and upload it, then fill my timesheet");
    const planMsg = ((await h1.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    planMsgId = planMsg.id;

    await h1.call("chats.act", { chatId, messageId: planMsgId, action: "start" });
    await stepEntered.wait();
    await vi.waitFor(() => {
      const r = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
      expect(r?.state).toBe("running");
      expect(r && h1.store.getStep(r.id, "build")?.state).toBe("running");
    }, WAIT);

    const run1 = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
    if (!run1) throw new Error("Missing run1");
    run1Id = run1.id;
    preCrashMessageIds = ((await h1.call("chats.get", { chatId })) as ChatView).messages.map((m) => m.id);

    h1.store.close();
  } finally {
    releaseHang?.();
    h1.service.stop();
  }

  const harness2 = scriptedHarness({
    steps: {
      build: { exit: "ok", text: "built" },
      submit: { exit: "ok", text: "submitted" },
    },
  });
  const h2 = await openService(dataDir, { clock, newId, harness: harness2 });
  try {
    await vi.waitFor(() => {
      expect(h2.store.getRun(run1Id)?.state).toBe("done");
      expect(h2.store.listRuns().find((r) => r.flowId === "example.fill-timesheet")?.state).toBe("done");
    }, WAIT);

    const run2 = h2.store.listRuns().find((r) => r.flowId === "example.fill-timesheet");
    expect(run2?.start).toMatchObject({
      source: "after",
      chainId: planMsgId,
      chainIndex: 1,
      afterRunId: run1Id,
    });
    expect(h2.store.listStarts()).toContainEqual(
      expect.objectContaining({
        flowId: "example.fill-timesheet",
        source: "after",
        key: `chain:${planMsgId}:1`,
        outcome: "started",
        runId: run2?.id,
      }),
    );

    const view = (await h2.call("chats.get", { chatId })) as ChatView;
    expect(view.messages.some((m) => m.line?.key === "chat.chainInterrupted")).toBe(false);
    expect(view.messages).toContainEqual(
      expect.objectContaining({
        line: {
          key: "chat.afterNext",
          params: { first: "Build APK and upload it", flow: "Fill timesheet" },
        },
      }),
    );
    for (const id of preCrashMessageIds) {
      expect(view.messages.some((m) => m.id === id)).toBe(true);
    }
  } finally {
    h2.service.stop();
    h2.store.close();
  }
});

test("TC-j20-51 clean service.stop() during non-idempotent chain step is treated like crash on next start", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const stepEntered = gate();
  let resolveStep: ((result: StepResult) => void) | undefined;
  let stepSettled!: Promise<void>;

  const harness1 = hangingHarness(
    () => {
      const p = new Promise<StepResult>((resolve) => {
        stepEntered.release();
        resolveStep = resolve;
      });
      stepSettled = p.then(() => undefined);
      return p;
    },
    () => {
      resolveStep?.({ exit: "interrupted", text: "", outputs: {} });
    },
  );
  const brain1 = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flows: [
          { flowId: "example.build-apk" },
          { flowId: "example.fill-timesheet", values: { duration: "2 hours", did: "release build" } },
        ],
        reply: "",
        language: "en",
      },
    },
  ]);

  const h1 = await openService(dataDir, { clock, newId, brain: brain1, harness: harness1 });
  let chatId = "";
  let planMsgId = "";
  let run1Id = "";

  try {
    seedReadyChatAgent(h1, clock);
    seedConfirmedFlow(h1, clock, "example.build-apk", "Build APK and upload it", {
      steps: [{ id: "build", do: "worker", instructions: "Build APK.", idempotent: false, checks: [] }],
    });
    seedConfirmedFlow(h1, clock, "example.fill-timesheet", "Fill timesheet", {
      inputs: fillTimesheetInputs,
    });

    ({ chatId } = (await h1.call("chats.create", {})) as { chatId: string });
    await sendAndWait(h1, chatId, "Run Build APK and upload it, then fill my timesheet");
    const planMsg = ((await h1.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    planMsgId = planMsg.id;

    await h1.call("chats.act", { chatId, messageId: planMsgId, action: "start" });
    await stepEntered.wait();
    await vi.waitFor(() => {
      const r = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
      expect(r?.state).toBe("running");
      expect(r && h1.store.getStep(r.id, "build")?.state).toBe("running");
    }, WAIT);

    const run1 = h1.store.listRuns().find((run) => run.flowId === "example.build-apk");
    if (!run1) throw new Error("Missing run1");
    run1Id = run1.id;

    // Clean stop while non-idempotent step is running.
    h1.service.stop();
    await stepSettled;
    await vi.waitFor(() => {
      expect(h1.store.getRun(run1Id)?.state).toBe("interrupted");
    }, WAIT);
    // Stopping service must not have posted chat.chainInterrupted itself before shutdown finished.
    const msgsBeforeRestart = ((await h1.call("chats.get", { chatId })) as ChatView).messages;
    expect(msgsBeforeRestart.some((m) => m.line?.key === "chat.chainInterrupted")).toBe(false);
    h1.store.close();
  } finally {
    h1.service.stop();
  }

  const harness2 = scriptedHarness({
    steps: {
      build: { exit: "ok", text: "ok" },
      work: { exit: "ok", text: "ok" },
    },
  });
  const h2 = await openService(dataDir, { clock, newId, harness: harness2 });
  try {
    expect(harness2.calls).toEqual([]);
    expect(h2.store.getRun(run1Id)).toMatchObject({ state: "interrupted", cause: { code: "crash" } });
    expect(h2.store.listRuns().some((r) => r.flowId === "example.fill-timesheet")).toBe(false);
    expect(h2.store.listStarts().some((s) => s.key === `chain:${planMsgId}:1`)).toBe(false);

    const view = (await h2.call("chats.get", { chatId })) as ChatView;
    const interruptedLines = view.messages.filter((m) => m.line?.key === "chat.chainInterrupted");
    expect(interruptedLines).toHaveLength(1);
    expect(interruptedLines[0]?.line).toEqual({
      key: "chat.chainInterrupted",
      params: { flow: "Build APK and upload it", names: "Fill timesheet" },
    });

    // Verify recovery->driver contract on engine.beginRecover() directly.
    h2.store.updateRun(run1Id, { state: "running" });
    const buildStep = h2.store.getStep(run1Id, "build");
    if (buildStep) h2.store.upsertStep({ ...buildStep, state: "running" });
    const recovery = h2.service.engine.beginRecover();
    expect(recovery).toMatchObject({
      interrupted: [expect.objectContaining({ id: run1Id, state: "interrupted" })],
    });
    await recovery.settled;
  } finally {
    h2.service.stop();
    h2.store.close();
  }
});

test("B-10.T11 (d) restart advances a done chain exactly once", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const h1 = await openService(dataDir, { clock, newId });
  seedReadyChatAgent(h1, clock);
  const first = seedConfirmedFlow(h1, clock, "example.restart-first", "First");
  const next = seedConfirmedFlow(h1, clock, "example.restart-next", "Next");
  const { chatId } = (await h1.call("chats.create", {})) as { chatId: string };
  h1.store.putMessage({
    id: "restart-plan",
    chatId,
    seq: 1,
    at: clock.now().toISOString(),
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card: {
      type: "plan",
      state: "answered",
      mode: "chain",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      items: [first, next].map((f) => ({
        flowId: f.manifest.id,
        name: f.manifest.name,
        flowState: "confirmed",
        values: [],
      })),
    } as unknown as NonNullable<import("../storage.ts").MessageRow["card"]>,
  });
  h1.store.createRun({
    id: "restart-first",
    flowId: first.manifest.id,
    flowHash: first.hash,
    flowVersion: "1",
    state: "done",
    project: "/tmp",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: clock.now().toISOString(),
    start: { source: "chat", chatId, chainId: "restart-plan", chainIndex: 0 },
  });
  // TC-START-19: the completed run ended within the catch-up window.
  h1.store.updateRun("restart-first", { endedAt: clock.now().toISOString() });
  h1.service.stop();
  h1.store.close();
  const h2 = await openService(dataDir, {
    clock,
    newId,
    harness: scriptedHarness({ steps: { work: { text: "ok" } } }),
  });
  try {
    expect(h2.store.listStarts().filter((row) => row.key === "chain:restart-plan:1")).toHaveLength(1);
    h2.service.chains.onRunState("restart-first", "done");
    expect(h2.store.listStarts().filter((row) => row.key === "chain:restart-plan:1")).toHaveLength(1);
  } finally {
    h2.service.stop();
    h2.store.close();
  }
});

test("B-10.T11 (e) recovery keeps a later run behind a waiting decision", async () => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const harness = scriptedHarness({ steps: { work: { text: "ok" } } });
  const h = await openService(dataDir, { clock, newId, harness });
  try {
    h.store.putSetting("agentPermission", "on"); // TC-j25-16: recovery runs only with permission.
    const flow = seedConfirmedFlow(h, clock, "example.recovery-order", "Recovery order");
    const base = {
      flowId: flow.manifest.id,
      flowHash: flow.hash,
      flowVersion: "1",
      project: "/tmp",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: clock.now().toISOString(),
    };
    h.store.createRun({ ...base, id: "earlier-waiting", state: "waiting_approval" });
    h.store.createApproval({
      id: "earlier-decision",
      kind: "result_sign_off",
      runId: "earlier-waiting",
      stepId: "work",
      itemKey: "",
      summary: "Review",
      payload: "Review",
      approves: [],
      onExpiry: "end",
      createdAt: clock.now().toISOString(),
      expiresAt: new Date(clock.now().getTime() + 86_400_000).toISOString(),
      state: "pending",
    });
    h.store.createRun({ ...base, id: "later-queued", state: "queued" });
    h.service.stop();
    h.store.close();
    const restartedHarness = scriptedHarness({ steps: { work: { text: "ok" } } });
    const restarted = await openService(dataDir, {
      clock,
      newId,
      harness: restartedHarness,
      waitForStart: false,
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(restartedHarness.calls).toHaveLength(0);
      expect(restarted.store.getRun("later-queued")?.state).toBe("queued");
      expect(restarted.service.engine.waitingOf("later-queued").run).toEqual({ reason: "flow_overlap" });
      expect(restarted.store.getApproval("earlier-decision")?.state).toBe("pending");
      restarted.service.engine.stopRun("earlier-waiting", "person");
      await restarted.startup;
      expect(restartedHarness.calls.map((call) => call.runId)).toEqual(["later-queued"]);
    } finally {
      restarted.service.stop();
      restarted.store.close();
    }
  } finally {
    h.service.stop();
  }
});

test.each([
  { minutes: 180, expected: 0 },
  { minutes: 10, expected: 1 },
])("TC-START-19 restart after $minutes minutes", async ({ minutes, expected }) => {
  const dataDir = dirname(tempPath());
  const clock = createClock("2026-11-19T10:00:00.000Z", "UTC");
  const newId = createIdGenerator();
  const h1 = await openService(dataDir, { clock, newId });
  seedReadyChatAgent(h1, clock);
  const first = seedConfirmedFlow(h1, clock, "example.restart-first", "First");
  const next = seedConfirmedFlow(h1, clock, "example.restart-next", "Next");
  const { chatId } = (await h1.call("chats.create", {})) as { chatId: string };
  h1.store.putMessage({
    id: "restart-plan",
    chatId,
    seq: 1,
    at: clock.now().toISOString(),
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card: {
      type: "plan",
      state: "answered",
      mode: "chain",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      items: [first, next].map((f) => ({
        flowId: f.manifest.id,
        name: f.manifest.name,
        flowState: "confirmed",
        values: [],
      })),
    } as unknown as NonNullable<import("../storage.ts").MessageRow["card"]>,
  });
  h1.store.createRun({
    id: "restart-first",
    flowId: first.manifest.id,
    flowHash: first.hash,
    flowVersion: "1",
    state: "done",
    project: "/tmp",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: clock.now().toISOString(),
    start: { source: "chat", chatId, chainId: "restart-plan", chainIndex: 0 },
  });
  h1.store.updateRun("restart-first", { endedAt: clock.now().toISOString() });
  clock.advance(minutes * 60 * 1000);
  h1.service.stop();
  h1.store.close();
  const h2 = await openService(dataDir, {
    clock,
    newId,
    harness: scriptedHarness({ steps: { work: { text: "ok" } } }),
  });
  try {
    expect(h2.store.listStarts().filter((row) => row.key === "chain:restart-plan:1")).toHaveLength(expected);
    expect(h2.store.listMessages(chatId).filter((m) => m.line?.key === "chat.chainStopped")).toHaveLength(
      1 - expected,
    );
  } finally {
    h2.service.stop();
    h2.store.close();
  }
  const h3 = await openService(dataDir, {
    clock,
    newId,
    harness: scriptedHarness({ steps: { work: { text: "ok" } } }),
  });
  try {
    expect(h3.store.listStarts().filter((row) => row.key === "chain:restart-plan:1")).toHaveLength(expected);
    expect(h3.store.listMessages(chatId).filter((m) => m.line?.key === "chat.chainStopped")).toHaveLength(
      1 - expected,
    );
  } finally {
    h3.service.stop();
    h3.store.close();
  }
});
