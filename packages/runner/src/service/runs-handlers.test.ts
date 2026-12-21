import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createRunnerService } from "./service.ts";

test("TC-ENG-23 audit.list returns ordered structured records and remains append-only", async () => {
  const path = tempPath();
  const store = await openSqliteStore(path);
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    store.createRun({
      id: "run-1",
      flowId: "flow",
      flowHash: "hash",
      flowVersion: "1",
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-19T10:00:00.000Z",
    });
    for (const [kind, runId] of [
      ["start", "run-1"],
      ["other", "run-2"],
      ["held", "run-1"],
      ["approved", "run-1"],
      ["end", "run-1"],
    ] as const) {
      store.appendAudit({
        at: "2026-11-19T10:00:00.000Z",
        kind,
        runId,
        detail: { kind, count: 1, ok: true, missing: null, ids: ["a"] },
      });
    }
    const rows = await service.call("audit.list", { runId: "run-1" });
    expect(rows).toEqual(
      [1, 3, 4, 5].map((id, index) => ({
        id,
        at: "2026-11-19T10:00:00.000Z",
        kind: ["start", "held", "approved", "end"][index],
        runId: "run-1",
        detail: {
          kind: ["start", "held", "approved", "end"][index],
          count: 1,
          ok: true,
          missing: null,
          ids: ["a"],
        },
      })),
    );
    expect(await service.call("audit.list", { afterId: 2, limit: 2 })).toEqual(
      (rows as unknown[]).slice(1, 3),
    );
    store.appendAudit({
      at: "2026-11-19T10:00:00.000Z",
      kind: "run_error",
      runId: "run-1",
      detail: { message: "private message", code: "internal_error", settings: { count: 2 } },
    });
    expect(await service.call("audit.list", { afterId: 5 })).toEqual([
      {
        id: 6,
        at: "2026-11-19T10:00:00.000Z",
        kind: "run_error",
        runId: "run-1",
        detail: { code: "internal_error", "settings.count": 2 },
      },
    ]);
    const db = new DatabaseSync(path);
    try {
      expect(() => db.exec("UPDATE audit_log SET kind = 'changed'")).toThrow();
      expect(() => db.exec("DELETE FROM audit_log")).toThrow();
    } finally {
      db.close();
    }
  } finally {
    service.stop();
    store.close();
    cleanup();
  }
});

