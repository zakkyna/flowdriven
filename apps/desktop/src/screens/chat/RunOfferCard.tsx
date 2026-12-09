import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";
import { scheduleWords } from "./scheduleWords";

/**
 * Renders a `run_offer` card in the chat thread.
 */
export function RunOfferCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "run_offer" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);

  const isDeleted = card.state === "flow_deleted";
  const disabled = acting || card.state !== "open" || isDeleted;

  const act = async (cardAction: "run_now" | "propose_schedule" | "not_now") => {
    if (disabled) return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: cardAction });
      if (result.ok) {
        setPermissionOff(false);
      } else if (result.error.reason === "permission_off") {
        setPermissionOff(true);
      } else {
        toast(result.error.message);
      }
    } finally {
      setActing(false);
    }
  };

  if (isDeleted) {
    return (
      <article className={styles.card}>
        <p>{t("chat.deletedFlow")}</p>
      </article>
    );
  }

  return (
    <article className={styles.card}>
      {permissionOff && (
        <div role="alert" className={styles.permissionNotice}>
          <span>{t("chat.permissionOff")}</span>
          <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
        </div>
      )}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "run_now"
            ? card.suggested
              ? t("chat.runItNow")
              : t("chat.runNow")
            : card.answer.action === "propose_schedule" && card.suggested
              ? scheduleWords(card.suggested, language)
              : t("chat.notNow")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={disabled} onClick={() => void act("run_now")}>
            {card.suggested ? t("chat.runItNow") : t("chat.runNow")}
          </Button>
          {card.suggested && (
            <Button variant="secondary" disabled={disabled} onClick={() => void act("propose_schedule")}>
              {scheduleWords(card.suggested, language)}
            </Button>
          )}
          <Button variant="secondary" disabled={disabled} onClick={() => void act("not_now")}>
            {t("chat.notNow")}
          </Button>
        </div>
      )}
      <PermissionDialog
        open={permissionOpen}
        onClose={() => setPermissionOpen(false)}
        onGranted={() => setPermissionOff(false)}
      />
    </article>
  );
}
