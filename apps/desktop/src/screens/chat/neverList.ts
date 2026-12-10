import type { Effect, TouchView } from "@flowdriven/contracts";
import type { TranslationKey } from "../../i18n/t";

export function neverList(touches: readonly TouchView[], t: (key: TranslationKey) => string): TouchView[] {
  const effects: readonly [Effect, string][] = [
    ["send", t("chat.neverSend")],
    ["post", t("chat.neverPost")],
    ["pay", t("chat.neverPay")],
    ["delete", t("chat.neverDelete")],
    ["merge", t("chat.neverMerge")],
  ];
  const declared = touches.filter((touch) => touch.list === "never" && !touch.id.startsWith("never-"));
  const used = touches.filter((touch) => touch.list !== "never");
  return [
    ...declared,
    ...effects
      .filter(([effect]) => !used.some((touch) => touch.effect === effect))
      .map(([effect, sentence]) => ({
        id: `never-${effect}`,
        sentence,
        effect,
        fixedPlace: false,
        alwaysAsks: true,
        declared: "not_allowed" as const,
        list: "never" as const,
      })),
  ];
}
