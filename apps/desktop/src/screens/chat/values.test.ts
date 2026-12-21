import type { TypedValue } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { valueWords } from "./values";

const now = Date.parse("2026-11-20T12:00:00Z");
test.each([
  [{ type: "text", value: "Example Corp" }, "Example Corp", "Example Corp"],
  [{ type: "longtext", value: "built login" }, "built login", "built login"],
  [{ type: "date", value: "2026-11-19" }, "Thu 19 Nov", "Kam 19 Nov"],
  [{ type: "date", value: "2026-11-20" }, "today", "hari ini"],
  [{ type: "time", value: "9:05" }, "09:05", "09:05"],
  [{ type: "duration", value: 195 }, "3h 15m", "3 jam 15 menit"],
  [{ type: "choice", value: "Feature work" }, "Feature work", "Feature work"],
  [{ type: "bool", value: true }, "Yes", "Ya"],
  [{ type: "bool", value: false }, "No", "Tidak"],
  [{ type: "number", value: 1240 }, "1,240", "1.240"],
  [{ type: "list<text>", value: ["one", "two"] }, "one, two", "one, two"],
  [{ type: "url", value: "https://example.org" }, "https://example.org", "https://example.org"],
  [{ type: "file", value: "file.txt" }, "file.txt", "file.txt"],
  [{ type: "folder", value: "folder" }, "folder", "folder"],
] satisfies [TypedValue, string, string][])("TC-INP-27 formats $type in both languages", (value, en, id) => {
  expect(valueWords(value, "en", "UTC", now)).toBe(en);
  expect(valueWords(value, "id", "UTC", now)).toBe(id);
});
test("TC-INP-27 omits empty and secret values and truncates each value", () => {
  expect(valueWords({ type: "text", value: "" }, "en", "UTC", now)).toBeUndefined();
  expect(valueWords({ type: "secret_ref", value: "private" }, "en", "UTC", now)).toBeUndefined();
  expect(valueWords({ type: "text", value: "x".repeat(81) }, "en", "UTC", now)).toBe(`${"x".repeat(80)}…`);
});
