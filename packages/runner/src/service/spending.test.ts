import { expect, test } from "vitest";
import { spentThisMonth } from "../agents/spend.ts";
import { WAIT } from "../test-helpers/wait.ts";

test("TC-j12-27 TC-SR9-02 counts per-use and unknown costs in the local month", () => {
  const rows = [
    { at: "2026-11-30T16:00:00Z", billing: "per_use" as const, costUsd: 2 },
    { at: "2026-11-30T17:10:00Z", billing: "per_use" as const, costUsd: 3 },
    { at: "2026-12-01T01:00:00Z", costUsd: 1.5 },
    { at: "2026-12-01T02:00:00Z", billing: "plan" as const, costUsd: 12 },
  ];
  expect(spentThisMonth(rows, new Date("2026-11-30T17:30:00Z"), "Asia/Bangkok")).toBe(4.5);
  expect(spentThisMonth(rows, new Date("2026-12-02T03:00:00Z"), "UTC")).toBe(1.5);
});

import type { Store } from "../storage.ts";
import { createSpendingGate } from "./spending.ts";

test("TC-SR9-04 TC-AGT-27 shares one pending pause, exempts plans and releases waiters at month end", async () => {
  let instant = new Date("2026-11-20T03:00:00Z");
  const settings = new Map<string, unknown>();
  const store = {
    getSetting: (key: string) => settings.get(key),
    putSetting: (key: string, value: unknown) => settings.set(key, value),
    getHarnessState: (id: string) => ({ id, billing: id === "plan" ? "plan" : "per_use" }),
    listUsage: () => [{ at: "2026-11-19T00:00:00Z", billing: "per_use", costUsd: 10 }],
  } as unknown as Store;
  const gate = createSpendingGate({ store, now: () => instant, zone: "Asia/Bangkok" });
  expect(gate.check("plan")).toBe("ok");
  expect(gate.check("other")).toBe("paused");
  const pause = settings.get("spending-pause");
  expect(gate.check("other")).toBe("paused");
  expect(settings.get("spending-pause")).toEqual(pause);
  const abort = new AbortController();
  const aborted = gate.opened(abort.signal);
  abort.abort();
  await aborted;
  let opened = false;
  const waiting = gate.opened(new AbortController().signal).then(() => {
    opened = true;
  });
  instant = new Date("2026-11-21T03:00:00Z");
  gate.sweep();
  expect(opened).toBe(false);
  instant = new Date("2026-11-30T17:00:00Z");
  gate.sweep();
  await waiting;
  expect(settings.get("spending-pause")).toMatchObject({ state: "expired", resolvedVia: "expiry" });
});

test("TC-j12-24 two paused runs resume after the Settings raise", async () => {
  const { dirname } = await import("node:path");
  const { vi } = await import("vitest");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { makeFlow } = await import("../test-helpers/review-flow.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const harness = scriptedHarness({ steps: { work: { text: "ok" } } });
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    instant: "2026-11-20T09:00:00Z",
    zone: "UTC",
  });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "usage",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "scripted",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10,
    });
    const flow = makeFlow([
      { id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] },
    ]);
    h.service.engine.registerFlow(flow, `sha256:${"a".repeat(64)}`);
    const a = h.service.engine.beginStart(flow.id, { project: h.dataDir });
    const flow2 = makeFlow(
      [{ id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] }],
      { id: "local.second" },
    );
    h.service.engine.registerFlow(flow2, `sha256:${"b".repeat(64)}`);
    const b = h.service.engine.beginStart(flow2.id, { project: h.dataDir });
    await vi.waitFor(() => {
      expect(h.store.getRun(a.run.id)?.state).toBe("waiting_approval");
      expect(h.store.getRun(b.run.id)?.state).toBe("waiting_approval");
    }, WAIT);
    expect(harness.calls).toHaveLength(0);
    expect(await h.call("approvals.list", { state: "pending" })).toHaveLength(1);
    await h.call("settings.update", { patch: { spendingLimit: 25 } });
    await Promise.all([a.settled, b.settled]);
    expect(h.store.getRun(a.run.id)?.state).toBe("done");
    expect(h.store.getRun(b.run.id)?.state).toBe("done");
    expect(harness.calls).toHaveLength(2);
  } finally {
    await h.close();
    cleanup();
  }
});

