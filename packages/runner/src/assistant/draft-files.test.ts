import { parseManifest, validateManifest } from "@flowdriven/sdk";
import { expect, test } from "vitest";
import { TEST_CATALOG } from "../test-helpers/test-catalog.ts";
import { buildDraftFiles } from "./draft-files.ts";

test("TC-j22-05 draft files keep the declared input, touch and place", () => {
  const files = buildDraftFiles(
    {
      name: "Invoices",
      summary: "Collect",
      steps: ["Collect invoices"],
      inputs: [
        { id: "month", label: "Month", type: "text", required: true, ask: "Which month?", example: "May" },
      ],
      result: { kind: "chat" },
      schedule: { type: "manual" },
      touches: [
        {
          id: "save",
          sentence: "Save invoices",
          tool: "cloud-storage.upload",
          place: "cloud-storage:Invoices",
        },
      ],
    },
    {
      flowId: "local.invoices",
      catalog: TEST_CATALOG,
      lists: { onItsOwn: ["save"], asksFirst: [], never: ["never-send"] },
    },
  );
  const parsed = parseManifest(JSON.parse(files["flow.yaml"] ?? ""));
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.manifest).toMatchObject({
    format: "flowdriven-flow/1.2",
    inputs: [{ id: "month", ask: "Which month?", example: "May" }],
    touches: [
      {
        id: "save",
        effect: "change",
        rule: "runs_alone",
        place: { kind: "account", value: "cloud-storage-invoices", label: "Invoices" },
        covers: ["cloud-storage.upload"],
      },
    ],
  });
});

test("TC-j22-05 drafted light steps have required checks and validate", () => {
  const files = buildDraftFiles(
    {
      name: "Invoices",
      summary: "Collect",
      steps: ["Find invoices", "Show invoices"],
      inputs: [],
      result: { kind: "chat" },
      schedule: { type: "manual" },
      touches: [],
    },
    { flowId: "local.invoices", catalog: TEST_CATALOG, lists: { onItsOwn: [], asksFirst: [], never: [] } },
  );
  const parsed = parseManifest(JSON.parse(files["flow.yaml"] ?? ""));
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.manifest.steps).toMatchObject([
    { checks: [{ type: "judge", required: true, summary: "Find invoices" }] },
    { checks: [{ type: "user", required: true, summary: "You look at the result" }] },
  ]);
  expect(
    validateManifest(parsed.manifest, { files: new Set(Object.keys(files)) }).filter(
      (issue) => issue.severity === "error",
    ),
  ).toEqual([]);
});
