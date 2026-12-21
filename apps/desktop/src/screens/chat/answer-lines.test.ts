import type { TypedValue } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { fillAnswerLines } from "./answer";

test("TC-RES-01 fills answer lines from typed values in the run's language and zone", () => {
  const lines = ["Logged {duration} for {customer}, {project}.", "{date}, {start}.", "Note: {did}"];
  const values: Record<string, TypedValue> = {
    duration: { type: "duration", value: 120 },
    customer: { type: "text", value: "Example Corp" },
    project: { type: "text", value: "Project Example" },
    date: { type: "date", value: "2026-11-19" },
    start: { type: "time", value: "09:00" },
    did: { type: "text", value: "built the login page" },
  };

  expect(fillAnswerLines(lines, values, { language: "en", zone: "Asia/Bangkok" })).toEqual([
    "Logged 2h for Example Corp, Project Example.",
    "Thu 19 Nov, 09:00.",
    "Note: built the login page",
  ]);

  const idLines = fillAnswerLines(lines, values, { language: "id", zone: "Asia/Bangkok" });
  expect(idLines).toEqual([
    "Logged 2 jam for Example Corp, Project Example.",
    "Kam 19 Nov, 09:00.",
    "Note: built the login page",
  ]);
  expect(idLines[1]?.startsWith("Kam 19 Nov")).toBe(true);

  expect(
    fillAnswerLines(
      lines,
      { ...values, duration: { type: "duration", value: 90 } },
      {
        language: "en",
        zone: "Asia/Bangkok",
      },
    )[0],
  ).toBe("Logged 1h 30m for Example Corp, Project Example.");
});

test("TC-RES-02 drops lines with unfilled placeholders and leaves markup as plain string", () => {
  const lines = ["Logged {duration} for {customer}, {project}.", "{date}, {start}.", "Note: {did}"];
  const values: Record<string, TypedValue> = {
    duration: { type: "duration", value: 120 },
    customer: { type: "text", value: "Example Corp" },
    project: { type: "text", value: "Project Example" },
    date: { type: "date", value: "2026-11-19" },
    did: { type: "text", value: "<b>x</b>" },
  };

  const filled = fillAnswerLines(lines, values, { language: "en", zone: "Asia/Bangkok" });
  expect(filled).toEqual(["Logged 2h for Example Corp, Project Example.", "Note: <b>x</b>"]);
  for (const line of filled) {
    expect(line).not.toContain("{");
    expect(line).not.toContain("}");
  }

  expect(
    fillAnswerLines(
      ["Secret: {token}"],
      { token: { type: "secret_ref", value: "my-key" } },
      {
        language: "en",
        zone: "Asia/Bangkok",
      },
    ),
  ).toEqual([]);
});
