import { readdirSync } from "node:fs";
import { join } from "node:path";
import { SKILL_NAME } from "@flowdriven/sdk/node";
import type { Store } from "../storage.ts";
import { readSkillFolder } from "./skill-folder.ts";

type Skill = {
  id: string;
  name: string;
  about: string;
  origin: "agent" | "flowdriven";
  agentId?: string;
  usedBy: { flowId: string; name: string }[];
  lastUsedAt?: string;
  readable: boolean;
  problem?: "hidden_characters" | "invalid_skill_file" | "too_large";
};
type Source = { name: string; dir: string; origin: "agent" | "flowdriven" };
type Manifest = {
  requirements?: { id: string; type: string; ref?: string }[];
  steps?: { id: string; uses?: string[]; steps?: { id: string; uses?: string[] }[] }[];
};
export type SkillScanner = () => Source[];
export function createSkillLibrary(options: {
  store: Store;
  home?: string;
  flowdrivenDir?: string;
  now?: () => Date;
  scan?: SkillScanner;
}) {
  const now = options.now ?? (() => new Date());
  let scannedAt: number | undefined;
  let cache: Skill[] = [];
  const scan: SkillScanner =
    options.scan ??
    (() => {
      const sources: Source[] = [];
      for (const [root, origin] of [
        [options.home ? join(options.home, ".claude", "skills") : undefined, "agent"],
        [options.flowdrivenDir, "flowdriven"],
      ] as const) {
        if (!root) continue;
        try {
          for (const name of readdirSync(root).sort())
            if (name.length <= 64 && SKILL_NAME.test(name))
              sources.push({ name, dir: join(root, name), origin });
        } catch {
          /* A missing or unreadable skills root has no entries. */
        }
      }
      return sources;
    });
  function rescan() {
    cache = scan().flatMap(({ name, dir, origin }): Skill[] => {
      const result = readSkillFolder(dir, name);
      if (!result.ok && result.code === "missing") return [];
      const id = `${origin === "agent" ? "claude-code" : "flowdriven"}:${name}`;
      return [
        {
          id,
          name,
          about: result.ok ? result.skill.description : "",
          origin,
          ...(origin === "agent" ? { agentId: "claude-code" as const } : {}),
          usedBy: [],
          readable: result.ok,
          ...(!result.ok
            ? {
                problem:
                  result.code === "too_long"
                    ? "too_large"
                    : result.code === "missing"
                      ? "invalid_skill_file"
                      : result.code,
              }
            : {}),
        },
      ];
    });
    scannedAt = now().getTime();
  }
  function list(): Skill[] {
    if (scannedAt === undefined || now().getTime() - scannedAt >= 60000) rescan();
    return cache.map((skill) => {
      const usedBy = options.store.listFlowHeads().flatMap((head) => {
        if (head.deletedAt) return [];
        const manifest = options.store.getFlow(head.id, head.headHash)?.manifest as Manifest | undefined;
        return manifest?.requirements?.some((req) => req.type === "skill" && req.ref === skill.id)
          ? [{ flowId: head.id, name: head.name }]
          : [];
      });
      const lastUsedAt = options.store
        .listRuns()
        .filter((run) => {
          const manifest = options.store.getFlow(run.flowId, run.flowHash)?.manifest as Manifest | undefined;
          const ids = new Set(
            manifest?.requirements
              ?.filter((req) => req.type === "skill" && req.ref === skill.id)
              .map((req) => req.id),
          );
          const steps = manifest?.steps?.flatMap((step) => step.steps ?? [step]) ?? [];
          const used = new Set(
            steps.filter((step) => step.uses?.some((id) => ids.has(id))).map((step) => step.id),
          );
          return options.store.listSteps(run.id).some((step) => used.has(step.stepId));
        })
        .map((run) => run.startedAt)
        .sort()
        .at(-1);
      return { ...skill, usedBy, ...(lastUsedAt ? { lastUsedAt } : {}) };
    });
  }
  function resolveWithoutReading(idOrName: string): { id: string; name: string } {
    const rows =
      scannedAt === undefined || now().getTime() - scannedAt >= 60000
        ? scan().map(({ name, origin }) => ({
            id: `${origin === "agent" ? "claude-code" : "flowdriven"}:${name}`,
            name,
          }))
        : cache;
    const exact = rows.find((row) => row.id === idOrName);
    const matches = rows.filter((row) => row.name === idOrName);
    const result = exact ?? (matches.length === 1 ? matches[0] : undefined);
    if (!result)
      throw Object.assign(new Error("Skill not found."), { code: "not_found", reason: "skill_not_found" });
    return { id: result.id, name: result.name };
  }
  function resolveSkill(idOrName: string): Skill {
    const rows = list();
    const exact = rows.find((row) => row.id === idOrName);
    const names = rows.filter((row) => row.name === idOrName);
    const result = exact ?? (names.length === 1 ? names[0] : undefined);
    if (!result)
      throw Object.assign(new Error("Skill not found."), { code: "not_found", reason: "skill_not_found" });
    return result;
  }
  return { list, rescan, resolveSkill, resolveWithoutReading };
}
