import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { contentHash } from "@flowdriven/sdk/node";
import { SKILL_FOLDER_LIMITS } from "./skill-folder.ts";
export type WalkResult =
  | { ok: true; files: Map<string, Uint8Array>; modifiedAt: string }
  | { ok: false; code: "missing" | "too_large" | "invalid_skill_file"; reason: string };
export function walkSkillFolder(dir: string): WalkResult {
  const files = new Map<string, Uint8Array>();
  let total = 0;
  let newest = 0;
  try {
    function walk(path: string, relative: string): void {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error("This skill contains a symbolic link.");
      if (stat.isDirectory()) {
        for (const entry of readdirSync(path))
          if (!entry.startsWith(".")) walk(join(path, entry), relative ? `${relative}/${entry}` : entry);
      } else if (stat.isFile()) {
        if (
          files.size >= SKILL_FOLDER_LIMITS.files ||
          stat.size > SKILL_FOLDER_LIMITS.fileBytes ||
          total + stat.size > SKILL_FOLDER_LIMITS.totalBytes
        )
          throw new Error("This skill folder is too large.");
        const bytes = readFileSync(path);
        total += bytes.length;
        if (bytes.length > SKILL_FOLDER_LIMITS.fileBytes || total > SKILL_FOLDER_LIMITS.totalBytes)
          throw new Error("This skill folder is too large.");
        files.set(relative, bytes);
        newest = Math.max(newest, stat.mtimeMs);
      } else throw new Error("This skill contains an unsupported entry.");
    }
    walk(dir, "");
    return { ok: true, files, modifiedAt: new Date(newest).toISOString() };
  } catch (error) {
    return {
      ok: false,
      code:
        error instanceof Error && "code" in error && error.code === "ENOENT" && !existsSync(dir)
          ? "missing"
          : error instanceof Error && error.message === "This skill folder is too large."
            ? "too_large"
            : "invalid_skill_file",
      reason:
        error instanceof Error &&
        [
          "This skill contains a symbolic link.",
          "This skill folder is too large.",
          "This skill contains an unsupported entry.",
        ].includes(error.message)
          ? error.message
          : "This skill folder could not be read.",
    };
  }
}
export function hashSkillFolder(dir: string): string | undefined {
  const result = walkSkillFolder(dir);
  if (!result.ok) return undefined;
  try {
    return contentHash(result.files);
  } catch {
    return undefined;
  }
}
