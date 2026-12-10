import type { CardView, ChipView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { formatDateTime, formatTime } from "../../ui/format";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { MessageChips } from "./MessageChips";
import styles from "./PlanCard.module.css";
export function TurnFailedCard({
  card,
  chatId,
  messageId,
  improving = false,
  chips,
  now = Date.now,
}: {
  card: Extract<CardView, { type: "turn_failed" }>;
  chatId: string;
  messageId: string;
  improving?: boolean;
  chips?: readonly ChipView[];
  now?: () => number;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const retry = async () => {
    if (acting) return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: "retry_turn" });
      if (!result.ok) toast(result.error.message);
    } finally {
      setActing(false);
    }
  };
  const failureKey = {
    not_understood: "chat.turnNotUnderstood",
    agent_failed: "chat.turnAgentFailed",
    no_usage: "chat.turnNoUsage",
    spending_limit: "chat.turnSpendingLimit",
    timeout: "chat.turnTimeout",
    interrupted: "chat.turnInterrupted",
  } as const;
  return (
    <article className={styles.card}>
      <p className={styles.intro}>
        {improving && card.failure === "not_understood"
          ? t("chat.couldNotMakeChange")
          : t(failureKey[card.failure], { agent: card.agentName ?? "Agent" })}
      </p>
      {card.until && (
        <p className={styles.intro}>
          {t("chat.turnUntil", {
            until:
              new Date(card.until).toDateString() === new Date(now()).toDateString()
                ? formatTime(card.until)
                : formatDateTime(card.until),
          })}
        </p>
      )}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {t("activity.tryAgain")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button onClick={() => void retry()} disabled={acting || card.state !== "open"}>
            {t("activity.tryAgain")}
          </Button>
        </div>
      )}
      {card.state === "open" && chips && <MessageChips chatId={chatId} messageId={messageId} chips={chips} />}
    </article>
  );
}
