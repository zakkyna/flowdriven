import type { FlowManifest } from "@flowdriven/sdk";
import { codexCapability } from "../codex/adapter.ts";
import { CODEX_PROFILE } from "../codex/args.ts";
import { stepTakesOutsideText } from "../exec/outside.ts";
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
  return {
    ok:
      !outside &&
      manifest.requirements.every((item) => requirements.has(item.type)) &&
      (!("touches" in manifest) ||
        (manifest.touches ?? []).every(
          (item) =>
            effects.has(item.effect) &&
            (!["local_write", "run_command"].includes(item.effect) || onItsOwn.includes(item.id)) &&
            (item.effect !== "read" || item.covers.every((tool) => ["Read", "Glob", "Grep"].includes(tool))),
        )),
  };
}
