import type { FlowManifest } from "@flowdriven/sdk";
import { isInside } from "../claude/paths.ts";
import { isProjectRef } from "../claude/policy.ts";
import { codexCapability } from "../codex/adapter.ts";
import { CODEX_PROFILE } from "../codex/args.ts";
import { stepTakesOutsideText } from "../exec/outside.ts";
import { isExtraRef } from "../folders/extra.ts";
import type { RuleRow, RunRow } from "../storage.ts";

type Capability = { tier: "enforced" | "folder_limited" | "label_only"; accountTools: boolean };

export function agentCapability(agent: string): Capability {
  if (agent === "codex") return codexCapability(CODEX_PROFILE);
  if (agent === "claude-code") return { tier: "enforced", accountTools: true };
  return { tier: "label_only", accountTools: false };
}

export function activeTouches(rules: RuleRow[], flowId: string): string[] {
  return rules
    .filter((rule) => rule.flowId === flowId && rule.state === "active")
    .map((rule) => rule.touchId);
}

export function draftTouches(manifest: FlowManifest): string[] {
  return "touches" in manifest
    ? (manifest.touches ?? []).filter((touch) => touch.rule === "runs_alone").map((touch) => touch.id)
    : [];
}

export function codexPermissionTouches(manifest: FlowManifest, onItsOwn: string[]) {
  const touches = "touches" in manifest ? (manifest.touches ?? []) : [];
  return touches.filter(
    (touch) =>
      touch.rule !== "not_allowed" &&
      !onItsOwn.includes(touch.id) &&
      ((touch.effect === "local_write" && touch.place?.kind === "folder") ||
        (touch.effect === "run_command" && touch.place?.kind === "command")),
  );
}

export function outsideAtStart(
  manifest: FlowManifest,
  outsideInputs: string[],
  trigger?: RunRow["trigger"],
): boolean {
  const run: RunRow = {
    id: "",
    flowId: "",
    flowHash: "",
    flowVersion: "",
    state: "queued",
    project: "",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: "",
    outsideInputs,
    ...(trigger ? { trigger } : {}),
  };
  return manifest.steps
    .flatMap((step) => ("for_each" in step ? step.steps : [step]))
    .some((step) => stepTakesOutsideText(step, manifest, run, "", []));
}

export function canRun(
  capability: Capability,
  manifest: FlowManifest,
  onItsOwn: string[] = [],
  outside = false,
): { ok: boolean } {
  if (capability.tier === "enforced") return { ok: true };
  if (capability.tier !== "folder_limited") return { ok: false };
  const requirements = new Set(["harness", "cli_tool", "path", "trigger"]);
  const effects = new Set(["read", "local_write", "run_command"]);
  const touches = "touches" in manifest ? (manifest.touches ?? []) : [];
  const folders = manifest.requirements.filter((item) => item.type === "path");
  const ruledFolders = touches.flatMap((touch) => {
    if (
      touch.effect !== "local_write" ||
      touch.rule === "not_allowed" ||
      touch.place?.kind !== "folder" ||
      !onItsOwn.includes(touch.id)
    )
      return [];
    return folders.filter((folder) => folder.id === touch.place?.value);
  });
  return {
    ok:
      !outside &&
      manifest.requirements.every((item) => requirements.has(item.type)) &&
      touches.every(
        (item) =>
          effects.has(item.effect) &&
          (!["local_write", "run_command"].includes(item.effect) || onItsOwn.includes(item.id)) &&
          (item.effect !== "read" || item.covers.every((tool) => ["Read", "Glob", "Grep"].includes(tool))),
      ) &&
      folders.every(
        (folder) =>
          folder.access !== "read_write" ||
          ruledFolders.some((place) => {
            if (place.id === folder.id) return true;
            if (place.per_item) return folder.per_item === true && place.ref === folder.ref;
            // The adapter checks containment again using resolved, step-specific paths.
            const sameRoot =
              (isProjectRef(place.ref) && isProjectRef(folder.ref)) ||
              (isExtraRef(place.ref) &&
                isExtraRef(folder.ref) &&
                place.ref?.startsWith("~/") === folder.ref?.startsWith("~/"));
            return sameRoot && isInside(place.ref ?? ".", folder.ref ?? ".");
          }),
      ),
  };
}
