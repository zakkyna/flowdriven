import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { ConfirmDialog } from "../flows/ConfirmDialog";
import styles from "./Chat.module.css";

/**
 * Renders a `confirm` card in the chat thread and opens `ConfirmDialog` on click.
 */
export function ConfirmCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "confirm" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { t } = useLanguage();
  const [dialogOpen, setDialogOpen] = useState(false);
  const isDeleted = card.state === "flow_deleted";
  const displayName = isDeleted ? t("chat.deletedFlow") : card.name;

  return (
    <article className={styles.card}>
      <SafeText
        text={t("chat.confirmFlowFirst", { name: displayName })}
        links="text"
        className={styles.intro}
      />
      {!isDeleted && card.state === "open" && (
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => setDialogOpen(true)}>
            {t("common.confirm")}
          </Button>
        </div>
      )}
      {!isDeleted && card.state === "answered" && (
        <div className={styles.actions}>
          <Badge tone="ok" icon="check">
            {t("chat.confirmed")}
          </Badge>
        </div>
      )}
      <ConfirmDialog
        open={dialogOpen}
        flowId={card.flowId}
        hash={card.hash}
        chatTarget={{ chatId, messageId }}
        onClose={() => setDialogOpen(false)}
      />
    </article>
  );
}
