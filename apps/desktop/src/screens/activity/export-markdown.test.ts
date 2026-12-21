import type { RunsExportOutput } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { buildExportMarkdown } from "./export-markdown.ts";

const parts: RunsExportOutput = {
  language: "en",
  flowName: "Fill timesheet",
  startedAt: "2026-11-19T02:00:00.000Z",
  endedAt: "2026-11-19T02:12:00.000Z",
  state: "done",
  summary: [{ text: "Read 12 supplier files.", outside: false }],
  steps: [],
  decisionLines: [{ key: "report.youSaidNo", params: { title: "Send reply to Sam Example?" } }],
  answer: {
    lines: ["Logged {duration} for {client}."],
    values: { duration: { type: "duration", value: 120 }, client: { type: "text", value: "Example Corp" } },
  },
};

test("TC-RES-14 builds localized Markdown from structured report parts", () => {
  const english = buildExportMarkdown(parts, { zone: "Asia/Bangkok", language: "en" });
  expect(english).toContain("# Fill timesheet, Thu 19 Nov 09:00");
  expect(english).toContain("Result: Finished");
  expect(english).toContain("Ended: 09:12");
  expect(english).toContain("You said no: Send reply to Sam Example? It was not done.");
  expect(english).toContain("Logged 2h for Example Corp.");
  expect(english).not.toMatch(/run-[0-9a-f]{12}|tokens/);
  expect(buildExportMarkdown(parts, { zone: "Asia/Bangkok", language: "id" })).toContain(
    "# Fill timesheet, Kam 19 Nov 09:00",
  );
});

test("TC-RES-15 words unfinished endings without exposing codes", () => {
  const endings = [
    ["stopped", "Stopped by you", "Stopped before finishing."],
    ["failed", "Failed", "Failed before finishing."],
    ["interrupted", "Stopped unexpectedly", "Stopped unexpectedly before finishing."],
    ["needs_login", "Waiting for sign-in", "Waiting for sign-in before finishing."],
  ] as const;
  for (const [state, result, ending] of endings) {
    const markdown = buildExportMarkdown(
      { ...parts, state, endedAt: undefined },
      { zone: "UTC", language: "en" },
    );
    expect(markdown).toContain(`Result: ${result}`);
    expect(markdown).toContain(ending);
    expect(markdown).not.toContain(state);
  }
});

test("TC-RES-14 multiline report parts stay on safe bullet lines", () => {
  const markdown = buildExportMarkdown(
    { ...parts, summary: [{ text: "first\n# injected\r\n- item", outside: false }] },
    { zone: "UTC", language: "en" },
  );
  expect(markdown).toContain("- first # injected - item");
});
