import { dirname } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { scriptedHarness } from "../scripted-harness.ts";
import { makeFlow } from "../test-helpers/review-flow.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";

afterEach(cleanup);

test("TC-j12-25 TC-j25-33 TC-SR9-01 TC-SR9-04 TC-SR9-12 TC-AGT-27 pauses calls until the local month changes", async () => {
  const harness = scriptedHarness({ steps: { a: { text: "done" } } });
  const notices: unknown[] = [];
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    instant: "2026-11-20T03:00:00Z",
    zone: "Asia/Bangkok",
    notify: (notice) => notices.push(notice),
  });
  try {
    h.store.addUsage({
      at: "2026-11-19T00:00:00Z",
      runId: "usage",
      stepId: "a",
      itemKey: "",
      attempt: 1,
      kind: "worker",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10,
    });
    const flow = makeFlow([
      { id: "a", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "done" }] },
    ]);
    h.service.engine.registerFlow(flow, `sha256:${"a".repeat(64)}`);
    const run = h.service.engine.beginStart(flow.id, { project: h.dataDir });
    await vi.waitFor(
      () =>
        expect(h.store.getRun(run.run.id)).toMatchObject({
          state: "waiting_approval",
          cause: { code: "spending_limit" },
        }),
      { timeout: 1000 },
    );
    const other = makeFlow(
      [{ id: "a", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "done" }] }],
      { id: "local.other" },
    );
    h.service.engine.registerFlow(other, `sha256:${"b".repeat(64)}`);
    const second = h.service.engine.beginStart(other.id, {
      project: h.dataDir,
      start: { source: "schedule", slotAt: h.clock.now().toISOString() },
    });
    await vi.waitFor(() => expect(h.store.getRun(second.run.id)?.state).toBe("waiting_approval"), WAIT);
    expect(harness.calls).toHaveLength(0);
    expect(await h.call("approvals.list", {})).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "budget_raise", state: "pending" })]),
    );
    expect(await h.call("activity.summary", {})).toMatchObject({ needsYouCount: 1 });
    expect(notices).toEqual([
      expect.objectContaining({
        kind: "approval_waiting",
        title: { key: "notice.decisionTitle" },
        body: { key: "notice.decisionBody" },
        target: { screen: "activity" },
      }),
    ]);
    h.clock.advance(25 * 3600000);
    await h.service.engine.sweepExpired();
    expect(h.store.getRun(run.run.id)?.state).toBe("waiting_approval");
    h.clock.advance(Date.parse("2026-11-30T17:00:00Z") - h.clock.now().getTime());
    await h.service.engine.sweepExpired();
    expect((await run.settled).state).toBe("done");
    expect((await second.settled).state).toBe("done");
    expect(harness.calls).toHaveLength(2);
    expect(h.store.getSetting("spending-pause")).toMatchObject({ state: "expired", resolvedVia: "expiry" });
  } finally {
    await h.close();
  }
});

test("TC-SR9-01 TC-AGT-27 a call crossing the limit holds the next call", async () => {
  const harness = scriptedHarness({ steps: { a: { text: "done" }, b: { text: "done" } } });
  const original = harness.runStep;
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    instant: "2026-11-20T03:00:00Z",
    zone: "UTC",
  });
  try {
    const usage = (costUsd: number) =>
      h.store.addUsage({
        at: h.clock.now().toISOString(),
        runId: "usage",
        stepId: "a",
        itemKey: "",
        attempt: 1,
        kind: "worker",
        harness: "claude-code",
        models: [],
        turns: 1,
        wallMs: 0,
        queuedMs: 0,
        exit: "ok",
        billing: "per_use",
        costUsd,
      });
    usage(9.9);
    harness.runStep = async (req) => {
      const result = await original(req);
      if (req.stepId === "a") usage(0.3);
      return result;
    };
    const flow = makeFlow(
      ["a", "b"].map((id) => ({
        id,
        do: "worker",
        instructions: "Work",
        checks: [{ type: "contains", pattern: "done" }],
      })),
    );
    h.service.engine.registerFlow(flow, `sha256:${"c".repeat(64)}`);
    const run = h.service.engine.beginStart(flow.id, { project: h.dataDir });
    await vi.waitFor(() => expect(h.store.getRun(run.run.id)?.state).toBe("waiting_approval"), WAIT);
    expect(harness.calls.map((call) => call.stepId)).toEqual(["a"]);
    h.service.engine.stopRun(run.run.id, "person");
    await run.settled;
  } finally {
    await h.close();
  }
});
