import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import styles from "./PlanCard.module.css";
import { scheduleWords } from "./scheduleWords";

export function UnscheduleCard({
  card,
  chatId,
  messageId,
  outside,
}: {
  card: Extract<CardView, { type: "unschedule" }>;
  chatId: string;
  messageId: string;
  outside: boolean;
}): ReactElement {
  const { t, language } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const act = async (value: "turn_off_schedule" | "keep_schedule") => {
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
      <div className={styles.intro}>
        <SafeText
          text={t("chat.turnOffQuestion", { flow: card.name })}
          outside={outside}
          hideOutsideTag
          links="text"
        />
      </div>
      <p className={styles.intro}>{scheduleWords(card.schedule, language)}</p>
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "turn_off_schedule" ? t("chat.turnOffConfirm") : t("chat.no")}
        </Badge>
      )}
      {outside && (
        <div data-outside-tag="true">
          <Badge tone="wait" icon="alert">
            {t("text.outsideTag")}
          </Badge>
        </div>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button
            variant="primary"
            disabled={acting || card.state !== "open"}
            onClick={() => void act("turn_off_schedule")}
          >
            {t("chat.turnOffConfirm")}
          </Button>
          <Button
            variant="secondary"
            disabled={acting || card.state !== "open"}
            onClick={() => void act("keep_schedule")}
          >
            {t("chat.no")}
          </Button>
        </div>
      )}
    </article>
  );
}
