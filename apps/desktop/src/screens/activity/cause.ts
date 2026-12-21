import type { Cause } from "@flowdriven/contracts";
import { type TranslationKey, t } from "../../i18n/t";

export function describeCause(cause: Cause, language = "en"): { words: string; button?: string } {
  const params = cause.params ?? {};
  const words =
    cause.code === "step_failed"
      ? (params.reason ?? "")
      : cause.code === "stuck_repeating"
        ? t("activity.stuckRepeating", {}, language)
        : t(`activity.cause.${cause.code}` as TranslationKey, params, language);
  let button: string | undefined;
  switch (cause.code) {
    case "agent_signed_out":
      button = t("chat.signInAgent", { name: params.agent ?? "" }, language);
      break;
    case "site_sign_in":
      button = t("activity.signInAndContinue", {}, language);
      break;
    case "permission_off":
      button = t("chat.turnOnPermission", {}, language);
      break;
    case "agent_not_set_up":
      button = t("chat.setUpAgent", { name: params.agent ?? "" }, language);
      break;
    case "spending_limit":
      button = t("settings.raiseLimit", {}, language);
      break;
    case "requirement_missing":
      button = t("activity.cause.fix", {}, language);
      break;
    case "flow_not_confirmed":
      button = t("activity.cause.confirm", {}, language);
      break;
    case "step_failed":
    case "stopped":
      button = t("common.runAgain", {}, language);
      break;
    case "flow_deleted":
    case "agent_cannot_be_limited":
    case "daily_limit":
      break;
    default:
      button = t("activity.tryAgain", {}, language);
  }
  return button ? { words, button } : { words };
}
