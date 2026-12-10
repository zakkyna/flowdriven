import { FlowManifest } from "@flowdriven/sdk";
import { changedPins, type SkillHash } from "./skills/pins.ts";
import type { Store } from "./storage.ts";

export function flowState(
  store: Store,
  flowId: string,
  skillHash?: SkillHash,
): "new" | "confirmed" | "changed" {
  const confirmation = store.getConfirmation(flowId);
  if (!confirmation) return "new";
  const headHash = store.getFlowHead(flowId)?.headHash ?? store.getFlow(flowId)?.hash;
  if (confirmation.hash !== headHash) return "changed";
  const row = store.getFlow(flowId, headHash);
  if (skillHash && row && changedPins(confirmation, FlowManifest.parse(row.manifest), skillHash).length)
    return "changed";
  return "confirmed";
}
