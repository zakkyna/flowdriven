import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { createRunnerService } from "./service.ts";

test("TC-SR6-02 stored fake secrets stay out of run reports and exports", async () => {
  const secret = ["sk", "test", "A1b2C3d4E5f6G7h8I9j0K1l2"].join("-");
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
      id: "run-secret",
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
        { type: "evidence", required: true, summary: "evidence", verdict: "passed", evidence: secret },
      ],
    });
    for (const name of ["runs.report", "runs.export"] as const) {
      const result = await service.call(name, { runId: "run-secret" });
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(result).not.toHaveProperty("markdown");
      if (name === "runs.export") {
        expect(result).toHaveProperty("summary");
        expect(result).toHaveProperty("steps");
      }
    }
  } finally {
    service.stop();
    store.close();
  }
});
