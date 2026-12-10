import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import styles from "./Chat.module.css";

export function StopCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "stop" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const [acting, setActing] = useState(false);

  const act = async (cardAction: "stop_runs" | "keep_running") => {
    if (acting) return;
    setActing(true);
    try {
      await action("chats.act", { chatId, messageId, action: cardAction });
    } finally {
      setActing(false);
    }
  };

  return (
    <article className={styles.card}>
      <p className={styles.intro}>
        {t("chat.stopFlow", { flow: card.runs.map((run) => run.flowName).join(", ") })}
      </p>
      {card.runs.length > 1 && (
        <ul>
          {card.runs.map((run) => (
            <li key={run.runId}>{run.flowName}</li>
          ))}
        </ul>
      )}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "stop_runs" ? t("common.stop") : t("chat.keepRunning")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button disabled={acting} onClick={() => void act("stop_runs")}>
            {t("common.stop")}
          </Button>
          <Button disabled={acting} onClick={() => void act("keep_running")}>
            {t("chat.keepRunning")}
          </Button>
        </div>
      )}
    </article>
  );
}