test("TC-j24-45 approval is recorded while spending holds the next call", async () => {
  const { dirname } = await import("node:path");
  const { vi } = await import("vitest");
  const { digestCall } = await import("../connectors/grants.ts");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { makeFlow } = await import("../test-helpers/review-flow.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const input = { text: "hello" };
  const harness = scriptedHarness({
    steps: {
      work: (req) =>
        req.approvedCalls
          ? { text: "ok" }
          : {
              hold: {
                requirementId: "host",
                tool: "publish",
                input,
                digest: digestCall("publish", input),
                action: "send",
              },
            },
    },
  });
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    instant: "2026-11-20T09:00:00Z",
    zone: "UTC",
  });
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = makeFlow([
      { id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] },
    ]);
    h.service.engine.registerFlow(flow, `sha256:${"a".repeat(64)}`);
    const run = h.service.engine.beginStart(flow.id, { project: h.dataDir });
    await run.settled;
    const decision = h.store.listApprovals({ state: "pending" })[0];
    if (!decision) throw new Error("Missing held decision");
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "usage",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "scripted",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10,
    });
    await h.call("approvals.resolve", { approvalId: decision.id, decision: "approve" });
    await vi.waitFor(
      () => expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "pending" }),
      WAIT,
    );
    expect(h.store.getApproval(decision.id)?.state).toBe("approved");
    expect(h.store.hasCallGrant(run.run.id, decision.stepId, decision.itemKey)).toBe(true);
    expect(harness.calls).toHaveLength(1);
    expect(h.store.getRun(run.run.id)?.state).toBe("waiting_approval");
    await h.call("settings.update", { patch: { spendingLimit: 25 } });
    await vi.waitFor(() => expect(h.store.getRun(run.run.id)?.state).toBe("done"), WAIT);
    expect(harness.calls).toHaveLength(2);
  } finally {
    await h.close();
    cleanup();
  }
});

test.each([
  ["plan", 0],
  ["per_use", 4],
] as const)("TC-j12-27 TC-SR9-02 B-24.T6 records %s billing for a kept call", async (billing, spentUsd) => {
  const { dirname } = await import("node:path");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const { wireKeeper } = await import("./keeper-wiring.ts");
  const harness = scriptedHarness({ steps: { work: { text: "ok" } } });
  const runStep = harness.runStep;
  harness.runStep = async (req) => ({
    ...(await runStep(req)),
    call: { models: [], turns: 1, wallMs: 1, limits: [], costUsd: 4 },
  });
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    instant: "2026-11-20T09:00:00Z",
    zone: "UTC",
  });
  const wired = wireKeeper({
    store: h.store,
    now: h.clock.now,
    harness,
    every: () => () => {},
    probes: {
      refresh: async () => {},
      availableMb: () => 8000,
      pressureLevel: () => 1,
      groupRssMb: () => undefined,
      totalMb: () => 16000,
    },
  });
  try {
    h.store.putHarnessState({
      id: harness.id,
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing,
    });
    h.store.createRun({
      id: "run",
      flowId: "flow",
      flowHash: "hash",
      flowVersion: "1.0.0",
      state: "running",
      project: h.dataDir,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: h.clock.now().toISOString(),
    });
    await wired.harness.runStep({
      runId: "run",
      stepId: "work",
      itemKey: "",
      attempt: 1,
      replan: false,
      kind: "worker",
      title: "Work",
      instructions: "Work",
      uses: [],
      project: h.dataDir,
      requirements: [],
      outputs: [],
      maxDurationMs: 1000,
      signal: new AbortController().signal,
    });
    expect(h.store.listUsage({ runId: "run" })).toMatchObject([{ billing, costUsd: 4 }]);
    expect(await h.call("settings.get", {})).toMatchObject({ spending: { spentUsd } });
    expect(h.store.getSetting("spending-pause")).toBeUndefined();
  } finally {
    wired.keeper.stop();
    await h.close();
    cleanup();
  }
});

