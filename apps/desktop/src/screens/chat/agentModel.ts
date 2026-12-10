import type { Agent, Model } from "@flowdriven/contracts";
import { agentDisplayName, V1_MODEL_NAMES } from "./ModelPicker";

function resolveModelName(
  agentId: string,
  modelId: string,
  agents?: readonly Agent[],
  models?: readonly Model[] | Readonly<Record<string, readonly Model[]>>,
): string {
  const fromModels = Array.isArray(models)
    ? models.find((model) => model.id === modelId)?.name
    : (models as Readonly<Record<string, readonly Model[]>> | undefined)?.[agentId]?.find(
        (model) => model.id === modelId,
      )?.name;
  if (fromModels) return fromModels;
  const fromAgent = agents
    ?.find((agent) => agent.id === agentId)
    ?.models?.find((model) => model.id === modelId)?.name;
  if (fromAgent) return fromAgent;
  return V1_MODEL_NAMES[modelId] ?? modelId;
}

/**
 * Formats an agent and model identifier pair into "<agent name> · <model name>".
 */
export function agentModelLabel(
  agentId: string,
  modelId?: string,
  agents?: readonly Agent[],
  models?: readonly Model[] | Readonly<Record<string, readonly Model[]>>,
): string {
  const agentName = agentDisplayName(agentId, agents);
  if (!modelId) return agentName;
  const modelName = resolveModelName(agentId, modelId, agents, models);
  return `${agentName} · ${modelName}`;
}
