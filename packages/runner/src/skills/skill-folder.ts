import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contentHash, parseSkillFile, SKILL_NAME, skillCopyText } from "@flowdriven/sdk/node";

import { walkSkillFolder } from "./hash.ts";

export const SKILL_FOLDER_LIMITS = { files: 1000, fileBytes: 2097152, totalBytes: 67108864 };
export type LoadedSkill = {
  name: string;
  description: string;
  body: string;
  copyText: string;
  files: Map<string, Uint8Array>;
  hash: string;
  modifiedAt: string;
};
type Result =
  | { ok: true; skill: LoadedSkill }
  | {
      ok: false;
      code: "hidden_characters" | "invalid_skill_file" | "too_large" | "too_long" | "missing";
      reason: string;
    };
const validName = (name: string) => name.length <= 64 && SKILL_NAME.test(name);
export function skillSource(
  ref: string | undefined,
  o: { home: string; flowdrivenDir?: string },
):
  | { kind: "installed"; name: string; dir: string }
  | { kind: "bundled"; name: string; prefix: string }
  | undefined {
  const match = /^(claude-code|flowdriven|flow):(.+)$/.exec(ref ?? "");
  const name = match?.[2];
  if (!name || !validName(name)) return undefined;
  if (match?.[1] === "flowdriven")
    return o.flowdrivenDir ? { kind: "installed", name, dir: join(o.flowdrivenDir, name) } : undefined;
  return match?.[1] === "claude-code"
    ? { kind: "installed", name, dir: join(o.home, ".claude", "skills", name) }
    : { kind: "bundled", name, prefix: `skills/${name}/` };
}
function finish(files: Map<string, Uint8Array>, name: string, modifiedAt: string): Result {
  if (!validName(name))
    return { ok: false, code: "invalid_skill_file", reason: "This skill's name is invalid." };
  const source = files.get("SKILL.md");
  if (!source) return { ok: false, code: "invalid_skill_file", reason: "This skill has no SKILL.md file." };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(source);
  } catch {
    return { ok: false, code: "invalid_skill_file", reason: "This skill's SKILL.md is not valid UTF-8." };
  }
  const parsed = parseSkillFile(text);
  if (!parsed.ok) return parsed;
  if (parsed.skill.name !== name)
    return { ok: false, code: "invalid_skill_file", reason: "This skill's name does not match its folder." };
  try {
    return {
      ok: true,
      skill: {
        ...parsed.skill,
        copyText: skillCopyText(parsed.skill),
        files,
        hash: contentHash(files),
        modifiedAt,
      },
    };
  } catch {
    return { ok: false, code: "invalid_skill_file", reason: "This skill has an invalid file path." };
  }
}
export function readSkillFolder(dir: string, name: string): Result {
  const result = walkSkillFolder(dir);
  return result.ok ? finish(result.files, name, result.modifiedAt) : result;
}
export function readSkillForDraft(dir: string, name: string) {
  const result = readSkillFolder(dir, name);
  if (!result.ok) return result;
  const { name: skillName, description, body } = result.skill;
  return { ok: true as const, skill: { name: skillName, description, body } };
}
export function bundledSkill(source: Record<string, string>, name: string): Result {
  if (!validName(name))
    return { ok: false, code: "invalid_skill_file", reason: "This skill's name is invalid." };
  const prefix = `skills/${name}/`;
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const [path, text] of Object.entries(source)) {
    if (!path.startsWith(prefix)) continue;
    const relative = path.slice(prefix.length);
    if (relative.split("/").some((part) => part.startsWith("."))) continue;
    const bytes = new TextEncoder().encode(text);
    total += bytes.length;
    if (
      files.size >= SKILL_FOLDER_LIMITS.files ||
      bytes.length > SKILL_FOLDER_LIMITS.fileBytes ||
      total > SKILL_FOLDER_LIMITS.totalBytes
    )
      return { ok: false, code: "too_large", reason: "This skill folder is too large." };
    files.set(relative, bytes);
  }
  return finish(files, name, new Date(0).toISOString());
}
export function writeSkillCopy(dest: string, skill: LoadedSkill): void {
  try {
    mkdirSync(dest, { mode: 0o700 });
  } catch {
    throw new Error("This skill copy folder could not be created.");
  }
  for (const [path, bytes] of skill.files) {
    const target = join(dest, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, path === "SKILL.md" ? skill.copyText : bytes, { mode: 0o600, flag: "wx" });
  }
}
