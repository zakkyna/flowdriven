import type { RunsExportOutput } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { buildReportMarkdown } from "./exportReport.ts";

const report: RunsExportOutput = {
  language: "en",
  flowName: "Weekly supplier report",
  startedAt: "2026-11-19T09:00:00.000Z",
  endedAt: "2026-11-19T09:16:00.000Z",
  state: "done",
  summary: [
    { text: "Read 12 supplier files.", outside: false },
    { text: "Wrote the report to the reports folder.", outside: false },
  ],
  steps: [],
  decisionLines: [],
};

test("TC-j25-24 builds the finished report in the selected time zone", () => {
  expect(buildReportMarkdown(report, "en", "UTC")).toContain(
    "# Weekly supplier report, Thu 19 Nov 09:00\nResult: Finished\nEnded: 09:16\n## Summary",
  );
  expect(buildReportMarkdown(report, "en", "Asia/Bangkok")).toContain(
    "# Weekly supplier report, Thu 19 Nov 16:00",
  );
  expect(buildReportMarkdown(report, "en", "UTC")).not.toContain("run-");
});

test("TC-j25-25 lists passed steps and words the unfinished ending", () => {
  const endings = [
    ["failed", "Failed", "Failed before finishing."],
    ["blocked", "Stuck", "Stuck before finishing."],
    ["needs_login", "Waiting for sign-in", "Waiting for sign-in before finishing."],
    ["interrupted", "Stopped unexpectedly", "Stopped unexpectedly before finishing."],
    ["stopped", "Stopped by you", "Stopped before finishing."],
  ] as const;
  for (const [state, result, ending] of endings) {
    const markdown = buildReportMarkdown(
      {
        ...report,
        endedAt: undefined,
        state,
        summary: [],
        steps: [
          { title: "Collect job alerts", state: "passed", outside: false },
          { title: "Read the job pages", state: "passed", outside: false },
          { title: "Write report", state: state === "failed" ? "failed" : "pending", outside: false },
        ],
      },
      "en",
      "UTC",
    );
    expect(markdown).toContain(`Result: ${result}`);
    expect(markdown).toContain("- Collect job alerts");
    expect(markdown).toContain("- Read the job pages");
    expect(markdown).toContain(ending);
    expect(markdown).not.toContain(state);
  }
});

test("TC-j25-27 marks hidden text and tags outside parts", () => {
  const markdown = buildReportMarkdown(
    { ...report, summary: [{ text: "Sign in at [U+200B]now", outside: true }] },
    "en",
    "UTC",
  );
  expect(markdown).toContain("[U+200B hidden character]");
  expect(markdown).toContain("Includes text from an email or web page");
  expect(markdown).not.toContain(String.fromCodePoint(0x200b));
});
