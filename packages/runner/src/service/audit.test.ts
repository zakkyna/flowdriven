import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { createAuditHandler } from "./audit.ts";

test("B-19.T10 / TC-SR7-07 audit hides paths, addresses and text", async () => {
  const store = await openSqliteStore(tempPath());
  try {
    store.appendAudit({
      at: "2026-11-20T07:41:00Z",
      kind: "page_read",
      detail: {
        tool: "Browser",
        path: "/private/file",
        address: "https://example.test/private",
        text: "private text",
      },
    });
    expect(createAuditHandler(store)({})).toMatchObject([{ detail: { tool: "Browser" } }]);
    expect(JSON.stringify(createAuditHandler(store)({}))).not.toMatch(/private|example\.test/);
  } finally {
    store.close();
    cleanup();
  }
});

test("B-19.T10 / TC-SR7-07 preserves only safe place labels and never page text", async () => {
  const store = await openSqliteStore(tempPath());
  try {
    store.appendAudit({
      at: "2026-11-20T07:41:00Z",
      kind: "page_withheld",
      detail: {
        tool: "Browser",
        place: { label: "Job site", value: "/private/file" },
        address: "https://example.test",
        sentence: "private page text",
      },
    });
    store.appendAudit({
      at: "2026-11-20T07:41:01Z",
      kind: "page_read",
      detail: { tool: "Browser", place: { label: "/private/file" } },
    });
    const rows = createAuditHandler(store)({});
    expect(rows[0]?.detail).toEqual({ tool: "Browser", place: "Job site" });
    expect(rows[1]?.detail).toEqual({ tool: "Browser" });
  } finally {
    store.close();
    cleanup();
  }
});

test("B-19.T11 / TC-SR7-07 rule and approval history use the flow touch label", async () => {
  const { pendingDecision } = await import("../test-helpers/builders.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const approval = pendingDecision(store, { id: "label", createdAt: "2026-11-20T07:41:00Z" });
    const run = store.getRun(approval.runId);
    if (!run) throw new Error("Missing run");
    const flow = store.getFlow(run.flowId, run.flowHash);
    if (!flow || !flow.manifest || typeof flow.manifest !== "object") throw new Error("Missing flow");
    store.putFlow({
      ...flow,
      manifest: {
        ...flow.manifest,
        format: "flowdriven-flow/1.2",
        touches: [
          { id: "write", sentence: "Write list.md in the out folder", effect: "change", rule: "asks_first" },
        ],
      },
    });
    store.updateApproval(approval.id, {
      touchId: "write",
      call: { tool: "write_file", input: { path: "/private/file" } },
    });
    store.appendAudit({
      at: approval.createdAt,
      kind: "rule_used",
      runId: run.id,
      detail: { touchId: "write" },
    });
    store.appendAudit({
      at: approval.createdAt,
      kind: "decision_made",
      runId: run.id,
      detail: { approvalId: approval.id, decision: "approve" },
    });
    const rows = createAuditHandler(store)({ runId: run.id });
    expect(rows.map((row) => row.detail.title)).toEqual([
      "Write list.md in the out folder",
      "Write list.md in the out folder",
    ]);
    expect(JSON.stringify(rows)).not.toContain("/private/file");
  } finally {
    store.close();
  }
});
