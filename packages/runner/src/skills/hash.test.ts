import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { hashSkillFolder } from "./hash.ts";

test("TC-SKL-01 skill hash is stable and sensitive to raw files", () => {
  const root = mkdtempSync(join(tmpdir(), "skill-hash-"));
  try {
    const make = (name: string, skill: string, note: string, extra = false) => {
      const dir = join(root, name);
      mkdirSync(join(dir, "notes"), { recursive: true });
      if (name === "copy") writeFileSync(join(dir, "SKILL.md"), skill);
      writeFileSync(join(dir, "notes/a.md"), note);
      if (name !== "copy") writeFileSync(join(dir, "SKILL.md"), skill);
      if (extra) writeFileSync(join(dir, "notes/b.md"), "");
      return hashSkillFolder(dir);
    };
    const first = make("first", "Log work.\n", "A");
    expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(make("copy", "Log work.\n", "A")).toBe(first);
    chmodSync(join(root, "copy", "SKILL.md"), 0o600);
    utimesSync(join(root, "copy", "SKILL.md"), 1, 1);
    expect(hashSkillFolder(join(root, "copy"))).toBe(first);
    expect(
      new Set([
        first,
        make("changed", "Log work.\n", "B"),
        make("extra", "Log work.\n", "A", true),
        make("crlf", "Log work.\r\n", "A"),
      ]).size,
    ).toBe(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
