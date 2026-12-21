import { FlowManifest, parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test } from "vitest";
import { callGrant, digestCall } from "./connectors/grants.ts";
import type { ApprovalRow, Store } from "./storage.ts";
import { setup } from "./test-helpers/engine.ts";
import { legacyGrant } from "./test-helpers/policy-fixture.ts";

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});
const parsed = parseManifest({
  format: "flowdriven-flow/1.1",
  id: "local.held",
  name: "Held",
  kind: "build",
  steps: [
    {
      id: "send",
      title: "Send",
      do: "worker",
      instructions: "Send",
      checks: [{ type: "contains", pattern: "ok" }],
    },
  ],
});
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const manifest = parsed.manifest;
const input = { id: "draft-1" };
const grant = callGrant("mail", "delete_draft", digestCall("delete_draft", input));
async function ready(itemKey = "") {
  const c = await setup(manifest, { steps: { send: { text: "ok" } } });
  stores.push(c.store);
  const run = {
    id: "run-1",
    flowId: manifest.id,
    flowHash: `sha256:${"0".repeat(64)}`,
    flowVersion: manifest.version,
    state: "waiting_approval" as const,
    project: ".",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: c.clock.now().toISOString(),
  };
  c.store.createRun(run);
  c.store.upsertStep({
    runId: run.id,
    stepId: "send",
    itemKey,
    state: "waiting_approval",
    attempts: [],
    outputs: {},
    checks: [],
  });
  const approval: ApprovalRow = {
    id: "ap-1",
    kind: "risky_action",
    runId: run.id,
    stepId: "send",
    itemKey,
    summary: "Delete draft",
    payload: "Delete draft",
    approves: [grant],
    onExpiry: "fail",
    createdAt: run.startedAt,
    expiresAt: "2026-11-12T09:00:00.000Z",
    state: "pending",
    riskyAction: "delete",
    call: { tool: "delete_draft", input },
  };
  c.store.createApproval(approval);
  return { ...c, run, approval };
}
test("approve: the approval is approved, a grant <requirement>.<tool>#<digest> is stored at the item key, the audit has call_approved with approvalId, stepId, itemKey and tool, and the run is running again", async () => {
  const c = await ready("j1");
  const begun = c.engine.beginDecide(c.approval.id, "approve");
  expect(begun.run.state).toBe("running");
  expect(c.store.getApproval(c.approval.id)).toMatchObject({
    state: "approved",
    resolvedAt: c.clock.now().toISOString(),
  });
  expect(!!c.store.findGrant(legacyGrant(c.run.id, "send", "j1", grant))).toBe(true);
  expect(!!c.store.findGrant(legacyGrant(c.run.id, "send", "other", grant))).toBe(false);
  expect(c.store.listAudit(c.run.id)).toContainEqual(
    expect.objectContaining({
      kind: "call_approved",
      detail: { approvalId: "ap-1", stepId: "send", itemKey: "j1", tool: "delete_draft" },
    }),
  );
  expect(c.store.getStep(c.run.id, "send", "j1")?.state).toBe("pending");
  await begun.settled;
});
test("after approve the step is run again by the walk and the run ends done, and no grant is counted as used", async () => {
  const c = await ready();
  expect((await c.engine.decide("ap-1", "approve")).state).toBe("done");
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["send"]);
  expect(c.store.findGrant(legacyGrant(c.run.id, "send", "", grant))).toBeDefined();
  expect(c.store.findGrant(legacyGrant(c.run.id, "send", "", grant))?.usedAt).toBeUndefined();
});
test("the retry gives the harness unused approved calls and used calls from this step", async () => {
  const c = await ready();
  const firstGrant = legacyGrant(c.run.id, "send", "", grant);
  c.store.updateApproval("ap-1", { state: "approved" });
  c.store.putCallGrant(firstGrant);
  c.store.useGrant(firstGrant, c.clock.now().toISOString());
  const nextInput = { id: "draft-2" };
  const nextDigest = digestCall("delete_draft", nextInput);
  const nextGrant = callGrant("mail", "delete_draft", nextDigest);
  const second: ApprovalRow = {
    ...c.approval,
    id: "ap-2",
    state: "pending",
    call: { tool: "delete_draft", input: nextInput },
    approves: [nextGrant],
  };
  c.store.createApproval(second);
  await c.engine.decide("ap-2", "approve");
  expect(c.harness.calls.at(-1)).toMatchObject({
    approvedCalls: [{ tool: "delete_draft", input: nextInput }],
    madeCalls: [{ tool: "delete_draft", input }],
  });
});
test("TC-ENG-12: rejecting a held call skips it and completes the run", async () => {
  const c = await ready();
  const result = await c.engine.decide("ap-1", "reject");
  expect(result.state).toBe("done");
  expect(c.store.getStep(c.run.id, "send")).toMatchObject({
    state: "skipped",
    skipped: { because: "rejected", approvalId: "ap-1" },
  });
  expect(c.harness.calls).toHaveLength(0);
});
test("TC-ENG-15: a held call still waits after 25 hours", async () => {
  const c = await ready();
  c.clock.advance(25 * 3_600_000);
  await c.engine.sweepExpired();
  expect(c.store.getApproval("ap-1")?.state).toBe("pending");
  expect(c.store.getRun(c.run.id)?.state).toBe("waiting_approval");
  expect(c.harness.calls).toHaveLength(0);
});
test("TC-j24-08 reject skips the step and keeps another decision pending", async () => {
  const c = await ready();
  c.store.createApproval({ ...c.approval, id: "ap-2" });
  const result = await c.engine.decide("ap-1", "reject");
  expect(result.state).toBe("waiting_approval");
  expect(c.store.getApproval("ap-1")).toMatchObject({
    state: "rejected",
    resolvedAt: c.clock.now().toISOString(),
  });
  expect(c.store.getApproval("ap-2")?.state).toBe("pending");
  expect(c.store.getStep(c.run.id, "send")).toMatchObject({
    state: "skipped",
    skipped: { because: "rejected", approvalId: "ap-1" },
  });
  expect(c.store.listAudit(c.run.id)).toContainEqual(
    expect.objectContaining({
      kind: "call_rejected",
      detail: { approvalId: "ap-1", stepId: "send", itemKey: "", tool: "delete_draft" },
    }),
  );
  expect(c.harness.calls).toHaveLength(0);
});
test("TC-ENG-14 reject for a loop item skips that item", async () => {
  const c = await ready("j1");
  c.store.upsertItem({
    runId: c.run.id,
    loopId: "loop",
    key: "j1",
    position: 0,
    item: {},
    status: "running",
  });
  await c.engine.decide("ap-1", "reject");
  expect(c.store.listItems(c.run.id).at(0)).toMatchObject({
    status: "skipped",
    skipped: { because: "rejected", approvalId: "ap-1" },
  });
});
test("TC-RUL-04 a second decision is refused and a late approval succeeds", async () => {
  const c = await ready();
  await c.engine.decide("ap-1", "reject");
  expect(() => c.engine.beginDecide("ap-1", "approve")).toThrow("This approval was already decided.");
  const d = await ready();
  d.clock.advance(24 * 3_600_000 + 1);
  expect((await d.engine.decide("ap-1", "approve")).state).toBe("done");
});
test("a decision for a run that is not waiting is refused with Run is not waiting for approval.", async () => {
  const c = await ready();
  c.store.updateRun(c.run.id, { state: "failed" });
  expect(() => c.engine.beginDecide("ap-1", "approve")).toThrow("Run is not waiting for approval.");
});
test("beginDecide on an ask still throws Not a result sign-off.", async () => {
  const c = await ready();
  c.store.updateApproval("ap-1", { kind: "ask" });
  expect(() => c.engine.beginDecide("ap-1", "approve")).toThrow("Not a result sign-off.");
});
test("TC-j24-29 a held call remains pending after 24 hours", async () => {
  const c = await ready();
  c.clock.advance(24 * 3_600_000 + 1);
  await c.engine.sweepExpired();
  expect(c.store.getApproval("ap-1")?.state).toBe("pending");
  expect(c.store.getStep(c.run.id, "send")?.state).toBe("waiting_approval");
  expect(c.store.getRun(c.run.id)?.state).toBe("waiting_approval");
  expect(c.harness.calls).toEqual([]);
});
test("recoverAfterCrash leaves a run that waits for a held call in waiting_approval with its approval pending", async () => {
  const c = await ready();
  expect(await c.engine.recoverAfterCrash()).toEqual([]);
  expect(c.store.getRun(c.run.id)?.state).toBe("waiting_approval");
  expect(c.store.getApproval("ap-1")?.state).toBe("pending");
});