test.each(["per_use", "unknown"] as const)(
  "B-24.T7 blocks %s Codex and its retry without a call or pause",
  async (billing) => {
    const { dirname } = await import("node:path");
    const { vi } = await import("vitest");
    const { scriptedHarness } = await import("../scripted-harness.ts");
    const { makeFlow } = await import("../test-helpers/review-flow.ts");
    const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
    const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
    const harness = { ...scriptedHarness({ steps: { work: { text: "ok" } } }), id: "codex" };
    const h = await createServiceHarness(dirname(tempPath()), { harness });
    try {
      h.store.putSetting("agentPermission", "on");
      h.store.putHarnessState({
        id: "codex",
        state: "ready",
        stateAt: h.clock.now().toISOString(),
        ...(billing === "per_use" ? { billing } : {}),
      });
      const flow = makeFlow([
        { id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] },
      ]);
      h.service.engine.registerFlow(flow, `sha256:${"a".repeat(64)}`);
      h.store.confirmFlow({
        confirmation: {
          flowId: flow.id,
          hash: `sha256:${"a".repeat(64)}`,
          at: h.clock.now().toISOString(),
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
      const run = h.service.engine.beginStart(flow.id, {
        project: h.dataDir,
        agent: { agent: "codex", model: "gpt-6.1-sol", choice: "main" },
      });
      await run.settled;
      expect(h.store.getRun(run.run.id)).toMatchObject({
        state: "blocked",
        cause: { code: "cost_not_reported" },
      });
      expect(harness.calls).toHaveLength(0);
      expect(h.store.getSetting("spending-pause")).toBeUndefined();
      await h.call("runs.resume", { runId: run.run.id });
      await vi.waitFor(() =>
        expect(h.store.getRun(run.run.id)).toMatchObject({
          state: "blocked",
          cause: { code: "cost_not_reported" },
        }),
      );
      expect(harness.calls).toHaveLength(0);
      expect(h.store.getSetting("spending-pause")).toBeUndefined();
    } finally {
      await h.close();
      cleanup();
    }
  },
);

test("B-24.T7 gate permits plan Codex and paid Claude but refuses unknown-cost Codex before pausing", () => {
  const settings = new Map<string, unknown>();
  const states = new Map([
    ["codex", { billing: "per_use" }],
    ["claude-code", { billing: "per_use" }],
  ]);
  const store = {
    getSetting: (key: string) => settings.get(key),
    putSetting: (key: string, value: unknown) => settings.set(key, value),
    getHarnessState: (id: string) => states.get(id),
    listUsage: () => [],
  } as unknown as Store;
  const gate = createSpendingGate({ store, now: () => new Date("2026-11-20T00:00:00Z"), zone: "UTC" });
  expect(gate.check("codex")).toBe("no_cost");
  expect(settings.has("spending-pause")).toBe(false);
  expect(gate.check("claude-code")).toBe("ok");
  states.set("codex", { billing: "plan" });
  expect(gate.check("codex")).toBe("ok");
});

test.each([
  ["codex", "plan"],
  ["claude-code", "per_use"],
] as const)("B-24.T7 allows %s billed %s to run", async (agent, billing) => {
  const { dirname } = await import("node:path");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { makeFlow } = await import("../test-helpers/review-flow.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const harness = { ...scriptedHarness({ steps: { work: { text: "ok" } } }), id: agent };
  const execute = harness.runStep;
  harness.runStep = async (req) => ({
    ...(await execute(req)),
    call: { models: [], turns: 1, wallMs: 1, limits: [], costUsd: 4 },
  });
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    mode: agent === "codex" ? "live" : "demo",
    zone: "UTC",
  });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({ id: agent, state: "ready", stateAt: h.clock.now().toISOString(), billing });
    const flow = makeFlow([
      { id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] },
    ]);
    const hash = `sha256:${"a".repeat(64)}`;
    h.service.engine.registerFlow(flow, hash);
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const run = h.service.engine.beginStart(flow.id, {
      project: h.dataDir,
      ...(agent === "codex" ? { agent: { agent, model: "gpt-6.1-sol", choice: "main" as const } } : {}),
    });
    await run.settled;
    expect(h.store.getRun(run.run.id)?.state).toBe("done");
    expect(harness.calls).toHaveLength(1);
    expect(await h.call("settings.get", {})).toMatchObject({ spending: { spentUsd: 0 } });
    expect(h.store.getSetting("spending-pause")).toBeUndefined();
  } finally {
    await h.close();
    cleanup();
  }
});

test("B-24.T8 checks fresh billing instead of a stale plan", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const store = await openSqliteStore(":memory:");
  try {
    store.putHarnessState({ id: "codex", state: "ready", stateAt: "2026-11-20T00:00:00Z", billing: "plan" });
    const gate = createSpendingGate({
      store,
      now: () => new Date("2026-11-20T00:00:00Z"),
      zone: "UTC",
      readBilling: async () => "per_use",
    });
    expect(await gate.checkFresh("codex")).toBe("no_cost");
    expect(store.getHarnessState("codex")?.billing).toBe("per_use");
    expect(store.getSetting("spending-pause")).toBeUndefined();
  } finally {
    store.close();
  }
});

