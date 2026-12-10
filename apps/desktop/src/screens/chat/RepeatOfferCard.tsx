import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import styles from "./PlanCard.module.css";
import { scheduleWords } from "./scheduleWords";

export function RepeatOfferCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "repeat_offer" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { t, language } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const act = async (value: "every_time" | "only_this_time") => {
    if (acting || card.state !== "open") return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: value });
      if (!result.ok) toast(result.error.message);
    } finally {
      setActing(false);
    }
  };
  return (
    <article className={styles.card}>
      <p className={styles.intro}>{t("chat.repeatQuestion", { flow: card.name, first: card.afterName })}</p>
      {card.replaces && (
        <p className={styles.intro}>
          {t("chat.replacesSchedule", { schedule: scheduleWords(card.replaces, language) })}
        </p>
      )}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "every_time" ? t("chat.alwaysAfter") : t("chat.onlyOnce")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button
            variant="primary"
            disabled={acting || card.state !== "open"}
            onClick={() => void act("every_time")}
          >
            {t("chat.alwaysAfter")}
          </Button>
          <Button
            variant="secondary"
            disabled={acting || card.state !== "open"}
            onClick={() => void act("only_this_time")}
          >
            {t("chat.onlyOnce")}
          </Button>
        </div>
      )}
    </article>
  );
}