test("beginAnswer stores no grant for a pick whose key starts with # or is empty, and still passes the step with the picked items", async () => {
  const c = await ready();
  const items = [{ id: "#0" }, { id: "" }, { id: "valid" }];
  c.store.updateApproval("ap-1", {
    kind: "ask",
    approves: ["mail.delete_draft"],
    maxPick: 3,
    payload: { options: items.map((item) => ({ key: item.id, item })) },
  });
  const begun = c.engine.beginAnswer("ap-1", { picks: ["#0", "", "valid"] });
  expect(!!c.store.findPickGrant(legacyGrant(c.run.id, "*", "#0", "mail.delete_draft"))).toBe(false);
  expect(!!c.store.findPickGrant(legacyGrant(c.run.id, "*", "", "mail.delete_draft"))).toBe(false);
  expect(!!c.store.findPickGrant(legacyGrant(c.run.id, "*", "valid", "mail.delete_draft"))).toBe(true);
  expect(c.store.getStep(c.run.id, "send")).toMatchObject({ state: "passed", outputs: { choice: items } });
  expect(c.store.listAudit(c.run.id)).toContainEqual(
    expect.objectContaining({
      kind: "ask_answered",
      detail: { approvalId: "ap-1", picks: ["#0", "", "valid"] },
    }),
  );
  await begun.settled;
});

