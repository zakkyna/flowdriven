import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { createRunnerService } from "./service.ts";

test("TC-RES-10 exports structured report parts without identifiers or token counts", async () => {
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo", languages: ["en", "id"] });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest, files } = demoFlow();
    store.putFlow({
      id: manifest.id,
      hash: `sha256:${"a".repeat(64)}`,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    store.createRun({
      id: "run-123456789abc",
      flowId: manifest.id,
      flowHash: `sha256:${"a".repeat(64)}`,
      flowVersion: manifest.version,
      flowName: "Fill timesheet",
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-19T02:00:00.000Z",
      endedAt: "2026-11-19T02:12:00.000Z",
      language: "en",
      decisionLines: [{ key: "report.youSaidNo", params: { title: "Send reply to Sam Example?" } }],
    });
    store.upsertStep({
      runId: "run-123456789abc",
      stepId: "alerts",
      itemKey: "",
      state: "passed",
      attempts: [],
      outputs: {},
      checks: [
        {
          type: "evidence",
          required: true,
          summary: "evidence",
          verdict: "passed",
          evidence: "Read 12 supplier files.",
        },
      ],
    });
    const output = (await service.call("runs.export", { runId: "run-123456789abc" })) as Record<
      string,
      unknown
    >;
    expect(Object.keys(output).sort()).toEqual([
      "decisionLines",
      "endedAt",
      "flowName",
      "language",
      "startedAt",
      "state",
      "steps",
      "summary",
    ]);
    expect(output).toMatchObject({
      language: "en",
      flowName: "Fill timesheet",
      state: "done",
      summary: [{ text: "Read 12 supplier files.", outside: false }],
      decisionLines: [{ key: "report.youSaidNo", params: { title: "Send reply to Sam Example?" } }],
    });
    expect(output).not.toHaveProperty("markdown");
    expect(JSON.stringify(output)).not.toMatch(/run-[0-9a-f]{12}|tokens|12345/);
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-RES-13 exports state and cause codes for unfinished runs", async () => {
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
      id: "run-wait",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      flowName: manifest.name,
      state: "needs_login",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-19T02:00:00.000Z",
      cause: { code: "agent_signed_out" },
    });
    expect(await service.call("runs.export", { runId: "run-wait" })).toMatchObject({
      state: "needs_login",
      cause: { code: "agent_signed_out" },
    });
    expect(await service.call("runs.export", { runId: "run-wait" })).not.toHaveProperty("endedAt");
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-j25-26 and TC-j25-27 export masked secret text and marked outside evidence", async () => {
  const store = await openSqliteStore(":memory:");
  const service = createRunnerService({ store, dataDir: ".", mode: "demo" });
  try {
    const { demoFlow } = await import("../demo/demo-flow.ts");
    const { manifest: sample, files } = demoFlow();
    const manifest = {
      ...sample,
      inputs: [{ id: "credential", type: "secret_ref" as const, label: "Credential", required: false }],
    };
    const hash = `sha256:${"a".repeat(64)}`;
    store.putFlow({
      id: manifest.id,
      hash,
      version: manifest.version,
      manifest,
      files,
      registeredAt: "2026-11-19T00:00:00.000Z",
    });
    const secretRef = "fake-secret-reference";
    store.createRun({
      id: "run-secret",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      flowName: manifest.name,
      state: "done",
      project: ".",
      inputs: { credential: secretRef },
      params: {},
      requirements: [],
      startedAt: "2026-11-19T02:00:00.000Z",
      endedAt: "2026-11-19T02:12:00.000Z",
    });
    store.upsertStep({
      runId: "run-secret",
      stepId: manifest.steps[0]?.id ?? "step",
      itemKey: "",
      state: "passed",
      attempts: [],
      outputs: {},
      checks: [
        {
          type: "evidence",
          required: true,
          summary: "evidence",
          verdict: "passed",
          evidence: `sk-${"A".repeat(24)} ${secretRef} ${"Sign in at " + String.fromCodePoint(0x200b) + "now"}`,
        },
      ],
      outside: true,
    });
    const output = await service.call("runs.export", { runId: "run-secret" });
    expect(JSON.stringify(output)).not.toContain("sk-");
    expect(JSON.stringify(output)).toContain("[U+200B]");
    expect(output).toMatchObject({ summary: [{ outside: true }] });
  } finally {
    service.stop();
    store.close();
  }
});

test("TC-j25-05 runs.status preserves step line breaks and marks hidden characters", async () => {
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
      id: "run-lines",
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
    store.upsertStep({
      runId: "run-lines",
      stepId: "alerts",
      itemKey: "",
      state: "passed",
      attempts: [],
      outputs: {},
      checks: [
        {
          type: "contains",
          required: true,
          summary: "evidence",
          verdict: "passed",
          evidence: `a.pdf\nb.pdf\r\nc.pdf\td${String.fromCodePoint(0x200b)}`,
        },
      ],
    });
    expect(await service.call("runs.status", { runId: "run-lines" })).toMatchObject({
      steps: expect.arrayContaining([
        expect.objectContaining({
          checks: [expect.objectContaining({ evidence: "a.pdf\nb.pdf\r\nc.pdf\td[U+200B]" })],
        }),
      ]),
    });
  } finally {
    service.stop();
    store.close();
  }
});
