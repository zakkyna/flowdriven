import type { FlowSummary } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { AppLink } from "../../nav/AppLink";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import { Page } from "../../ui/Page";
import { Badge, StatusBadge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { scheduleWords } from "../chat/scheduleWords";
import { PermissionDialog } from "../settings/PermissionDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./FlowsList.module.css";
import { MakeFlowDialog } from "./MakeFlowDialog";

export function FlowsList({ zone }: { zone?: string }): ReactElement {
  const { t, language } = useLanguage();
  const flows = useRunnerQuery("flows.list", {});
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const toast = useToast();
  const [makeOpen, setMakeOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  async function start(flow: FlowSummary) {
    setBusy(flow.id);
    const result = await action("flows.start", { flowId: flow.id, source: "flows" });
    setBusy(null);
    if (!result.ok) {
      toast(result.error.message);
      return;
    }
    if (result.data.outcome === "started") toast(t("flows.startedNotice", { name: flow.name }));
    else if (result.data.outcome === "asked" || result.data.outcome === "needs_confirmation")
      navigate({ screen: "chat", chatId: result.data.chatId });
    else if (result.data.outcome === "refused" && result.data.reason === "permission_off") {
      toast(t("chat.permissionOff"), {
        action: { label: t("chat.turnOnPermission"), onAction: () => setPermissionOpen(true) },
      });
    }
  }
  return (
    <Page
      screen="flows"
      ready={!flows.loading && !flows.error}
      title={t("rail.flows")}
      description={t("flows.introduction")}
      size="wide"
      actions={
        <Button icon="plus" onClick={() => setMakeOpen(true)}>
          {t("common.makeNewFlow")}
        </Button>
      }
    >
      {flows.error && <p role="alert">{flows.error.message}</p>}
      {flows.data?.length === 0 && <p>{t("flows.empty")}</p>}
      <div className={styles.grid}>
        {flows.data?.map((flow) => {
          const confirm = flow.state !== "confirmed";
          const waiting = flow.live === "needs_you";
          const running = flow.live === "running";
          return (
            <article className={styles.card} key={flow.id}>
              <span className={styles.tile}>
                <Icon name="flows" size={20} />
              </span>
              <h2>
                <AppLink to={{ screen: "flow", flowId: flow.id }}>
                  <SafeText text={flow.name} links="text" />
                </AppLink>
              </h2>
              <div className={styles.summary}>
                <SafeText text={flow.summary} links="text" />
              </div>
              <div className={styles.track} aria-hidden="true">
                <span className={styles.trackLine} />
                {flow.steps.map((step) => (
                  <span className={styles.trackNode} key={step.id} />
                ))}
              </div>
              <p className={styles.meta}>
                <Icon name="clock" />
                {scheduleWords(flow.schedule, language)}
              </p>
              <p className={styles.meta}>
                <Icon name={flow.result === "chat" ? "send" : "post"} />
                {t(flow.result === "chat" ? "activity.answerInChat" : "common.report")}
              </p>
              {flow.asksFor.length > 0 && (
                <div className={styles.muted}>
                  <SafeText text={`${t("flows.asksYou")} ${flow.asksFor.join(", ")}`} links="text" />
                </div>
              )}
              <div className={styles.footer}>
                {waiting ? (
                  <Badge tone="wait" icon="hand">
                    {t("activity.needsYou")}
                  </Badge>
                ) : running ? (
                  <Badge tone="info" icon="ring">
                    {t("common.runningNow")}
                  </Badge>
                ) : confirm ? (
                  <Badge tone="wait" icon="alert">
                    {t(flow.state === "new" ? "status.new" : "status.changed")}
                  </Badge>
                ) : flow.lastRun ? (
                  <>
                    <StatusBadge kind="run" code={flow.lastRun.state} />
                    <time dateTime={flow.lastRun.at}>
                      {new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
                        day: "numeric",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: zone,
                      }).format(new Date(flow.lastRun.at))}
                    </time>
                  </>
                ) : (
                  <Badge tone="neutral" icon="dash">
                    {t("flows.neverRun")}
                  </Badge>
                )}
                <Button
                  variant="primary"
                  disabled={running || busy !== null}
                  onClick={() =>
                    waiting
                      ? navigate({ screen: "activity" })
                      : confirm
                        ? setConfirmId(flow.id)
                        : void start(flow)
                  }
                >
                  {waiting
                    ? t("flows.showWaiting")
                    : running
                      ? t("flows.running")
                      : confirm
                        ? t("flows.confirmFirst")
                        : t("common.run")}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      <MakeFlowDialog open={makeOpen} onClose={() => setMakeOpen(false)} />
      <ConfirmDialog open={confirmId !== null} flowId={confirmId ?? ""} onClose={() => setConfirmId(null)} />
      <PermissionDialog open={permissionOpen} onClose={() => setPermissionOpen(false)} />
    </Page>
  );
}
