import type { FlowManifest } from "@flowdriven/sdk";
import { codexCapability } from "../codex/adapter.ts";
import { CODEX_PROFILE } from "../codex/args.ts";

type Capability = { tier: "enforced" | "folder_limited" | "label_only"; accountTools: boolean };

export function agentCapability(agent: string): Capability {
  if (agent === "codex") return codexCapability(CODEX_PROFILE);
  if (agent === "claude-code") return { tier: "enforced", accountTools: true };
  return { tier: "label_only", accountTools: false };
}

export function canRun(capability: Capability, manifest: FlowManifest): { ok: boolean } {
  if (capability.tier === "enforced") return { ok: true };
  if (capability.tier !== "folder_limited") return { ok: false };
  const requirements = new Set(["harness", "cli_tool", "path", "trigger"]);
  const effects = new Set(["read", "local_write", "run_command"]);
  return {
    ok:
      manifest.requirements.every((item) => requirements.has(item.type)) &&
      (!("touches" in manifest) ||
        (manifest.touches ?? []).every(
          (item) =>
            effects.has(item.effect) &&
            (item.effect !== "read" || item.covers.every((tool) => ["Read", "Glob", "Grep"].includes(tool))),
        )),
  };
}
