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

  test("accepts format 1.1 InputDecl and returns empty/unreadable for unimplemented T2 types", () => {
    const v11Text: InputDecl = { id: "customer", type: "text", label: "Customer", required: true };
    const ctx = { now: defaultNow, zone: defaultZone };
    expect(parseValue(v11Text, "", ctx)).toEqual({ ok: false, problem: "empty" });
    expect(parseValue(v11Text, "Example Corp", ctx)).toEqual({ ok: false, problem: "unreadable" });
  });
});
