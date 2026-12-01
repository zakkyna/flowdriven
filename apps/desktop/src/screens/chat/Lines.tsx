import type { Line } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { type TranslationKey, t } from "../../i18n/t";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";

export function Lines({
  line,
  language,
  outside,
}: {
  line: Line;
  language: string;
  outside: boolean;
}): ReactElement {
  const { language: appLanguage } = useLanguage();
  const values =
    line.key === "chat.fillInForm"
      ? { ...line.params, start: t("common.start", {}, appLanguage) }
      : line.params;
  return (
    <SafeText
      text={t(
        line.key as TranslationKey,
        values,
        line.key === "chat.agentSignedOut" ? appLanguage : language,
      )}
      outside={outside}
      links="clickable"
    />
  );
}
