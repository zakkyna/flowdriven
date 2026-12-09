import { t } from "../../i18n/t";

type AuditLike = { kind: string; detail: Record<string, unknown> };

/** Turns an audit code and its safe details into one sentence for the run page. */
export function auditLine(record: AuditLike, language = "en", zone = "UTC"): string {
  const { kind, detail } = record;
  if (kind === "start_requested") {
    if (detail.outcome === "needs_confirmation")
      return t(
        "activity.auditLines.startRefused",
        { flowName: String(detail.flowName ?? "this flow") },
        language,
      );
    if (detail.outcome === "refused") {
      if (detail.reason === "permission_off") return t("activity.auditLines.permissionOff", {}, language);
      if (detail.reason === "daily_limit") return t("activity.auditLines.dailyLimit", {}, language);
      if (detail.reason === "flow_deleted") return t("activity.auditLines.flowDeleted", {}, language);
      if (detail.reason === "agent_cannot_be_limited")
        return t("activity.auditLines.agentCannotBeLimited", {}, language);
      return t("activity.auditLines.startNotRun", {}, language);
    }
    if (detail.source === "schedule") {
      const time =
        typeof detail.slotAt === "string"
          ? new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-US", {
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
              timeZone: zone,
            })
              .formatToParts(new Date(detail.slotAt))
              .filter((part) => part.type === "hour" || part.type === "minute")
              .map((part) => part.value)
              .join(":")
          : "";
      return t("activity.auditLines.startedSchedule", { time }, language);
    }
    if (detail.source === "chat") return t("activity.auditLines.startedChat", {}, language);
    if (detail.source === "flows") return t("activity.auditLines.startedFlows", {}, language);
    if (detail.source === "again") return t("activity.auditLines.startedAgain", {}, language);
    return t("activity.auditLines.startedOther", {}, language);
  }
  if (kind === "run_stopped") return t("activity.auditLines.runStopped", {}, language);
  if (kind === "run_resumed") return t("activity.auditLines.runResumed", {}, language);
  if (kind === "run_blocked" && detail.state === "blocked") {
    if (detail["cause.code"] === "agent_signed_out" || detail["cause.code"] === "site_sign_in")
      return t("activity.auditLines.signInEnded", {}, language);
  }
  if (kind === "call_held")
    return t("activity.auditLines.callHeld", { title: String(detail.title ?? "this action") }, language);
  if (kind === "decision_made") {
    if (detail.decision === "approve")
      return t("report.approvedOnce", { title: String(detail.title ?? "this action") }, language);
    if (detail.decision === "reject")
      return t("report.youSaidNo", { title: String(detail.title ?? "this action") }, language);
  }
  if (kind === "rule_used")
    return t("report.doneByRule", { title: String(detail.title ?? "this action") }, language);
  if (kind === "tool_denied") return t("activity.auditLines.toolDenied", {}, language);
  if (kind === "limits_not_applied") return t("activity.auditLines.limitsNotApplied", {}, language);
  return t("activity.auditLines.unknownKind", {}, language);
}
