import { type ReactElement, useState } from "react";
import { AppLink } from "../../nav/AppLink";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Page } from "../../ui/Page";
import { Badge, StatusBadge } from "../../ui/StatusBadge";
import styles from "./ActivityScreen.module.css";
import { describeCause } from "./cause";
import { DecisionCard } from "./DecisionCard";

export function ActivityScreen({ now, zone }: { now?: () => number; zone?: string }): ReactElement {
  const { t, language } = useLanguage();
  const [filter, setFilter] = useState<"all" | "finished" | "problems">("all");
  const activity = useRunnerQuery("activity.summary", { filter });
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const data = activity.data;
  const questions = data?.needsYou.filter((item) => item.kind === "question") ?? [];
  const decisions = (data?.needsYou.filter((item) => item.kind === "decision") ?? []).sort((a, b) =>
    b.decision.createdAt.localeCompare(a.decision.createdAt),
  );
  return (
    <Page screen="activity" ready={!activity.loading && !activity.error} title={t("rail.activity")}>
      {activity.error && <p role="alert">{activity.error.message}</p>}
      {data && (
        <>
          <section className={styles.section}>
            <h2>{t("activity.needsYou")}</h2>
            {data.needsYou.length === 0 && <p>{t("activity.noWaiting")}</p>}
            {questions.map((item) => (
              <article className={styles.card} key={item.questionId}>
                <Badge tone="wait" icon="hand">
                  {t("activity.needsYou")}
                </Badge>
                <h3>
                  <SafeText text={t("activity.waitingForAnswer", { name: item.flowName })} links="text" />
                </h3>
                <Button variant="primary" onClick={() => navigate({ screen: "chat", chatId: item.chatId })}>
                  {t("activity.answerInChat")}
                </Button>
              </article>
            ))}
            {decisions.map(({ decision }) => (
              <div key={decision.id}>
                {data.running.some((run) => run.id === decision.runId && run.versionChanged) && (
                  <p>{t("activity.versionChanged")}</p>
                )}
                <DecisionCard
                  card={{ type: "decision", state: "open", decision }}
                  now={now}
                  zone={zone}
                  similar={
                    decision.similarGroup
                      ? decisions
                          .map((item) => item.decision)
                          .filter(
                            (item) =>
                              item.runId === decision.runId && item.similarGroup === decision.similarGroup,
                          )
                      : []
                  }
                />
              </div>
            ))}
          </section>
          <section className={styles.section}>
            <h2>{t("common.runningNow")}</h2>
            {data.running.filter((run) => run.state !== "waiting_approval").length === 0 && (
              <p>{t("activity.noRunning")}</p>
            )}
            {data.running
              .filter((run) => run.state !== "waiting_approval")
              .map((run) => (
                <article className={styles.card} key={run.id}>
                  <h3>
                    <SafeText text={run.flowName} links="text" />
                  </h3>
                  <StatusBadge kind="run" code={run.state} />
                  {run.currentStep && <SafeText text={run.currentStep.title} links="text" />}
                  <div className={styles.actions}>
                    <Button onClick={() => void action("runs.stop", { runId: run.id })}>
                      {t("common.stop")}
                    </Button>
                    <AppLink to={{ screen: "activity_run", runId: run.id }}>{t("common.details")}</AppLink>
                  </div>
                </article>
              ))}
          </section>
          <section className={styles.section}>
            <h2>{t("activity.earlier")}</h2>
            <div className={styles.actions}>
              {(["all", "finished", "problems"] as const).map((value) => (
                <Button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
                  {t(`activity.${value}`)}
                </Button>
              ))}
            </div>
            {data.earlier.length === 0 && <p>{t("activity.noActivityToShow")}</p>}
            {data.earlier.map(({ run }) => (
              <div className={styles.row} key={run.id}>
                <AppLink to={{ screen: "activity_run", runId: run.id }}>
                  <SafeText text={run.flowName} links="text" />
                </AppLink>
                <StatusBadge kind="run" code={run.state} />
                <time dateTime={run.startedAt}>
                  {new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
                    dateStyle: "medium",
                    timeZone: zone,
                  }).format(new Date(run.startedAt))}
                </time>
                {run.cause && (
                  <>
                    <p>{describeCause(run.cause, language).words}</p>
                    {describeCause(run.cause, language).button && (
                      <Button
                        onClick={() => {
                          const code = run.cause?.code;
                          if (
                            code &&
                            [
                              "stuck_repeating",
                              "internal_error",
                              "cost_not_reported",
                              "usage_limit",
                              "checks_failing",
                              "limits_not_applied",
                              "crash",
                              "site_sign_in",
                            ].includes(code)
                          )
                            void action("runs.resume", { runId: run.id });
                          else if (code === "spending_limit")
                            navigate({ screen: "settings", section: "spending" });
                          else if (code === "flow_not_confirmed" || code === "requirement_missing")
                            navigate({ screen: "flow", flowId: run.flowId });
                          else if (code === "step_failed" || code === "stopped")
                            void action("flows.start", {
                              flowId: run.flowId,
                              source: "again",
                              fromRunId: run.id,
                            });
                          else navigate({ screen: "settings" });
                        }}
                      >
                        {describeCause(run.cause, language).button}
                      </Button>
                    )}
                  </>
                )}
              </div>
            ))}
          </section>
        </>
      )}
    </Page>
  );
}
