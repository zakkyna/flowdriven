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

export function ScheduleCard({
  card,
  chatId,
  messageId,
  outside,
}: {
  card: Extract<CardView, { type: "schedule" }>;
  chatId: string;
  messageId: string;
  outside: boolean;
}): ReactElement {
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const act = async (value: "set_schedule" | "skip_schedule") => {
    if (acting) return;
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
      <strong>{t("chat.setScheduleQuestion")}</strong>
      <div className={styles.intro}>
        <SafeText
          text={`${card.name}: ${scheduleWords(card.schedule, language)} — ${card.schedule.whenItsTime === "ask" ? t("chat.scheduleAskEachTime") : t("schedule.useLast")}`}
          outside={outside}
          hideOutsideTag
          links="text"
        />
      </div>
      {outside && (
        <div data-outside-tag="true">
          <Badge tone="wait" icon="alert">
            {t("text.outsideTag")}
          </Badge>
        </div>
      )}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "set_schedule" ? t("chat.yesSetIt") : t("chat.no")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={acting} onClick={() => void act("set_schedule")}>
            {t("chat.yesSetIt")}
          </Button>
          <Button variant="secondary" disabled={acting} onClick={() => void act("skip_schedule")}>
            {t("chat.no")}
          </Button>
        </div>
      )}
    </article>
  );
}
