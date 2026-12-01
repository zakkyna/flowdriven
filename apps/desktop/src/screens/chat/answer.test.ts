import type { TypedValue } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { fillAnswer, renderAnswer } from "./answer";

test("TC-j20-29 renders answer template lines, drops unfilled/empty lines, and never re-expands values", () => {
  const lines = ["Logged {date_label}: {project}.", "Note: {note}", "Entry {entry_id}.", "{missing}"];
  expect(
    renderAnswer(lines, {
      date_label: "Thu 19 Nov",
      project: "Project Example (Example Corp)",
      entry_id: "4812",
    }),
  ).toEqual(["Logged Thu 19 Nov: Project Example (Example Corp).", "Entry 4812."]);

  expect(
    renderAnswer(["Value: {a}"], {
      a: "{note}",
      note: "should-not-expand",
    }),
  ).toEqual(["Value: {note}"]);

  expect(renderAnswer(["Note: {note}"], { note: "" })).toEqual([]);
  expect(renderAnswer(["Value: {raw}"], { raw: "<b>x</b>" })).toEqual(["Value: <b>x</b>"]);
});

test("TC-j27-22 fills typed answer lines with dates and durations in the run's language", () => {
  const lines = [
    "Logged {date}, {start}-{end} ({duration}): {project} ({customer}), {activity}.",
    '"{description}" Entry {entry}.',
  ];
  const baseValues: Record<string, TypedValue> = {
    date: { type: "date", value: "2026-11-19" },
    start: { type: "time", value: "13:00" },
    end: { type: "time", value: "15:00" },
    duration: { type: "duration", value: 120 },
    project: { type: "text", value: "Project Example" },
    customer: { type: "text", value: "Example Corp" },
    activity: { type: "text", value: "Feature work" },
    description: { type: "text", value: "Bikin halaman login pada Project Example." },
  };

  expect(fillAnswer(lines, baseValues, "en")).toEqual([
    "Logged Thu 19 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work.",
  ]);
  expect(fillAnswer(lines, baseValues, "id")).toEqual([
    "Logged Kam 19 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work.",
  ]);

  const withEntry: Record<string, TypedValue> = {
    ...baseValues,
    entry: { type: "text", value: "4812" },
  };
  expect(fillAnswer(lines, withEntry, "en")).toEqual([
    "Logged Thu 19 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work.",
    '"Bikin halaman login pada Project Example." Entry 4812.',
  ]);
  expect(fillAnswer(lines, withEntry, "id")).toEqual([
    "Logged Kam 19 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work.",
    '"Bikin halaman login pada Project Example." Entry 4812.',
  ]);

  const numberValues: Record<string, TypedValue> = {
    count: { type: "number", value: 1240 },
  };
  expect(fillAnswer(["Count: {count}"], numberValues, "en")).toEqual(["Count: 1,240"]);
  expect(fillAnswer(["Count: {count}"], numberValues, "id")).toEqual(["Count: 1.240"]);
});
