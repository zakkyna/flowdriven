import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import styles from "./PlanCard.module.css";
export function TurnFailedCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "turn_failed" }>;
  chatId: string;
  messageId: string;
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
  return (
    <article className={styles.card}>
      <p className={styles.intro}>{t("chat.couldNotMakeChange")}</p>
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button onClick={() => void retry()} disabled={acting}>
            {t("activity.tryAgain")}
          </Button>
        </div>
      )}
    </article>
  );
}
