import type { Agent } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import type { TranslationKey } from "../../i18n/t";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge, StatusBadge, ToneIcon } from "../../ui/StatusBadge";
import styles from "./Welcome.module.css";

export function AgentCard({
  agent,
  t,
  onSetUp,
  onSignIn,
  onInstall,
}: {
  agent: Agent;
  t: (key: TranslationKey, values?: Record<string, string | number>) => string;
  onSetUp: () => void;
  onSignIn: () => void;
  onInstall: () => void;
}): ReactElement {
  const problem = agent.problem;
  const message =
    problem?.code === "install_failed"
      ? t("welcome.installFailed")
      : problem?.code === "sign_in_timeout"
        ? t("welcome.signInTimedOut")
        : problem?.code === "too_old" || problem?.code === "unreadable"
          ? t("welcome.updateAgent", { name: agent.name })
          : undefined;
  const detail = problem?.code === "install_failed" && problem.detail ? problem.detail : undefined;
  const busy = !!agent.setUp;
  return (
    <article className={styles.agentCard} aria-label={agent.name}>
      <h3>{agent.name}</h3>
      <p>{agent.maker}</p>
      <p>{t(agent.id === "codex" ? "agents.accountCodex" : "agents.accountClaude")}</p>
      <Badge tone={agent.risk === "gray" ? "wait" : "ok"}>
        {t(agent.risk === "gray" ? "agents.riskGray" : "agents.riskOfficial")}
      </Badge>
      <StatusBadge kind="agent" code={agent.state} />
      {message && <p>{message}</p>}
      {detail && <SafeText text={detail} outside />}
      <div className={styles.actions}>
        {agent.canSetUp && !busy && (
          <Button variant="primary" onClick={agent.state === "needs_login" ? onSignIn : onSetUp}>
            {problem?.code === "install_failed" || problem?.code === "sign_in_timeout"
              ? t("welcome.tryAgain")
              : agent.state === "needs_login"
                ? t("welcome.signInName", { name: agent.name })
                : t("common.setUpName", { name: agent.name })}
          </Button>
        )}
        {busy && (
          <p className={styles.progress}>
            <ToneIcon icon="ring" tone="info" />
            {agent.setUp?.phase === "installing" ? t("welcome.installing") : t("welcome.signingIn")}
          </p>
        )}
        {agent.id === "claude-code" && (
          <Button variant="quiet" role="link" onClick={onInstall}>
            {t("welcome.installItYourself")}
          </Button>
        )}
      </div>
    </article>
  );
}
