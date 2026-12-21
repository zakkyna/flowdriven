import type { Agent, Model, RunSummary } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { AppLink } from "../../nav/AppLink";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import { StatusBadge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { agentModelLabel } from "./agentModel";
import { Lines } from "./Lines";
import { agentDisplayName } from "./ModelPicker";
import styles from "./RunCard.module.css";

const ACTIVE_STATES = new Set(["queued", "checking", "running", "retrying", "waiting_approval"]);

function StepTrack({
  state,
  currentStep,
}: {
  state: RunSummary["state"];
  currentStep: NonNullable<RunSummary["currentStep"]>;
}): ReactElement {
  const { t } = useLanguage();
  const count = Math.min(50, Math.max(1, currentStep.count));
  const zeroBased = Math.max(0, Math.min(count - 1, currentStep.index - 1));
  const value = state === "done" ? count : Math.min(count, Math.max(1, currentStep.index));
  const fraction = count > 1 ? (state === "done" ? 1 : zeroBased / (count - 1)) : state === "done" ? 1 : 0;

  const waiting = state === "waiting_approval";
  const bad = state === "failed" || state === "blocked" || state === "needs_login";
  const stopped = state === "stopped" || state === "interrupted";

  const trackClass = [
    styles.track,
    state === "running" ? styles.trackRunning : "",
    waiting ? styles.trackWaiting : "",
    bad ? styles.trackBad : "",
    stopped ? styles.trackStopped : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={trackClass}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={count}
      aria-valuenow={value}
      aria-label={t("rail.stepProgress", { value, count })}
    >
      <div className={styles.trackLine}>
        <div className={styles.trackLit} style={{ width: `${fraction * 100}%` }}>
          {state === "running" && fraction > 0 && <span className={styles.trackComet} />}
        </div>
      </div>
      {Array.from({ length: count }, (_, i) => i + 1).map((stepNumber) => {
        const stepZeroBased = stepNumber - 1;
        const done = state === "done" || stepZeroBased < zeroBased;
        const active = stepZeroBased === zeroBased && state !== "done";
        const icon = done ? "tick" : active && waiting ? "hand" : active && bad ? "cross" : null;
        const nodeClass = [styles.node, done ? styles.nodeDone : "", active ? styles.nodeActive : ""]
          .filter(Boolean)
          .join(" ");
        return (
          <span key={`step-${stepNumber}`} className={nodeClass}>
            {icon && <Icon name={icon} size={12} />}
          </span>
        );
      })}
    </div>
  );
}

function causeMessage(
  cause: NonNullable<RunSummary["cause"]>,
  agentId: string,
  agents: readonly Agent[] | undefined,
  t: ReturnType<typeof useLanguage>["t"],
): string | null {
  switch (cause.code) {
    case "stuck_repeating":
      return t("activity.stuckRepeating");
    case "permission_off":
      return t("chat.permissionOff");
    case "agent_signed_out":
      return t("chat.agentSignedOut", { agent: agentDisplayName(cause.params?.agent ?? agentId, agents) });
    case "agent_cannot_be_limited":
      return t("chat.agentCannotRunFlow", {
        agent: agentDisplayName(cause.params?.agent ?? agentId, agents),
      });
    default:
      return null;
  }
}

/**
 * Renders one run card inside a `runs` message card.
 */
export function RunCard({
  run,
  agents,
  models,
}: {
  run: RunSummary;
  agents?: readonly Agent[];
  models?: readonly Model[];
}): ReactElement {
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [stopping, setStopping] = useState(false);

  const canStop = ACTIVE_STATES.has(run.state);
  const problemText = run.cause ? causeMessage(run.cause, run.agent, agents, t) : null;

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const result = await action("runs.stop", { runId: run.id });
      if (!result.ok) {
        toast(result.error.message);
      }
    } finally {
      setStopping(false);
    }
  };

  return (
    <article className={run.state === "running" ? `${styles.run} ${styles.running}` : styles.run}>
      {run.startWords ? (
        <div className={styles.startWords}>
          <Lines line={run.startWords} language={language} outside={false} agents={agents} />
        </div>
      ) : run.startedAfter ? (
        <p className={styles.startWords}>{t("run.startedAfter", { flow: run.startedAfter.flowName })}</p>
      ) : null}
      <div className={styles.head}>
        <SafeText text={run.flowName} links="text" className={styles.flowName} />
        <StatusBadge kind="run" code={run.state} />
      </div>
      <p className={styles.agent}>{agentModelLabel(run.agent, run.model, agents, models)}</p>
      {run.currentStep && (
        <>
          <StepTrack state={run.state} currentStep={run.currentStep} />
          <p className={styles.step}>
            {t("chat.stepProgress", {
              current: run.state === "done" ? run.currentStep.count : run.currentStep.index,
              total: run.currentStep.count,
              title: run.currentStep.title,
            })}
          </p>
        </>
      )}
      {run.state === "done" && run.reportFirstLine && (
        <SafeText
          text={t("chat.runFinishedReport", { text: run.reportFirstLine })}
          links="text"
          className={styles.report}
        />
      )}
      {run.state === "queued" && (run.behind || run.waiting?.reason === "flow_overlap") && (
        <p className={styles.muted}>{t("chat.queuedBehind")}</p>
      )}
      {run.state === "queued" && run.behind?.needsYou && (
        <p className={styles.behindRow}>
          <span>{t("chat.earlierNeedsYou")}</span>
          <AppLink to={{ screen: "activity_run", runId: run.behind.runId }}>
            {t("chat.showRequirements")}
          </AppLink>
        </p>
      )}
      {problemText && <p className={styles.cause}>{problemText}</p>}
      <div className={styles.actions}>
        {canStop && (
          <Button size="small" icon="stop" disabled={stopping} onClick={() => void handleStop()}>
            {t("common.stop")}
          </Button>
        )}
        <AppLink to={{ screen: "activity_run", runId: run.id }}>{t("common.details")}</AppLink>
      </div>
    </article>
  );
}

/**
 * Renders the group container for one or more run cards.
 */
export function RunCardGroup({
  runs,
  agents,
  models,
}: {
  runs: readonly RunSummary[];
  agents?: readonly Agent[];
  models?: readonly Model[];
}): ReactElement {
  return (
    <div className={styles.group}>
      {runs.map((run) => (
        <RunCard key={run.id} run={run} agents={agents} models={models} />
      ))}
    </div>
  );
}
