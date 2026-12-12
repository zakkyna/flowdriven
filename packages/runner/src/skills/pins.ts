import type { FlowManifest } from "@flowdriven/sdk";
import type { Confirmation } from "../storage.ts";
import { hashSkillFolder } from "./hash.ts";
import { readSkillFolder, skillSource } from "./skill-folder.ts";

export type SkillHash = (ref: string) => string | undefined;
export function liveSkillHash(
  ref: string,
  options: { home: string; flowdrivenDir?: string },
): string | undefined {
  if (!options.home && ref.startsWith("claude-code:")) return undefined;
  const source = skillSource(ref, options);
  if (!source || source.kind !== "installed" || !readSkillFolder(source.dir, source.name).ok)
    return undefined;
  return hashSkillFolder(source.dir);
}
function usedSkills(manifest: FlowManifest) {
  const used = new Set<string>();
  const walk = (steps: readonly { uses?: string[]; skill?: string; steps?: readonly unknown[] }[]) => {
    for (const step of steps) {
      for (const id of step.uses ?? []) used.add(id);
      if (step.skill) used.add(step.skill);
      if (step.steps) walk(step.steps as { uses?: string[]; skill?: string; steps?: readonly unknown[] }[]);
    }
  };
  walk(manifest.steps);
  return manifest.requirements.filter(
    (r) => r.type === "skill" && !r.ref?.startsWith("flow:") && used.has(r.id),
  );
}
export function pinsFor(manifest: FlowManifest, resolver: SkillHash): Record<string, string> {
  const pins: Record<string, string> = {};
  for (const req of usedSkills(manifest)) {
    const hash = resolver(req.ref ?? "");
    if (hash) pins[req.id] = hash;
  }
  return pins;
}
export function changedPins(confirmation: Confirmation, manifest: FlowManifest, resolver: SkillHash) {
  return usedSkills(manifest).filter((req) => {
    const hash = resolver(req.ref ?? "");
    return !hash || !confirmation.pins.skills[req.id] || confirmation.pins.skills[req.id] !== hash;
  });
}
