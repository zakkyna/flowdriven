import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";
import formStyles from "./Form.module.css";
import { buildQuestion } from "./inputsAsk";
import { Lines } from "./Lines";

export function InputsForm({
  card,
  chatId,
  messageId,
  chatLanguage,
}: {
  card: Extract<CardView, { type: "inputs_ask" }>;
  chatId: string;
  messageId: string;
  chatLanguage: string;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const question = buildQuestion(card, chatLanguage);

  const act = async (
    name: "use_form" | "use_last_answers" | "cancel_question" | "suggestion",
    chip?: number,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const result =
        name === "suggestion"
          ? await action("chats.act", { chatId, messageId, action: name, values: { chip: chip ?? 0 } })
          : await action("chats.act", { chatId, messageId, action: name });
      if (result.ok) {
        setPermissionOff(false);
      } else if (result.error.reason === "permission_off") {
        setPermissionOff(true);
      } else {
        toast(result.error.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.agent}>
      <span className={styles.avatar}>
        <Icon name="mark" size={20} />
      </span>
      <div className={styles.content}>
        {card.lead && <Lines line={card.lead} language={chatLanguage} outside={false} />}
        {question && <SafeText text={question.text} links="text" />}
        {permissionOff && (
          <div role="alert" className={formStyles.notice}>
            <span>{t("chat.permissionOff")}</span>
            <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
          </div>
        )}
        {card.state === "open" && (
          <div className={formStyles.chips}>
            {question?.chips.map((chip, index) => (
              <Button
                key={chip.action === "suggestion" ? `${chip.action}-${chip.text}` : chip.action}
                disabled={busy}
                onClick={() => void act(chip.action, index)}
              >
                {chip.action === "use_form" ? t("chat.useForm") : chip.text}
              </Button>
            ))}
            {card.canUseLast && (
              <Button disabled={busy} onClick={() => void act("use_last_answers")}>
                {t("schedule.useLast")}
              </Button>
            )}
            <Button disabled={busy} onClick={() => void act("cancel_question")}>
              {t("common.cancel")}
            </Button>
          </div>
        )}
        <PermissionDialog
          open={permissionOpen}
          onClose={() => setPermissionOpen(false)}
          onGranted={() => setPermissionOff(false)}
        />
      </div>
    </div>
  );
}
