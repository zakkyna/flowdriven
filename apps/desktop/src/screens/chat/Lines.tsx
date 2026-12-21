import {
  type Agent,
  type Line,
  type MessageValue,
  type MessageView,
  ScheduleSpec,
} from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { type TranslationKey, t } from "../../i18n/t";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { drawDecisionLine } from "../activity/decisionLines";
import { agentDisplayName, modelDisplayName } from "./ModelPicker";
import { scheduleWordsInSentence } from "./scheduleWords";
import { valueWords } from "./values";

export function Lines({
  line,
  language,
  outside,
  agents,
  messageValues,
  message,
  now = Date.now,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
}: {
  line: Line;
  language: string;
  outside: boolean;
  agents?: readonly Agent[];
  messageValues?: readonly MessageValue[];
  message?: MessageView;
  now?: () => number;
  zone?: string;
}): ReactElement {
  const { language: appLanguage } = useLanguage();
  const lineLanguage =
    line.key === "chat.agentSignedOut" || line.key === "chat.agentChanged" || line.key === "chat.modelGone"
      ? appLanguage
      : language;
  let values = line.params;
  if (line.key === "chat.skillUnreadable") {
    const reasons = {
      hidden_characters: t("chat.skillReason.hiddenCharacters", {}, lineLanguage),
      invalid_skill_file: t("chat.skillReason.invalidSkillFile", {}, lineLanguage),
      too_long: t("chat.skillReason.tooLong", {}, lineLanguage),
      too_large: t("chat.skillReason.tooLarge", {}, lineLanguage),
    } as const;
    const reason = String(line.params?.reason ?? "");
    const key = reasons[reason as keyof typeof reasons];
    values = { ...line.params, reason: key ?? reason };
  } else if (line.key === "chat.fillInForm") {
    values = { ...line.params, start: t("common.start", {}, appLanguage) };
  } else if (line.key === "chat.flowSaved" && message?.card?.type === "run_offer") {
    values = {
      ...line.params,
      schedule: scheduleWordsInSentence(message.card.schedule, lineLanguage),
    };
  } else if (line.key === "chat.scheduleDone") {
    const params = line.params ?? {};
    const schedule = ScheduleSpec.safeParse({
      type: params.type,
      ...(params.time ? { time: params.time } : {}),
      ...(params.day ? { day: params.day } : {}),
      ...(params.type === "after" ? { afterFlowId: "flow" } : {}),
    });
    if (schedule.success) {
      values = {
        ...params,
        schedule: scheduleWordsInSentence(
          {
            ...schedule.data,
            ...(typeof params.afterFlow === "string"
              ? { afterFlow: { id: "flow", name: params.afterFlow } }
              : {}),
          },
          lineLanguage,
        ),
      };
    }
  } else if (line.key === "chat.mainAgentNotReady" && line.params?.reason === "flows_only") {
    values = {
      ...line.params,
      main: agentDisplayName(String(line.params.main), agents),
      agent: agentDisplayName(String(line.params.agent), agents),
    };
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
  const formattedValues =
    line.key === "chat.starting" || line.key === "chat.flowReady"
      ? messageValues
          ?.map((entry) => valueWords(entry.value, language, zone, now()))
          .filter((value): value is string => value !== undefined)
      : undefined;
  const text = formattedValues?.length
    ? line.key === "chat.flowReady"
      ? t("chat.flowReadyValues", { ...values, values: formattedValues.join(", ") }, lineLanguage)
      : t("chat.startingValues", { ...values, values: formattedValues.join(", ") }, lineLanguage)
    : line.key === "chat.mainAgentNotReady" && line.params?.reason === "flows_only"
      ? t("chat.chatsUseFlows", values, lineLanguage)
      : line.key.startsWith("report.")
        ? drawDecisionLine(line, lineLanguage)
        : t(line.key as TranslationKey, values, lineLanguage);
  return <SafeText text={text} outside={outside || line.outside === true} links="clickable" />;
}
