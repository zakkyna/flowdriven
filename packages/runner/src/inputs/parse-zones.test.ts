import type { InputDeclV12 } from "@flowdriven/sdk";
import { describe, expect, test } from "vitest";
import { withTimeZone } from "../test-helpers/time-zone.ts";
import { parseValue } from "./parse.ts";

const dateDecl: InputDeclV12 = {
  id: "date",
  type: "date",
  label: "Date",
  required: true,
  remember: false,
};

describe("TC-INP-03 Today is resolved in the person's zone, near midnight", () => {
  const nearMidnight = new Date("2026-11-19T17:30:00Z"); // 00:30 on 2026-11-20 in Asia/Bangkok
  const beforeMidnight = new Date("2026-11-19T16:59:00Z"); // 23:59 on 2026-11-19 in Asia/Bangkok

  const check = () => {
    expect(parseValue(dateDecl, "today", { now: nearMidnight, zone: "Asia/Bangkok" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-20" },
    });
    expect(parseValue(dateDecl, "yesterday", { now: nearMidnight, zone: "Asia/Bangkok" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(dateDecl, "today", { now: nearMidnight, zone: "UTC" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
    expect(parseValue(dateDecl, "yesterday", { now: nearMidnight, zone: "UTC" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-18" },
    });
    expect(parseValue(dateDecl, "today", { now: beforeMidnight, zone: "Asia/Bangkok" })).toEqual({
      ok: true,
      value: { type: "date", value: "2026-11-19" },
    });
  };

  test("resolves in Asia/Bangkok and UTC regardless of process TZ", async () => {
    check();
    await withTimeZone("America/Chicago", check);
  });
});

describe("TC-INP-04 Dates across a daylight-saving change", () => {
  const zone = "Europe/Amsterdam";
  const instants: Array<[string, string, string]> = [
    ["2026-03-28T23:30:00Z", "2026-03-29", "2026-03-28"],
    ["2026-03-29T00:30:00Z", "2026-03-29", "2026-03-28"],
    ["2026-10-25T00:30:00Z", "2026-10-25", "2026-10-24"],
    ["2026-10-25T23:30:00Z", "2026-10-26", "2026-10-25"],
  ];

  const check = () => {
    for (const [iso, expectedToday, expectedYesterday] of instants) {
      const now = new Date(iso);
      expect(parseValue(dateDecl, "today", { now, zone })).toEqual({
        ok: true,
        value: { type: "date", value: expectedToday },
      });
      expect(parseValue(dateDecl, "yesterday", { now, zone })).toEqual({
        ok: true,
        value: { type: "date", value: expectedYesterday },
      });
    }
  };

  test("resolves today and yesterday across DST transitions regardless of process TZ", async () => {
    check();
    await withTimeZone("Pacific/Kiritimati", check);
  });
});
