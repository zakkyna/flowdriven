import { expect, test } from "vitest";
import { markHidden, maskParts } from "./export.ts";

test("TC-RES-11 masks only named secret patterns in every text part", () => {
  const parts = [{ text: ["sk-", "a".repeat(24)].join(""), outside: false }];
  expect(maskParts(parts, { secretValues: ["fake-secret"] })).toEqual([{ text: "[hidden]", outside: false }]);
  expect(maskParts([{ text: "sk-short ask" }], { secretValues: [] })).toEqual([{ text: "sk-short ask" }]);
});

test("TC-RES-12 marks hidden characters and preserves outside", () => {
  expect(
    markHidden([
      { text: `pay${String.fromCodePoint(0x200b)}ment` },
      { text: `x${String.fromCodePoint(0x202e)}y`, outside: true },
    ]),
  ).toEqual([{ text: "pay[U+200B]ment" }, { text: "x[U+202E]y", outside: true }]);
});

test("TC-j25-26 hides run ids and token counts in text", () => {
  expect(maskParts([{ text: "run-0123456789ab used 12,345 tokens" }], { secretValues: [] })).toEqual([
    { text: "[hidden] used [hidden]" },
  ]);
});

test("TC-SR6-03 masks the named patterns and leaves unlisted password text", () => {
  const text = `sk-${"a".repeat(24)} ghp_${"b".repeat(24)} Bearer ${"c".repeat(24)} fake-secret my password is correct horse battery`;
  const [part] = maskParts([{ text }], { secretValues: ["fake-secret"] });
  expect(part?.text).toBe("[hidden] [hidden] [hidden] [hidden] my password is correct horse battery");
});

test("TC-RES-12 preserves ordinary line breaks and tabs while marking controls", () => {
  const text = `a\nb\r\nc\td\re${String.fromCodePoint(0x200b)}`;
  expect(markHidden([{ text }])).toEqual([{ text: "a\nb\r\nc\td[U+000D]e[U+200B]" }]);
});
