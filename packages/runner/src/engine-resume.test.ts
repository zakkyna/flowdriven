import { parseManifest } from "@flowdriven/sdk";
import { expect, test } from "vitest";
import { setup } from "./test-helpers/engine.ts";

test("TC-j25-15 TC-SR3-04 retry keeps its recorded flow version", async () => {
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.version",
    name: "Original",
    kind: "build",
    steps: [
      { id: "work", do: "worker", instructions: "Original", checks: [{ type: "contains", pattern: "ok" }] },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const c = await setup(parsed.manifest, { steps: { work: [{ exit: "interrupted" }, { text: "ok" }] } });
  try {
    const run = await c.engine.startRun(parsed.manifest.id, { project: "/tmp" });
    c.store.updateRun(run.id, { state: "interrupted" });
    const changed = { ...parsed.manifest, name: "Changed" };
    c.engine.registerFlow(changed, `sha256:${"1".repeat(64)}`);
    const result = await c.engine.resumeRun(run.id);
    expect(result.flowHash).toBe(run.flowHash);
    expect(result.state).toBe("done");
    await expect(c.engine.resumeRun(run.id)).rejects.toMatchObject({
      code: "not_allowed",
      reason: "not_resumable",
    }); // TC-ENG-06
    expect(c.store.listRuns()).toHaveLength(1);
    expect(c.store.listAudit(run.id)).toContainEqual(
      expect.objectContaining({
        kind: "run_resumed",
        detail: expect.objectContaining({ outcome: "resumed" }),
      }),
    );
  } finally {
    c.store.close();
  }
});
