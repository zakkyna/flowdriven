import type { CardView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { AppLink } from "../../nav/AppLink";
import { useLanguage } from "../../shell/language";
import styles from "./Chat.module.css";

export function StatusCard({ card }: { card: Extract<CardView, { type: "status" }> }): ReactElement {
  const { t } = useLanguage();
  return (
    <div className={styles.card}>
      <p>{card.needsYou.length ? t("activity.needsYou") : t("activity.noWaiting")}</p>
      {card.needsYou.map((item) => (
        <div
          className={styles.statusRow}
          key={`${item.kind}-${item.title}-${item.runId ?? ""}-${item.chatId ?? ""}`}
        >
          <span>{item.title}</span>
          <AppLink
            to={
              item.runId
                ? { screen: "activity_run", runId: item.runId }
                : item.chatId
                  ? { screen: "chat", chatId: item.chatId }
                  : { screen: "activity" }
            }
          >
            {t("common.open")}
          </AppLink>
        </div>
      ))}
      <p>{card.running.length ? t("common.runningNow") : t("activity.noRunning")}</p>
      {card.running.map((run) => (
        <div className={styles.statusRow} key={run.runId}>
          <span>{run.flowName}</span>
          <AppLink to={{ screen: "activity_run", runId: run.runId }}>{t("common.open")}</AppLink>
        </div>
      ))}
      {card.problems.length > 0 && <p>{t("activity.problems")}</p>}
      {card.problems.map((run) => (
        <div className={styles.statusRow} key={run.runId}>
          <span>{run.flowName}</span>
          <AppLink to={{ screen: "activity_run", runId: run.runId }}>{t("common.open")}</AppLink>
        </div>
      ))}
      {card.latest && (
        <p>
          {card.latest.flowName}: {t(`status.${card.latest.state}`)}
        </p>
      )}
    </div>
  );
}
