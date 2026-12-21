import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkDocs } from "./docs-check";

function check(text: string) {
  const root = mkdtempSync(join(tmpdir(), "flowdriven-docs-review-"));
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "README.md"), text);
    return checkDocs(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("TC-DOC-10 finds private data in inline code and allows placeholders", () => {
  const userPath = "/" + "Users/someone/x";
  const drivePath = "/" + "Volumes/disk/x";
  const privateLink = "claude" + ".ai/artifact/1";
  const address = "person" + "@example.org";
  expect(
    check(
      [
        "`" + userPath + "`",
        "`" + drivePath + "`",
        "`~/notes`",
        "`" + privateLink + "`",
        "`" + address + "`",
        "`/Users/<name>/x` `@flowdriven/desktop`",
      ].join("\n"),
    ),
  ).toEqual([
    { file: "README.md", line: 1, problem: "local path" },
    { file: "README.md", line: 2, problem: "local path" },
    { file: "README.md", line: 3, problem: "local path" },
    { file: "README.md", line: 4, problem: "private link" },
    { file: "README.md", line: 5, problem: "email address" },
  ]);
});

test("TC-DOC-03 checks same-page fragments", () => {
  expect(check("[Quickstart](#quickstart)\n")).toEqual([
    { file: "README.md", line: 1, problem: "README.md#quickstart: heading not found" },
  ]);
});

test("TC-DOC-02 accepts pnpm why", () => {
  expect(check("Run `pnpm why`.")).toEqual([]);
});
