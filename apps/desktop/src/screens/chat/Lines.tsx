import type { Agent, Line } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { type TranslationKey, t } from "../../i18n/t";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { drawDecisionLine } from "../activity/decisionLines";
import { agentDisplayName, modelDisplayName } from "./ModelPicker";

export function Lines({
  line,
  language,
  outside,
  agents,
}: {
  line: Line;
  language: string;
  outside: boolean;
  agents?: readonly Agent[];
}): ReactElement {
  const { language: appLanguage } = useLanguage();
  let values = line.params;
  if (line.key === "chat.fillInForm") {
    values = { ...line.params, start: t("common.start", {}, appLanguage) };
  } else if (line.key === "chat.agentChanged" || line.key === "chat.modelGone") {
    const agentId = typeof line.params?.agent === "string" ? line.params.agent : "";
    const modelId = typeof line.params?.model === "string" ? line.params.model : "";
    const oldValue = typeof line.params?.old === "string" ? line.params.old : undefined;
    values = {
      ...line.params,
      agent: agentDisplayName(agentId, agents),
      model: modelDisplayName(agentId, modelId, agents),
      ...(oldValue !== undefined ? { old: modelDisplayName(agentId, oldValue, agents) } : {}),
    };
  }
  const lineLanguage =
    line.key === "chat.agentSignedOut" || line.key === "chat.agentChanged" || line.key === "chat.modelGone"
      ? appLanguage
      : language;
  const text = line.key.startsWith("report.")
    ? drawDecisionLine(line, lineLanguage)
    : t(line.key as TranslationKey, values, lineLanguage);
  return <SafeText text={text} outside={outside || line.outside === true} links="clickable" />;
}
