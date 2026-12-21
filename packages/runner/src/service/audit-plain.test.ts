import { expect, test } from "vitest";
import { demoFlow } from "../demo/demo-flow.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { createRunnerService } from "./service.ts";

test("TC-j25-38 audit.list keeps start, stop and resume codes without private identifiers", async () => {
  const path = tempPath();
  const store = await openSqliteStore(path);
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { manifest, files } = demoFlow();
    const flow = { ...manifest, name: "Fill timesheet" };
    store.putFlow({
      id: flow.id,
      hash: `sha256:${"a".repeat(64)}`,
      version: flow.version,
      manifest: flow,
      files,
      registeredAt: "2026-11-19T10:00:00.000Z",
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "start_requested",
      detail: {
        flowId: flow.id,
        source: "chat",
        outcome: "started",
        startId: "start-chat",
        runId: "run-chat",
      },
    });
    store.claimStart({
      id: "start-schedule",
      flowId: flow.id,
      at: "2026-11-19T14:03:00.000Z",
      source: "schedule",
      outcome: "started",
      slotAt: "2026-11-19T07:00:00.000Z",
      request: {},
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "start_requested",
      detail: {
        flowId: flow.id,
        source: "schedule",
        outcome: "started",
        startId: "start-schedule",
        runId: "run-schedule",
      },
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "start_requested",
      detail: {
        flowId: flow.id,
        source: "flows",
        outcome: "started",
        startId: "start-flows",
        runId: "run-flows",
      },
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "start_requested",
      detail: {
        flowId: flow.id,
        source: "again",
        outcome: "started",
        startId: "start-again",
        runId: "run-again",
      },
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "run_stopped",
      runId: "run-chat",
      detail: { runId: "run-chat", by: "window", outcome: "stopped", path: "/private/example" },
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "run_resumed",
      runId: "run-chat",
      detail: { runId: "run-chat", by: "window", outcome: "resumed", approvalId: "ap-private" },
    });
    store.appendAudit({
      at: "2026-11-19T14:03:00.000Z",
      kind: "start_requested",
      detail: {
        flowId: flow.id,
        source: "flows",
        outcome: "needs_confirmation",
        reason: "flow_new",
        startId: "start-refused",
        apiKey: "sk-" + "a".repeat(24),
      },
    });
    const rows = (await service.call("audit.list", {})) as Array<{
      kind: string;
      detail: Record<string, unknown>;
    }>;
    expect(rows.map(({ kind, detail }) => [kind, detail])).toEqual([
      ["start_requested", { source: "chat", outcome: "started", flowName: "Fill timesheet" }],
      [
        "start_requested",
        {
          source: "schedule",
          outcome: "started",
          flowName: "Fill timesheet",
          slotAt: "2026-11-19T07:00:00.000Z",
        },
      ],
      ["start_requested", { source: "flows", outcome: "started", flowName: "Fill timesheet" }],
      ["start_requested", { source: "again", outcome: "started", flowName: "Fill timesheet" }],
      ["run_stopped", { by: "window", outcome: "stopped" }],
      ["run_resumed", { by: "window", outcome: "resumed" }],
      [
        "start_requested",
        { source: "flows", outcome: "needs_confirmation", reason: "flow_new", flowName: "Fill timesheet" },
      ],
    ]);
    expect(JSON.stringify(rows.map((row) => row.detail))).not.toMatch(
      /run-chat|start-|ap-private|private\/example|sk-/,
    );
    expect(store.listAudit().at(-3)?.detail).toMatchObject({ runId: "run-chat" });
  } finally {
    service.stop();
    store.close();
    cleanup();
  }
});