test("TC-SR8-06 Quit during a send-capable step records the crash warning", async () => {
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.quit",
    name: "Quit",
    kind: "build",
    requirements: [{ id: "mail", type: "mcp_server", ref: "connector:gmail", tools: ["send_message"] }],
    steps: [
      {
        id: "send",
        do: "worker",
        instructions: "Send",
        uses: ["mail"],
        checks: [{ type: "contains", pattern: "ok" }],
      },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const c = await setup(parsed.manifest, { steps: { send: { exit: "interrupted" } } });
  stores.push(c.store);
  const run = await c.engine.startRun(parsed.manifest.id, { project: "/tmp" });
  expect(run).toMatchObject({ state: "interrupted", cause: { code: "crash", params: { step: "send" } } });
  expect(c.store.getStep(run.id, "send")?.state).toBe("interrupted");
});

test("TC-SR1-27 outside-flow holds create a decision and one audit record", async () => {
  const tool = "mcp__claude_ai_Gmail__forward";
  const input = { to: ["x@example.test"], threadId: "thread-sam" };
  const digest = digestCall(tool, input);
  const c = await setup(manifest, {
    steps: {
      send: {
        hold: {
          requirementId: "gmail",
          tool,
          input,
          digest,
          action: "send",
          effect: "send",
          outsideFlow: true,
          touchId: "never",
        },
      },
    },
  });
  stores.push(c.store);
  const run = await c.engine.startRun(manifest.id, { project: "/tmp" });
  expect(run.state).toBe("waiting_approval");
  const row = c.store.listApprovals({ runId: run.id }).at(0);
  expect(row).toMatchObject({ kind: "outside_flow", effect: "send", call: { tool, input } });
  expect(row?.similarGroup).toBeUndefined();
  expect(c.store.listAudit(run.id).filter((a) => a.kind === "call_held")).toMatchObject([
    { detail: { approvalId: row?.id, tool, effect: "send", digest } },
  ]);
  if (!row) throw new Error("Missing approval");
  const { createRunnerService } = await import("./service/service.ts");
  const service = createRunnerService({ store: c.store, mode: "demo", dataDir: ".", now: c.clock.now });
  try {
    const listed = await service.call("approvals.list", { runId: run.id });
    expect(listed).toMatchObject([
      { id: row.id, kind: "outside_flow", effect: "send", canAlwaysAllow: false, editable: false },
    ]);
    expect((listed as Array<Record<string, unknown>>)[0]).not.toHaveProperty("similarGroup");
  } finally {
    service.stop();
  }
});

test.each(["tooLarge", "tooMany"] as const)(
  "TC-SR1-27 %s records a blocked hold without an approval id",
  async (branch) => {
    const tool = "WebFetch";
    const input = { url: branch === "tooLarge" ? "x".repeat(5000) : "https://example.test" };
    const digest = digestCall(tool, input);
    let store: Store;
    const c = await setup(manifest, {
      steps: {
        send: (req) => {
          if (branch === "tooMany")
            for (let i = 0; i < 3; i++)
              store.createApproval({
                id: `old-${i}`,
                kind: "outside_flow",
                runId: req.runId,
                stepId: req.stepId,
                itemKey: req.itemKey,
                summary: "Old",
                payload: "Old",
                approves: [`other#${i}`],
                onExpiry: "fail",
                createdAt: "2026-11-11T09:00:00.000Z",
                expiresAt: "2026-11-12T09:00:00.000Z",
                state: "rejected",
                effect: "change",
              });
          return { hold: { requirementId: tool, tool, input, digest, effect: "change", outsideFlow: true } };
        },
      },
    });
    store = c.store;
    stores.push(store);
    const run = await c.engine.startRun(manifest.id, { project: "/tmp" });
    expect(run.state).toBe("blocked");
    const records = store.listAudit(run.id).filter((row) => row.kind === "call_held");
    expect(records).toMatchObject([{ detail: { tool, effect: "change", digest } }]);
    expect(records[0]?.detail).not.toHaveProperty("approvalId");
  },
);

test("TC-SR1-27 reusing a pending hold writes no duplicate audit", async () => {
  const tool = "WebFetch";
  const input = { url: "https://example.test" };
  const digest = digestCall(tool, input);
  let store: Store;
  const c = await setup(manifest, {
    steps: {
      send: (req) => {
        store.createApproval({
          id: "existing",
          kind: "outside_flow",
          runId: req.runId,
          stepId: req.stepId,
          itemKey: req.itemKey,
          summary: "Old",
          payload: "Old",
          approves: [`${tool}#${digest}`],
          onExpiry: "fail",
          createdAt: "2026-11-11T09:00:00.000Z",
          expiresAt: "2026-11-12T09:00:00.000Z",
          state: "pending",
          effect: "change",
        });
        return { hold: { requirementId: tool, tool, input, digest, effect: "change", outsideFlow: true } };
      },
    },
  });
  store = c.store;
  stores.push(store);
  const run = await c.engine.startRun(manifest.id, { project: "/tmp" });
  expect(run.state).toBe("waiting_approval");
  expect(store.listApprovals({ runId: run.id })).toHaveLength(1);
  expect(store.listAudit(run.id).filter((row) => row.kind === "call_held")).toEqual([]);
});

test("TC-j23-07 a held run retains the version it started with", async () => {
  const c = await ready();
  const step = manifest.steps[0];
  if (!step) throw new Error("Missing step");
  const next = {
    ...manifest,
    version: "1.1.0",
    steps: [{ ...step, id: "new-step", title: "New step" }],
  };
  c.engine.registerFlow(next, `sha256:${"1".repeat(64)}`);
  expect(c.store.getRun(c.run.id)?.flowHash).toBe(c.run.flowHash);
  expect(
    FlowManifest.parse(c.store.getFlow(c.run.flowId, c.run.flowHash)?.manifest).steps.map((item) => item.id),
  ).toEqual(["send"]);
  expect(FlowManifest.parse(c.store.getFlow(c.run.flowId)?.manifest).steps.map((item) => item.id)).toEqual([
    "new-step",
  ]);
  c.store.putFlowHead({
    id: manifest.id,
    name: manifest.name,
    summary: "",
    headHash: `sha256:${"1".repeat(64)}`,
    createdAt: c.run.startedAt,
    updatedAt: c.run.startedAt,
    origin: { kind: "demo" },
  });
  c.store.createRun({ ...c.run, id: "run-queued", state: "queued" });
  c.store.createRun({
    ...c.run,
    id: "run-new",
    state: "done",
    flowHash: `sha256:${"1".repeat(64)}`,
    flowVersion: next.version,
  });
  const { createRunnerService } = await import("./service/service.ts");
  const service = createRunnerService({ store: c.store, dataDir: ".", mode: "demo", now: c.clock.now });
  try {
    expect(await service.call("runs.status", { runId: c.run.id })).toMatchObject({
      flowHash: c.run.flowHash,
      versionChanged: true,
    });
    expect(await service.call("runs.status", { runId: "run-queued" })).toMatchObject({
      flowHash: c.run.flowHash,
      versionChanged: true,
    });
    expect(await service.call("runs.status", { runId: "run-new" })).toMatchObject({
      flowHash: `sha256:${"1".repeat(64)}`,
      versionChanged: false,
    });
    await c.engine.decide(c.approval.id, "approve");
    expect(c.store.getRun(c.run.id)?.flowHash).toBe(c.run.flowHash);
  } finally {
    service.stop();
  }
});
