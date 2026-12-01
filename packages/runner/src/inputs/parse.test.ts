import type {
  InputProblem as ContractInputProblem,
  InputType as ContractInputType,
  TypedValue as ContractTypedValue,
} from "@flowdriven/contracts";
import type { InputDecl, InputDeclV12 } from "@flowdriven/sdk";
import { describe, expect, test } from "vitest";
import { withTimeZone } from "../test-helpers/time-zone.ts";
import { parseValue } from "./parse.ts";
import type { InputProblem, InputType, TypedValue } from "./types.ts";

type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _inputTypeMatches: AssertEqual<InputType, ContractInputType> = true;
const _typedValueMatches: AssertEqual<TypedValue, ContractTypedValue> = true;
const _inputProblemMatches: AssertEqual<InputProblem, ContractInputProblem> = true;
void _inputTypeMatches;
void _typedValueMatches;
void _inputProblemMatches;

const dateDecl: InputDeclV12 = {
  id: "date",
  type: "date",
  label: "Date",
  required: true,
  remember: false,
};

const timeDecl: InputDeclV12 = {
  id: "start",
  type: "time",
  label: "Start",
  required: false,
  remember: false,
};

const durationDecl: InputDeclV12 = {
  id: "duration",
  type: "duration",
  label: "Duration",
  required: true,
  remember: false,
};

const defaultNow = new Date("2026-11-20T01:00:00Z"); // Friday 2026-11-20 08:00 in Asia/Bangkok
const defaultZone = "Asia/Bangkok";

