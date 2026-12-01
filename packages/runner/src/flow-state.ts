import type { Store } from "./storage.ts";

export function flowState(store: Store, flowId: string): "new" | "confirmed" | "changed" {
  const confirmation = store.getConfirmation(flowId);
  if (!confirmation) return "new";
  const headHash = store.getFlowHead(flowId)?.headHash ?? store.getFlow(flowId)?.hash;
  return confirmation.hash === headHash ? "confirmed" : "changed";
}
