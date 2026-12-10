import { expect, test } from "vitest";
import { withTimeZone } from "../../../../../packages/runner/src/test-helpers/time-zone";
import { drawDecisionSummary } from "./summary";

test("TC-j20-27 draws decision summary in app language from calendar date and values", async () => {
  const line = {
    key: "decision.timesheetSummary",
    params: {
      date: "2026-11-20",
      start: "13:00",
      duration: 120,
      project: "Project Example",
      customer: "Example Corp",
      activity: "Feature work",
      what_you_did: "Release build for Project Example.",
    },
  };

  expect(drawDecisionSummary(line, "en")).toBe(
    'Fri 20 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work. "Release build for Project Example."',
  );
  expect(drawDecisionSummary(line, "id")).toBe(
    'Jum 20 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work. "Release build for Project Example."',
  );

  const withoutQuote = {
    key: "decision.timesheetSummary",
    params: {
      date: "2026-11-20",
      start: "13:00",
      duration: 120,
      project: "Project Example",
      customer: "Example Corp",
      activity: "Feature work",
    },
  };
  expect(drawDecisionSummary(withoutQuote, "en")).toBe(
    "Fri 20 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work.",
  );
  expect(drawDecisionSummary(withoutQuote, "id")).toBe(
    "Jum 20 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work.",
  );

  const ninetyMin = {
    key: "decision.timesheetSummary",
    params: {
      date: "2026-11-20",
      start: "13:00",
      duration: 90,
      project: "Project Example",
      customer: "Example Corp",
      activity: "Feature work",
    },
  };
  expect(drawDecisionSummary(ninetyMin, "en")).toBe(
    "Fri 20 Nov, 13:00-14:30 (1h 30m): Project Example (Example Corp), Feature work.",
  );
  expect(drawDecisionSummary(ninetyMin, "id")).toBe(
    "Jum 20 Nov, 13:00-14:30 (1 jam 30 menit): Project Example (Example Corp), Feature work.",
  );

  await withTimeZone("Pacific/Kiritimati", () => {
    expect(drawDecisionSummary(line, "en")).toBe(
      'Fri 20 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work. "Release build for Project Example."',
    );
  });
  await withTimeZone("America/Chicago", () => {
    expect(drawDecisionSummary(line, "id")).toBe(
      'Jum 20 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work. "Release build for Project Example."',
    );
  });
});