describe("TC-j27-06 Dates resolve in the person's time zone", () => {
  const now = new Date("2026-11-19T10:00:00Z"); // Thursday in Asia/Bangkok and UTC

  const checkAll = (zone: string) => {
    const ctx = { now, zone };
    expect(parseValue(dateDecl, "today", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(dateDecl, "hari ini", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(dateDecl, "yesterday", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "kemarin", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "the day before yesterday", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-17" },
    });
    expect(parseValue(dateDecl, "kemarin lusa", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-17" },
    });
    expect(parseValue(dateDecl, "Monday", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-16" },
    });
    expect(parseValue(dateDecl, "senin", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-16" },
    });
    expect(parseValue(dateDecl, "Thursday", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(dateDecl, "last Thursday", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-12" },
    });
    expect(parseValue(dateDecl, "kamis lalu", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-12" },
    });
    expect(parseValue(dateDecl, "18 Nov", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "18 november", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "18/11", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "3 februari", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-02-03" },
    });
    expect(parseValue(dateDecl, "31 Feb", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(dateDecl, "banana", ctx)).toEqual({ ok: false, problem: "unreadable" });
  };

  test("resolves in Asia/Bangkok and UTC regardless of process TZ", async () => {
    checkAll("Asia/Bangkok");
    checkAll("UTC");
    await withTimeZone("Pacific/Kiritimati", () => {
      checkAll("Asia/Bangkok");
      checkAll("UTC");
    });
  });
});

describe('TC-j27-07 "Today" near midnight in Asia/Bangkok', () => {
  const now = new Date("2026-11-19T17:30:00Z"); // Fri 2026-11-20 00:30 in Asia/Bangkok

  test("resolves today in named zone regardless of process TZ", async () => {
    expect(parseValue(dateDecl, "today", { now, zone: "Asia/Bangkok" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-20" },
    });
    expect(parseValue(dateDecl, "today", { now, zone: "UTC" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    await withTimeZone("Pacific/Kiritimati", () => {
      expect(parseValue(dateDecl, "today", { now, zone: "Asia/Bangkok" })).toEqual({
        ok: true,
        value: { type: "date", value: "2026-11-20" },
      });
      expect(parseValue(dateDecl, "today", { now, zone: "UTC" })).toEqual({
        ok: true,
        value: { type: "date", value: "2026-11-19" },
      });
    });
  });
});

describe("TC-j27-08 Durations in hours, minutes and words, in both languages", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const cases: Array<[string, number]> = [
    ["2h", 120],
    ["2 hours", 120],
    ["2 jam", 120],
    ["dua jam", 120],
    ["two hours", 120],
    ["1.5 hours", 90],
    ["1,5 jam", 90],
    ["90 menit", 90],
    ["sejam", 60],
    ["an hour", 60],
    ["half an hour", 30],
    ["setengah jam", 30],
    ["2 jam 30 menit", 150],
    ["2-3 hours", 180],
    ["16 hours", 960],
  ];

  test.each(cases)("parses %s as %i minutes", (raw, expected) => {
    expect(parseValue(durationDecl, raw, ctx)).toEqual({
      ok: true,
      value: { type: "duration", value: expected },
    });
  });
});

describe("TC-j27-09 Durations that are zero, too long or unreadable", () => {
  const ctx = { now: defaultNow, zone: defaultZone };

  test("rejects zero, too_long, unreadable and empty", () => {
    expect(parseValue(durationDecl, "0 hours", ctx)).toEqual({ ok: false, problem: "zero" });
    expect(parseValue(durationDecl, "nol jam", ctx)).toEqual({ ok: false, problem: "zero" });
    expect(parseValue(durationDecl, "16 hours 1 minute", ctx)).toEqual({ ok: false, problem: "too_long" });
    expect(parseValue(durationDecl, "17 hours", ctx)).toEqual({ ok: false, problem: "too_long" });
    expect(parseValue(durationDecl, "25 jam", ctx)).toEqual({ ok: false, problem: "too_long" });
    expect(parseValue(durationDecl, "banana", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(durationDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
  });
});

describe("TC-INP-01 Dates in English and Indonesian", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const cases: Array<[string, string]> = [
    ["today", "2026-11-20"],
    ["hari ini", "2026-11-20"],
    ["yesterday", "2026-11-19"],
    ["kemarin", "2026-11-19"],
    ["Thursday", "2026-11-19"],
    ["kamis", "2026-11-19"],
    ["Friday", "2026-11-20"],
    ["jumat", "2026-11-20"],
    ["Monday", "2026-11-16"],
    ["last Friday", "2026-11-13"],
    ["19 Nov", "2026-11-19"],
    ["19 November", "2026-11-19"],
    ["19 Nov 2026", "2026-11-19"],
    ["2026-11-19", "2026-11-19"],
    [" TODAY ", "2026-11-20"],
    ["Mon", "2026-11-16"],
    ["sen", "2026-11-16"],
    ["kam", "2026-11-19"],
    ["jum", "2026-11-20"],
    ["25 Dec", "2026-12-25"], // day + month without year takes zone's current year with no roll-back
    ["10 des", "2026-12-10"],
    ["17 agu", "2026-08-17"],
    ["Nov 19, 2026", "2026-11-19"],
  ];

  test.each(cases)("parses %j as %s", (raw, expected) => {
    expect(parseValue(dateDecl, raw, ctx)).toEqual({
      ok: true,
      value: { type: "date", value: expected },
    });
  });
});

describe("TC-INP-02 Dates that cannot be read", () => {
  const ctx = { now: defaultNow, zone: defaultZone };

  test("returns unreadable, empty, and unreadable for non-string", () => {
    for (const raw of ["someday", "32 Nov", "2026-02-30", "2026-13-01", "13/45", "next-ish"]) {
      expect(parseValue(dateDecl, raw, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
    expect(parseValue(dateDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(dateDecl, 20261120, ctx)).toEqual({ ok: false, problem: "unreadable" });
  });
});

describe("TC-INP-05 Times", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const valid: Array<[string, string]> = [
    ["17:00", "17:00"],
    ["09:05", "09:05"],
    ["5pm", "17:00"],
    ["5 PM", "17:00"],
    ["5:30 pm", "17:30"],
    ["12am", "00:00"],
    ["12pm", "12:00"],
    ["17.30", "17:30"],
    ["now", "08:00"],
    ["sekarang", "08:00"],
  ];

  test.each(valid)("parses %j as %s", (raw, expected) => {
    expect(parseValue(timeDecl, raw, ctx)).toEqual({
      ok: true,
      value: { type: "time", value: expected },
    });
  });

  test("rejects unreadable times", () => {
    for (const raw of ["24:00", "17:60", "25:00", "9", "evening"]) {
      expect(parseValue(timeDecl, raw, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
  });
});

describe("TC-INP-06 Durations in hours, minutes and words", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const valid: Array<[string, number]> = [
    ["2 hours", 120],
    ["2 jam", 120],
    ["2h", 120],
    ["90 minutes", 90],
    ["45 menit", 45],
    ["1h30", 90],
    ["1 hour 30 minutes", 90],
    ["1.5 hours", 90],
    ["1,5 jam", 90],
    ["1.25 hours", 75],
    ["two hours", 120],
    ["dua jam", 120],
    ["half an hour", 30],
    ["setengah jam", 30],
    ["16 hours", 960],
    ["twelve hours", 720],
    ["dua belas jam", 720],
    ["one hour", 60],
    ["satu jam", 60],
  ];

  test.each(valid)("parses %j as %i minutes", (raw, expected) => {
    expect(parseValue(durationDecl, raw, ctx)).toEqual({
      ok: true,
      value: { type: "duration", value: expected },
    });
  });

  test("rejects vague words and bare numbers", () => {
    for (const raw of ["soon", "a while", "8"]) {
      expect(parseValue(durationDecl, raw, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
  });
});

describe("TC-INP-07 Zero and too long durations", () => {
  const ctx = { now: defaultNow, zone: defaultZone };

  test("rejects zero, too_long and negative durations", () => {
    for (const raw of ["0 hours", "0 minutes", "nol jam"]) {
      expect(parseValue(durationDecl, raw, ctx)).toEqual({ ok: false, problem: "zero" });
    }
    for (const raw of ["16h01", "17 hours", "24 hours"]) {
      expect(parseValue(durationDecl, raw, ctx)).toEqual({ ok: false, problem: "too_long" });
    }
    expect(parseValue(durationDecl, "-5 minutes", ctx)).toEqual({ ok: false, problem: "unreadable" });
  });
});

describe("parseValue dispatcher rules (slot, empty, 1.1 decl, T2 placeholders)", () => {
  test("uses ctx.slot over ctx.now for today and now", () => {
    const ctx = {
      now: defaultNow,
      zone: defaultZone,
      slot: new Date("2026-11-19T10:00:00Z"), // 17:00 on 2026-11-19 in Asia/Bangkok
    };
    expect(parseValue(dateDecl, "today", ctx)).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(timeDecl, "now", ctx)).toEqual({
      ok: true,
      value: { type: "time", value: "17:00" },
    });
  });

  test("accepts format 1.1 InputDecl for text and rejects format 1.1 enum without choices", () => {
    const v11Text: InputDecl = { id: "customer", type: "text", label: "Customer", required: true };
    const v11Enum: InputDecl = { id: "kind", type: "enum", label: "Kind", required: true };
    const ctx = { now: defaultNow, zone: defaultZone };
    expect(parseValue(v11Text, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(v11Text, "Example Corp", ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "Example Corp" },
    });
    expect(parseValue(v11Enum, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(v11Enum, "meeting", ctx)).toEqual({ ok: false, problem: "unreadable" });
  });
});

const activityDecl: InputDeclV12 = {
  id: "activity",
  type: "choice",
  label: "Activity",
  required: true,
  remember: true,
  choices: [
    { key: "meeting", label: "Meeting" },
    { key: "bug_fix", label: "Bug fix" },
    { key: "feature_work", label: "Feature work" },
  ],
};

describe("TC-j27-11 A choice accepts only a declared choice", () => {
  const ctx = { now: defaultNow, zone: defaultZone };

  test("accepts key or label case-insensitively returning key, and rejects unknown choices", () => {
    expect(parseValue(activityDecl, "Meeting", ctx)).toEqual({
      ok: true,
      value: { type: "choice", value: "meeting" },
    });
    expect(parseValue(activityDecl, "meeting", ctx)).toEqual({
      ok: true,
      value: { type: "choice", value: "meeting" },
    });
    expect(parseValue(activityDecl, "Gardening", ctx)).toEqual({
      ok: false,
      problem: "not_a_choice",
    });
  });
});

describe("TC-j27-12 Number, text and file limits give the stated problem codes", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const daysDecl: InputDeclV12 = {
    id: "days",
    type: "number",
    label: "Days",
    required: true,
    remember: false,
    min: 1,
    max: 30,
  };
  const didDecl: InputDeclV12 = {
    id: "did",
    type: "longtext",
    label: "What you did",
    required: true,
    remember: false,
  };
  const reportDecl: InputDeclV12 = {
    id: "report",
    type: "file",
    label: "Report",
    required: true,
    remember: false,
  };

  test("checks number bounds, longtext 4000 limit, and file empty/valid path", () => {
    expect(parseValue(daysDecl, "0", ctx)).toEqual({
      ok: false,
      problem: "out_of_range",
      params: { min: 1, max: 30 },
    });
    expect(parseValue(daysDecl, "31", ctx)).toEqual({
      ok: false,
      problem: "out_of_range",
      params: { min: 1, max: 30 },
    });
    expect(parseValue(daysDecl, "7", ctx)).toEqual({
      ok: true,
      value: { type: "number", value: 7 },
    });

    expect(parseValue(didDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(didDecl, "a".repeat(4000), ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "a".repeat(4000) },
    });
    expect(parseValue(didDecl, "a".repeat(4001), ctx)).toEqual({
      ok: false,
      problem: "too_long_text",
    });

    expect(parseValue(reportDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(reportDecl, "/home/example/report.pdf", ctx)).toEqual({
      ok: true,
      value: { type: "file", value: "/home/example/report.pdf" },
    });
  });
});

describe("TC-SR6-05 A typed secret is not a valid secret_ref input value", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const apiKeyDecl: InputDeclV12 = {
    id: "api_key",
    type: "secret_ref",
    label: "API key",
    required: true,
    remember: false,
  };
  const passwordTextDecl: InputDeclV12 = {
    id: "password",
    type: "text",
    label: "Your password",
    required: true,
    remember: false,
  };

  test("accepts valid keychain reference names and rejects raw secret patterns", () => {
    const skSecret = ["sk", "-", "a".repeat(24)].join("");
    const ghpSecret = ["ghp", "_", "b".repeat(24)].join("");
    const bearerSecret = ["Bearer", " ", "c".repeat(24)].join("");

    expect(parseValue(apiKeyDecl, "example-api-key", ctx)).toEqual({
      ok: true,
      value: { type: "secret_ref", value: "example-api-key" },
    });
    expect(parseValue(apiKeyDecl, "bearer-token", ctx)).toEqual({
      ok: true,
      value: { type: "secret_ref", value: "bearer-token" },
    });

    for (const raw of [skSecret, ghpSecret, bearerSecret, "Example_Key", "has space", "a".repeat(65)]) {
      expect(parseValue(apiKeyDecl, raw, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
    expect(parseValue(apiKeyDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(apiKeyDecl, `example-${String.fromCodePoint(0x200b)}key`, ctx)).toEqual({
      ok: false,
      problem: "hidden_characters",
    });

    expect(parseValue(passwordTextDecl, "example-api-key", ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "example-api-key" },
    });
  });
});

describe("TC-INP-08 Numbers with limits", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const numberDecl: InputDeclV12 = {
    id: "count",
    type: "number",
    label: "Count",
    required: true,
    remember: false,
    min: 1,
    max: 10,
  };

  test("parses valid numbers, enforces min/max, and rejects unreadable/empty", () => {
    expect(parseValue(numberDecl, "5", ctx)).toEqual({ ok: true, value: { type: "number", value: 5 } });
    expect(parseValue(numberDecl, " 7 ", ctx)).toEqual({ ok: true, value: { type: "number", value: 7 } });
    expect(parseValue(numberDecl, "5.5", ctx)).toEqual({ ok: true, value: { type: "number", value: 5.5 } });
    expect(parseValue(numberDecl, "0", ctx)).toEqual({
      ok: false,
      problem: "out_of_range",
      params: { min: 1, max: 10 },
    });
    expect(parseValue(numberDecl, "11", ctx)).toEqual({
      ok: false,
      problem: "out_of_range",
      params: { min: 1, max: 10 },
    });
    for (const raw of ["abc", "NaN", "Infinity", "-Infinity"]) {
      expect(parseValue(numberDecl, raw, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
    expect(parseValue(numberDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
  });
});

describe("TC-INP-09 Choices accept only declared choices", () => {
  const ctx = { now: defaultNow, zone: defaultZone };

  test("matches keys and labels case-insensitively and rejects non-choices", () => {
    expect(parseValue(activityDecl, "Bug fix", ctx)).toEqual({
      ok: true,
      value: { type: "choice", value: "bug_fix" },
    });
    expect(parseValue(activityDecl, "bug_fix", ctx)).toEqual({
      ok: true,
      value: { type: "choice", value: "bug_fix" },
    });
    expect(parseValue(activityDecl, "FEATURE WORK", ctx)).toEqual({
      ok: true,
      value: { type: "choice", value: "feature_work" },
    });
    expect(parseValue(activityDecl, "Meet", ctx)).toEqual({ ok: false, problem: "not_a_choice" });
    expect(parseValue(activityDecl, "Coding", ctx)).toEqual({ ok: false, problem: "not_a_choice" });
    expect(parseValue(activityDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
  });
});

describe("TC-INP-10 Text, long text and the 4,000 character limit", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const textDecl: InputDeclV12 = {
    id: "customer",
    type: "text",
    label: "Customer",
    required: true,
    remember: false,
  };
  const optionalTextDecl: InputDeclV12 = {
    id: "note",
    type: "text",
    label: "Note",
    required: false,
    remember: false,
  };
  const longTextDecl: InputDeclV12 = {
    id: "did",
    type: "longtext",
    label: "What you did",
    required: true,
    remember: false,
  };

  test("validates trimming, empty, 4000-char limit, newlines, and tabs", () => {
    for (const decl of [longTextDecl, textDecl, optionalTextDecl]) {
      expect(parseValue(decl, "", ctx)).toEqual({ ok: false, problem: "empty" });
      expect(parseValue(decl, "   ", ctx)).toEqual({ ok: false, problem: "empty" });
    }
    expect(parseValue(longTextDecl, "  built the login page  ", ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "built the login page" },
    });
    expect(parseValue(longTextDecl, "a".repeat(4000), ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "a".repeat(4000) },
    });
    expect(parseValue(textDecl, "a".repeat(4000), ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "a".repeat(4000) },
    });
    expect(parseValue(longTextDecl, "a".repeat(4001), ctx)).toEqual({
      ok: false,
      problem: "too_long_text",
    });
    expect(parseValue(textDecl, "a".repeat(4001), ctx)).toEqual({
      ok: false,
      problem: "too_long_text",
    });
    expect(parseValue(longTextDecl, "line one\nline two", ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "line one\nline two" },
    });
    expect(parseValue(textDecl, "line one\nline two", ctx)).toEqual({
      ok: false,
      problem: "unreadable",
    });
    expect(parseValue(textDecl, "col1\tcol2", ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "col1\tcol2" },
    });
    expect(parseValue(longTextDecl, "col1\tcol2", ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "col1\tcol2" },
    });
  });
});

describe("TC-INP-11 Hidden and format characters are refused", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const textDecl: InputDeclV12 = { id: "t", type: "text", label: "Text", required: true, remember: false };
  const longTextDecl: InputDeclV12 = {
    id: "lt",
    type: "longtext",
    label: "Long text",
    required: true,
    remember: false,
  };
  const fileDecl: InputDeclV12 = { id: "f", type: "file", label: "File", required: true, remember: false };

  test("rejects hidden and format characters across types while allowing newlines/tabs in longtext", () => {
    const hiddenStrings = [
      `report${String.fromCodePoint(0x200b)}`,
      `a${String.fromCodePoint(0x202e)}b`,
      `${String.fromCodePoint(0xfeff)}x`,
      `x${String.fromCodePoint(0x0007)}`,
    ];
    for (const raw of hiddenStrings) {
      for (const decl of [textDecl, longTextDecl, activityDecl, fileDecl]) {
        expect(parseValue(decl, raw, ctx)).toEqual({ ok: false, problem: "hidden_characters" });
      }
    }
    expect(parseValue(textDecl, "Example Corp", ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "Example Corp" },
    });
    expect(parseValue(longTextDecl, "line one\nline two", ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "line one\nline two" },
    });
    expect(parseValue(longTextDecl, "a\tb", ctx)).toEqual({
      ok: true,
      value: { type: "longtext", value: "a\tb" },
    });
    expect(parseValue(textDecl, "a\tb", ctx)).toEqual({
      ok: true,
      value: { type: "text", value: "a\tb" },
    });
  });
});

describe("TC-INP-12 Files, folders, urls and booleans", () => {
  const ctx = { now: defaultNow, zone: defaultZone };
  const fileDecl: InputDeclV12 = { id: "file", type: "file", label: "File", required: true, remember: false };
  const folderDecl: InputDeclV12 = {
    id: "folder",
    type: "folder",
    label: "Folder",
    required: true,
    remember: false,
  };
  const urlDecl: InputDeclV12 = { id: "url", type: "url", label: "URL", required: true, remember: false };
  const boolDecl: InputDeclV12 = {
    id: "ok",
    type: "bool",
    label: "Confirm",
    required: true,
    remember: false,
  };
  const listDecl: InputDeclV12 = {
    id: "items",
    type: "list<text>",
    label: "Items",
    required: true,
    remember: false,
  };

  test("parses file, folder, url, bool, and list<text> values", () => {
    expect(parseValue(fileDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(fileDecl, "docs/a.pdf", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(fileDecl, "../a.pdf", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(fileDecl, "/home/example/../a.pdf", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(fileDecl, `/home/example/a${String.fromCodePoint(0x200b)}.pdf`, ctx)).toEqual({
      ok: false,
      problem: "hidden_characters",
    });
    expect(parseValue(fileDecl, "/home/example/docs/a.pdf", ctx)).toEqual({
      ok: true,
      value: { type: "file", value: "/home/example/docs/a.pdf" },
    });

    expect(parseValue(folderDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(folderDecl, "docs", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(folderDecl, "../docs", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(folderDecl, `/home/example/docs${String.fromCodePoint(0x200b)}`, ctx)).toEqual({
      ok: false,
      problem: "hidden_characters",
    });
    expect(parseValue(folderDecl, "/home/example/docs", ctx)).toEqual({
      ok: true,
      value: { type: "folder", value: "/home/example/docs" },
    });

    expect(parseValue(urlDecl, "https://example.com/a", ctx)).toEqual({
      ok: true,
      value: { type: "url", value: "https://example.com/a" },
    });
    for (const badUrl of [
      "javascript:alert(1)",
      "file:///x",
      "https://user:pw@example.com",
      "http://example.com/a",
    ]) {
      expect(parseValue(urlDecl, badUrl, ctx)).toEqual({ ok: false, problem: "unreadable" });
    }
    expect(parseValue(urlDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });

    for (const yes of ["yes", "ya", "true"]) {
      expect(parseValue(boolDecl, yes, ctx)).toEqual({ ok: true, value: { type: "bool", value: true } });
    }
    for (const no of ["no", "tidak", "false"]) {
      expect(parseValue(boolDecl, no, ctx)).toEqual({ ok: true, value: { type: "bool", value: false } });
    }
    expect(parseValue(boolDecl, "maybe", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(boolDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });

    expect(parseValue(listDecl, "a, b ,c", ctx)).toEqual({
      ok: true,
      value: { type: "list<text>", value: ["a", "b", "c"] },
    });
    expect(parseValue(listDecl, "a,,b", ctx)).toEqual({
      ok: true,
      value: { type: "list<text>", value: ["a", "b"] },
    });
    expect(parseValue(listDecl, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(listDecl, ",,,", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(listDecl, "a\nb", ctx)).toEqual({ ok: false, problem: "unreadable" });
    expect(parseValue(listDecl, `a, ${"x".repeat(4001)}`, ctx)).toEqual({
      ok: false,
      problem: "too_long_text",
    });
  });
});