test("TC-ENG-22 runs.list filters and pages", async () => {
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest, files } = demoFlow();
    const hash = `sha256:${"a".repeat(64)}`;
    store.putFlow({
      id: manifest.id,
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    store.putFlow({
      id: "other",
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    for (let i = 0; i < 8; i++)
      store.createRun({
        id: `run-${i}`,
        flowId: i < 5 ? manifest.id : "other",
        flowHash: hash,
        flowVersion: manifest.version,
        flowName: i < 5 ? manifest.name : "Other",
        state: i < 2 ? "stopped" : "done",
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        start: { source: (["flows", "schedule", "chat", "again"] as const)[i % 4] ?? "flows" },
        agent: { agent: "claude-code", choice: "main" },
        startedAt: `2026-11-19T10:0${i}:00.000Z`,
        ...(i === 5 ? { endedAt: "2026-11-19T10:05:30.000Z" } : {}),
      });
    const all = (await service.call("runs.list", {})) as Array<Record<string, unknown>>;
    expect(all.map((r) => r.id)).toEqual([
      "run-7",
      "run-6",
      "run-5",
      "run-4",
      "run-3",
      "run-2",
      "run-1",
      "run-0",
    ]);
    expect(
      ((await service.call("runs.list", { source: "schedule" })) as Array<{ id: string }>).map((r) => r.id),
    ).toEqual(["run-5", "run-1"]);
    expect(
      all.every(
        (r) =>
          typeof r.flowName === "string" &&
          typeof r.source === "string" &&
          typeof r.agent === "string" &&
          typeof r.versionChanged === "boolean",
      ),
    ).toBe(true);
    expect(
      ((await service.call("runs.list", { flowId: manifest.id })) as Array<{ id: string }>).map((r) => r.id),
    ).toEqual(["run-4", "run-3", "run-2", "run-1", "run-0"]);
    expect(
      ((await service.call("runs.list", { state: "stopped" })) as Array<{ id: string }>).map((r) => r.id),
    ).toEqual(["run-1", "run-0"]);
    const first = (await service.call("runs.list", { limit: 3 })) as Array<Record<string, unknown>>;
    const second = (await service.call("runs.list", {
      limit: 3,
      before: first[2]?.endedAt ?? first[2]?.startedAt,
    })) as Array<Record<string, unknown>>;
    expect(first.map((r) => r.id)).toEqual(["run-7", "run-6", "run-5"]);
    expect(second.map((r) => r.id)).toEqual(["run-4", "run-3", "run-2"]);
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-RES-09 runs.status shows billing, flow availability and retry", async () => {
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest, files } = demoFlow();
    const hash = `sha256:${"a".repeat(64)}`;
    store.putFlow({
      id: manifest.id,
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    for (let i = 0; i < 6; i++) {
      store.createRun({
        id: `run-${i}`,
        flowId: manifest.id,
        flowHash: hash,
        flowVersion: manifest.version,
        flowName: "Original name",
        state: i === 5 ? "blocked" : "done",
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: "2026-11-19T10:00:00.000Z",
        ...(i === 5
          ? { blockedReason: "Missing requirement", cause: { code: "requirement_missing" as const } }
          : {}),
      });
      if (i < 3)
        store.addUsage({
          at: "2026-11-19T10:00:00.000Z",
          runId: `run-${i}`,
          stepId: "step",
          itemKey: "",
          attempt: 1,
          kind: "worker",
          harness: "claude-code",
          models: [],
          turns: 1,
          wallMs: 0,
          queuedMs: 0,
          exit: "ok",
          ...(i === 0
            ? { billing: "plan" as const }
            : i === 1
              ? { billing: "per_use" as const, costUsd: 0.42 }
              : { costUsd: 0 }),
        });
    }
    const status = async (id: number) =>
      (await service.call("runs.status", { runId: `run-${id}` })) as Record<string, unknown>;
    expect((await status(0)).costLine).toEqual({ kind: "plan" });
    expect((await status(1)).costLine).toEqual({ kind: "amount", usd: 0.42 });
    expect((await status(2)).costLine).toEqual({ kind: "none" });
    expect((await status(3)).costLine).toEqual({ kind: "none" });
    expect((await status(2)).canTryAgain).toBe(false);
    expect((await status(5)).canTryAgain).toBe(true);
    store.updateRun("run-5", { state: "needs_login" });
    expect((await status(5)).canTryAgain).toBe(true);
    store.updateRun("run-5", { state: "interrupted" });
    expect((await status(5)).canTryAgain).toBe(true);
    store.updateRun("run-2", { decisionLines: [{ key: "report.youSaidNo", params: { title: "Send" } }] });
    expect(await service.call("runs.report", { runId: "run-2" })).toMatchObject({
      decisionLines: [{ key: "report.youSaidNo", params: { title: "Send" } }],
      result: { kind: "report" },
    });
    store.putFlowHead({
      id: manifest.id,
      name: manifest.name,
      summary: "",
      createdAt: "2026-11-19T00:00:00.000Z",
      origin: { kind: "demo" },
      headHash: hash,
      updatedAt: "2026-11-19T10:00:00.000Z",
      deletedAt: "2026-11-19T11:00:00.000Z",
    });
    expect(await status(3)).toMatchObject({ flowName: "Original name", canRunAgain: false });
    store.putFlowHead({
      id: manifest.id,
      name: manifest.name,
      summary: "",
      createdAt: "2026-11-19T00:00:00.000Z",
      origin: { kind: "demo" },
      headHash: `sha256:${"b".repeat(64)}`,
      updatedAt: "2026-11-19T10:00:00.000Z",
    });
    expect((await status(4)).versionChanged).toBe(true);
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-j20-64 TC-SR5-20 runs.status, runs.report and audit.list expose note states without text in audit", async () => {
  const { RunDetail } = await import("@flowdriven/contracts");
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest, files } = demoFlow();
    const hash = `sha256:${"a".repeat(64)}`;
    store.putFlow({
      id: manifest.id,
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    store.createRun({
      id: "run-notes",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      flowName: manifest.name,
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-19T10:00:00.000Z",
      endedAt: "2026-11-19T10:05:00.000Z",
      notes: [
        {
          id: "n-used",
          text: "Clean used note",
          at: "2026-11-19T10:01:00.000Z",
          fromStep: 2,
          state: "used",
          usedAt: "2026-11-19T10:02:00.000Z",
          outside: false,
        },
        {
          id: "n-unused",
          text: "Pasted unused note",
          at: "2026-11-19T10:03:00.000Z",
          state: "not_used",
          outside: true,
        },
      ],
      decisionLines: [{ key: "report.usedNote", params: { text: "Clean used note" } }],
    });
    store.appendAudit({
      at: "2026-11-19T10:01:00.000Z",
      kind: "run_note_added",
      runId: "run-notes",
      detail: { runId: "run-notes", noteId: "n-used", outside: false },
    });
    store.appendAudit({
      at: "2026-11-19T10:02:00.000Z",
      kind: "run_note_used",
      runId: "run-notes",
      detail: { runId: "run-notes", noteId: "n-used", step: 2 },
    });

    const detail = RunDetail.parse(await service.call("runs.status", { runId: "run-notes" }));
    expect(detail.notes).toEqual([
      {
        id: "n-used",
        text: "Clean used note",
        at: "2026-11-19T10:01:00.000Z",
        fromStep: 2,
        state: "used",
        usedAt: "2026-11-19T10:02:00.000Z",
        outside: false,
      },
      {
        id: "n-unused",
        text: "Pasted unused note",
        at: "2026-11-19T10:03:00.000Z",
        state: "not_used",
        outside: true,
      },
    ]);
    expect(await service.call("runs.report", { runId: "run-notes" })).toMatchObject({
      decisionLines: [{ key: "report.usedNote", params: { text: "Clean used note" } }],
    });
    const audit = await service.call("audit.list", { runId: "run-notes" });
    expect(audit).toEqual([
      {
        id: 1,
        at: "2026-11-19T10:01:00.000Z",
        kind: "run_note_added",
        runId: "run-notes",
        detail: { runId: "run-notes", noteId: "n-used", outside: false },
      },
      {
        id: 2,
        at: "2026-11-19T10:02:00.000Z",
        kind: "run_note_used",
        runId: "run-notes",
        detail: { runId: "run-notes", noteId: "n-used", step: 2 },
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("Clean used note");
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-RES-08 runs.report returns at most three lines, decision lines, chat answer and no saveOffer", async () => {
  const { dirname } = await import("node:path");
  const { vi } = await import("vitest");
  const { digestCall } = await import("../connectors/grants.ts");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup: cleanTmp, tempPath: makeTmp } = await import("../test-helpers/tmp.ts");

  const tool = "log_entry";
  const input = { hours: 2 };
  const harness = scriptedHarness({
    steps: {
      s1: (req) =>
        req.approvedCalls
          ? { text: "ok", outputs: { hours: 2 } }
          : {
              hold: {
                requirementId: "timesheet",
                tool,
                input,
                digest: digestCall(tool, input),
                effect: "change",
              },
            },
      s2: { text: "ok" },
      s3: { text: "ok" },
      s4: { text: "ok" },
      s5: { text: "ok" },
    },
  });
  const h = await createServiceHarness(dirname(makeTmp()), { harness });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.five-steps",
      name: "Five steps",
      steps: [
        {
          id: "s1",
          do: "worker",
          instructions: "Step 1",
          outputs: [{ id: "hours", type: "text" }],
          checks: [],
        },
        { id: "s2", do: "worker", instructions: "Step 2", checks: [] },
        { id: "s3", do: "worker", instructions: "Step 3", checks: [] },
        { id: "s4", do: "worker", instructions: "Step 4", checks: [] },
        { id: "s5", do: "worker", instructions: "Step 5", checks: [] },
      ],
      result: { kind: "chat", answer: ["Logged {hours} hours."] },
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

    const waiting = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    const approval = h.store.listApprovals({ runId: waiting.id, state: "pending" })[0];
    if (!approval) throw new Error("Missing approval");
    await h.call("approvals.resolve", { approvalId: approval.id, decision: "approve" });
    await vi.waitFor(() => expect(h.store.getRun(waiting.id)?.state).toBe("done"), WAIT);

    const report = (await h.call("runs.report", { runId: waiting.id })) as Record<string, unknown> & {
      lines: string[];
      decisionLines: Array<{ key: string; params?: Record<string, unknown> }>;
      result: { kind: string; answer?: string[] };
    };
    expect(report.lines.length).toBeLessThanOrEqual(3);
    expect(report.decisionLines).toEqual([
      { key: "report.youApproved", params: { title: approval.summary } },
    ]);
    expect(report.result).toEqual({ kind: "chat", answer: ["Logged {hours} hours."] });
    expect(Object.hasOwn(report, "saveOffer")).toBe(false);
    await expect(h.call("runs.report", { runId: "run-999999999999" })).rejects.toMatchObject({
      code: "not_found",
    });
  } finally {
    await h.close();
    cleanTmp();
  }
});

test("TC-RUL-27 runs.report and runs.status report doneByRule without the place value", async () => {
  const { recordRuleUse } = await import("../rules/standing.ts");
  const { pendingDecision } = await import("../test-helpers/builders.ts");
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const row = pendingDecision(store, { id: "rul-27", createdAt: "2026-11-21T00:00:00Z" });
    const run = store.getRun(row.runId);
    if (!run) throw new Error("Missing run");
    const rule = store.makeRule({
      flowId: run.flowId,
      touchId: "log-hours",
      effect: "change",
      place: { kind: "account", value: "timesheet-account" },
      sentence: "Log hours",
    });
    const title = "Log 8 hours";
    recordRuleUse(store, {
      ruleId: rule.id,
      runId: run.id,
      stepId: row.stepId,
      itemKey: "",
      tool: "timesheet.log_entry",
      title,
      at: "2026-11-22T00:00:00.000Z",
    });
    store.updateRun(run.id, { state: "done", endedAt: "2026-11-22T00:01:00.000Z" });

    const report = await service.call("runs.report", { runId: run.id });
    const status = await service.call("runs.status", { runId: run.id });
    expect(report).toMatchObject({
      decisionLines: [{ key: "report.doneByRule", params: { title } }],
    });
    expect(status).toMatchObject({
      decisionLines: [{ key: "report.doneByRule", params: { title } }],
    });
    expect(JSON.stringify(report)).not.toContain("timesheet-account");
    expect(JSON.stringify(status)).not.toContain("timesheet-account");
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-RES-10 runs.export is a version 2 structured operation", async () => {
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest, files } = demoFlow();
    const hash = `sha256:${"a".repeat(64)}`;
    store.putFlow({
      id: manifest.id,
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    store.createRun({
      id: "run-export",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      flowName: manifest.name,
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-19T02:00:00.000Z",
    });
    const result = (await service.call("runs.export", { runId: "run-export" })) as Record<string, unknown>;
    expect(result).toHaveProperty("summary");
    expect(result).toHaveProperty("steps");
    expect(result).not.toHaveProperty("markdown");
  } finally {
    service.stop();
    store.close();
  }
});
