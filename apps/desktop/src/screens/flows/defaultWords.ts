import type { InputView } from "@flowdriven/contracts";
import type { TranslationKey } from "../../i18n/t";

export function defaultWords(
  value: NonNullable<InputView["default"]>,
  t: (key: TranslationKey) => string,
): string {
  if (value.kind === "value") return value.value;
  return value.kind === "today" ? t("schedule.today") : t("schedule.nextFreeTime");
}