test("B-24.T8 fresh per-use billing blocks a stale-plan Codex run before any call", async () => {
  const { dirname } = await import("node:path");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { makeFlow } = await import("../test-helpers/review-flow.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const harness = { ...scriptedHarness({ steps: { work: { text: "ok" } } }), id: "codex" };
  const h = await createServiceHarness(dirname(tempPath()), { harness, readBilling: async () => "per_use" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({
      id: "codex",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const flow = makeFlow([
      { id: "work", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] },
    ]);
    const hash = `sha256:${"a".repeat(64)}`;
    h.service.engine.registerFlow(flow, hash);
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const run = h.service.engine.beginStart(flow.id, {
      project: h.dataDir,
      agent: { agent: "codex", model: "gpt-6.1-sol", choice: "main" },
    });
    await run.settled;
    expect(h.store.getRun(run.run.id)).toMatchObject({
      state: "blocked",
      cause: { code: "cost_not_reported" },
    });
    expect(h.store.getHarnessState("codex")?.billing).toBe("per_use");
    expect(harness.calls).toHaveLength(0);
    expect(h.store.getSetting("spending-pause")).toBeUndefined();
  } finally {
    await h.close();
    cleanup();
  }
});

test("B-24.T8 an unreadable sign-in status clears stale plan billing", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const store = await openSqliteStore(":memory:");
  try {
    store.putHarnessState({ id: "codex", state: "ready", stateAt: "2026-11-20T00:00:00Z", billing: "plan" });
    const gate = createSpendingGate({
      store,
      now: () => new Date("2026-11-20T00:00:00Z"),
      zone: "UTC",
      readBilling: async () => {
        throw new Error("unreadable");
      },
    });
    expect(await gate.checkFresh("codex")).toBe("no_cost");
    expect(store.getHarnessState("codex")?.billing).toBe("unknown");
  } finally {
    store.close();
  }
});

const estimateNow = new Date("2026-11-20T00:00:00Z");
const estimateRow = (
  fields: {
    harness?: string;
    at?: string;
    billing?: "plan" | "per_use";
    costUsd?: number;
    exit?: string;
    kind?: "worker" | "judge" | "brain" | "poll";
  } = {},
) => ({
  at: "2026-11-19T00:00:00Z",
  harness: "claude-code",
  exit: "interrupted",
  kind: "worker" as const,
  ...fields,
});

test("B-24.T10 TC-j12-27 TC-SR9-02 estimates a stopped call from two reported costs", () => {
  const rows = [estimateRow({ costUsd: 4 }), estimateRow({ costUsd: 6 }), estimateRow()];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBe(15);
  expect(rows[2]).not.toHaveProperty("costUsd");
});

test("B-24.T10 TC-j12-27 estimates earlier stopped calls when a cost is reported", () => {
  const stopped = estimateRow();
  expect(spentThisMonth([stopped], estimateNow, "UTC")).toBe(0);
  expect(spentThisMonth([stopped, estimateRow({ costUsd: 4 })], estimateNow, "UTC")).toBe(8);
});

test("B-24.T10 TC-SR9-02 excludes quota and auth exits without costs", () => {
  const rows = [estimateRow({ costUsd: 4 }), estimateRow({ exit: "quota" }), estimateRow({ exit: "auth" })];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBe(4);
});

test("B-24.T10 TC-SR9-02 excludes plan rows from totals and averages", () => {
  const rows = [
    estimateRow({ costUsd: 4 }),
    estimateRow(),
    estimateRow({ billing: "plan", costUsd: 100 }),
    estimateRow({ billing: "plan" }),
  ];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBe(8);
});

test("B-24.T10 TC-SR9-02 averages only the same agent across stored months", () => {
  const rows = [
    estimateRow({ at: "2026-10-19T00:00:00Z", costUsd: 4 }),
    estimateRow(),
    estimateRow({ harness: "other", at: "2026-10-19T00:00:00Z", costUsd: 100 }),
  ];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBe(4);
});

test("B-24.T10 TC-AGT-27 pauses when estimated spending reaches the limit", () => {
  const settings = new Map<string, unknown>();
  const rows = [estimateRow({ costUsd: 6 }), estimateRow()];
  const store = {
    getSetting: (key: string) => settings.get(key),
    putSetting: (key: string, value: unknown) => settings.set(key, value),
    getHarnessState: () => ({ billing: "per_use" }),
    listUsage: () => rows,
  } as unknown as Store;
  const gate = createSpendingGate({ store, now: () => estimateNow, zone: "UTC" });
  expect(gate.check("claude-code")).toBe("paused");
  expect(settings.get("spending-pause")).toMatchObject({ state: "pending" });
  expect(rows[1]).not.toHaveProperty("costUsd");
});

test("B-24.T11 estimates each call kind from its own reported costs", () => {
  const rows = [
    ...Array.from({ length: 40 }, () => estimateRow({ kind: "brain", costUsd: 0.03 })),
    estimateRow({ kind: "worker", costUsd: 3 }),
    ...Array.from({ length: 5 }, () => estimateRow({ kind: "worker" })),
  ];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBeCloseTo(19.2);
});

test("B-24.T11 falls back to the agent average when a call kind has no reported cost", () => {
  const rows = [
    estimateRow({ kind: "brain", costUsd: 0.03 }),
    estimateRow({ kind: "worker", costUsd: 3 }),
    estimateRow({ kind: "judge" }),
  ];
  expect(spentThisMonth(rows, estimateNow, "UTC")).toBeCloseTo(4.545);
});
