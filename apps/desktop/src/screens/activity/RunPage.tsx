import { type ReactElement, useState } from "react";
import { AppLink } from "../../nav/AppLink";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Page } from "../../ui/Page";
import { StatusBadge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { agentModelLabel } from "../chat/agentModel";
import { ConfirmDialog } from "../flows/ConfirmDialog";
import { PermissionDialog } from "../settings/PermissionDialog";
import { CopyReportDialog } from "./CopyReportDialog";
import { describeCause } from "./cause";
import { DecisionCard } from "./DecisionCard";
import { buildReportMarkdown } from "./exportReport";
import { RunDetailParts } from "./RunDetailParts";
import styles from "./RunPage.module.css";

export function RunPage({
  runId,
  now = Date.now,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
}: {
  runId: string;
  now?: () => number;
  zone?: string;
}): ReactElement {
  const { t, language } = useLanguage();
  const [, navigate] = useRoute();
  const action = useRunnerAction();
  const toast = useToast();
  const status = useRunnerQuery("runs.status", { runId });
  const audits = useRunnerQuery("audit.list", { runId });
  const decisions = useRunnerQuery("approvals.list", { runId });
  const agents = useRunnerQuery("agents.list", {});
  const run = status.data;
  const models = useRunnerQuery("agents.models", { agentId: run?.agent ?? "claude-code" }, { skip: !run });
  const [stuck, setStuck] = useState(false);
  const [report, setReport] = useState<string>();
  const [permission, setPermission] = useState(false);
  const [confirm, setConfirm] = useState(false);
  async function causeAction() {
    if (!run?.cause) return;
    const code = run.cause.code;
    if (run.state === "blocked" && (code === "site_sign_in" || code === "agent_signed_out")) {
      await resume();
    } else if (code === "agent_signed_out" || code === "agent_not_set_up") {
      await action(code === "agent_signed_out" ? "agents.signIn" : "agents.setUp", { agentId: run.agent });
    } else if (code === "permission_off") setPermission(true);
    else if (code === "spending_limit") navigate({ screen: "settings", section: "spending" });
    else if (code === "requirement_missing") navigate({ screen: "flow", flowId: run.flowId });
    else if (code === "flow_not_confirmed") setConfirm(true);
    else if (code === "stopped" || code === "step_failed") {
      await runAgain();
    } else await resume();
  }
  async function runAgain() {
    if (!run) return;
    const result = await action("flows.start", { flowId: run.flowId, source: "again", fromRunId: runId });
    if (!result.ok) toast(result.error.message);
    else if (result.data.outcome === "started") toast(t("flows.startedNotice", { name: run.flowName }));
    else if (result.data.outcome === "asked" || result.data.outcome === "needs_confirmation")
      navigate({ screen: "chat", chatId: result.data.chatId });
    else if (result.data.outcome === "refused" && result.data.reason === "permission_off")
      toast(t("chat.permissionOff"), {
        action: { label: t("chat.turnOnPermission"), onAction: () => setPermission(true) },
      });
  }
  async function resume() {
    const result = await action("runs.resume", { runId });
    if (!result.ok) {
      toast(result.error.message);
      return;
    }
    setStuck(result.data.outcome === "still_stuck");
    if (result.data.outcome === "resumed") toast(t("notify.runResumed"));
    status.reload();
    audits.reload();
  }
  async function copyReport() {
    const result = await action("runs.export", { runId });
    if (result.ok) setReport(buildReportMarkdown(result.data, language, zone));
    else toast(result.error.message);
  }
  const cause = run?.cause ? describeCause(run.cause, language) : undefined;
  const causeButton =
    cause?.button &&
    (!(run?.cause?.code === "stopped" || run?.cause?.code === "step_failed") || run.canRunAgain);
  const riskStep =
    run?.state === "interrupted" && run.cause?.code === "crash" && run.cause.params?.step
      ? run.steps.find(
          (step) => step.stepId === run.cause?.params?.step || step.title === run.cause?.params?.step,
        )
      : undefined;
  return (
    <Page
      screen="activity_run"
      ready={!status.loading}
      title={run?.flowName ?? t("rail.activity")}
      identity={runId}
    >
      <AppLink to={{ screen: "activity" }}>
        {run ? t("activity.backActivity") : t("activity.goToActivity")}
      </AppLink>
      {status.error && (
        <p>{status.error.code === "not_found" ? t("activity.notFound") : status.error.message}</p>
      )}
      {run && (
        <>
          <p className={styles.muted}>{agentModelLabel(run.agent, run.model, agents.data, models.data)}</p>
          <div className={styles.header}>
            <StatusBadge kind="run" code={run.state} />
            <time dateTime={run.startedAt}>
              {new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: zone,
              }).format(new Date(run.startedAt))}
            </time>
          </div>
          {run.behind && (
            <>
              <p>{t("chat.queuedBehind")}</p>
              {run.behind.needsYou && (
                <>
                  <p>{t("chat.earlierNeedsYou")}</p>
                  <AppLink to={{ screen: "activity_run", runId: run.behind.runId }}>
                    {t("chat.showRequirements")}
                  </AppLink>
                </>
              )}
            </>
          )}
          {cause && (
            <SafeText
              text={stuck ? t("activity.stillStuck", { reason: cause.words }) : cause.words}
              links="text"
            />
          )}
          {riskStep && <SafeText text={t("activity.mayHaveSent", { title: riskStep.title })} links="text" />}
          <div className={styles.actions}>
            {causeButton && (
              <Button onClick={() => void causeAction()}>
                {run.state === "blocked" &&
                (run.cause?.code === "site_sign_in" || run.cause?.code === "agent_signed_out")
                  ? t("activity.tryAgain")
                  : cause.button}
              </Button>
            )}
            {!causeButton && run.state === "interrupted" && run.canTryAgain && (
              <Button onClick={() => void resume()}>{t("activity.tryAgain")}</Button>
            )}
            {["queued", "checking", "running", "retrying", "waiting_approval"].includes(run.state) && (
              <Button onClick={() => void action("runs.stop", { runId })}>{t("common.stop")}</Button>
            )}
          </div>
          {decisions.data?.map((decision) => (
            <DecisionCard
              key={decision.id}
              card={{ type: "decision", state: decision.state === "pending" ? "open" : "answered", decision }}
              now={now}
              zone={zone}
              similar={(decisions.data ?? []).filter(
                (item) => item.similarGroup && item.similarGroup === decision.similarGroup,
              )}
            />
          ))}
          <RunDetailParts run={run} audit={audits.data ?? []} now={now} zone={zone} />
          {run.costLine.kind === "plan" && <p>{t("activity.planCost")}</p>}
          {run.costLine.kind === "amount" && (
            <p>
              {new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
                run.costLine.usd,
              )}
            </p>
          )}
          <div className={styles.actions}>
            {run.canRunAgain && !causeButton && ["done", "stopped", "failed"].includes(run.state) && (
              <Button onClick={() => void runAgain()}>{t("common.runAgain")}</Button>
            )}
            <Button onClick={() => void copyReport()}>{t("activity.copyReport")}</Button>
          </div>
          {report !== undefined && <CopyReportDialog text={report} onClose={() => setReport(undefined)} />}
          <PermissionDialog open={permission} onClose={() => setPermission(false)} />
          <ConfirmDialog open={confirm} flowId={run.flowId} onClose={() => setConfirm(false)} />
        </>
      )}
    </Page>
  );
}
