import type { CardAction, ChipView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { type TranslationKey, t as translate } from "../../i18n/t";
import { AppLink } from "../../nav/AppLink";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";

type BareCardAction = Exclude<CardAction, "confirm_flow" | "submit_form" | "choose" | "suggestion">;

function isBareCardAction(action: CardAction): action is BareCardAction {
  return (
    action !== "confirm_flow" && action !== "submit_form" && action !== "choose" && action !== "suggestion"
  );
}

function chipLabel(label: ChipView["label"], language: string): string {
  return "text" in label ? label.text : translate(label.key as TranslationKey, label.params, language);
}

export function MessageChips({
  chatId,
  messageId,
  chips,
}: {
  chatId: string;
  messageId: string;
  chips: readonly ChipView[];
}): ReactElement | null {
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);

  if (chips.length === 0) return null;

  const run = async (chip: Extract<ChipView, { kind: "suggestion" | "act" }>) => {
    if (busy) return;
    if (chip.kind === "act" && !isBareCardAction(chip.action)) return;
    setBusy(true);
    try {
      const result =
        chip.kind === "suggestion"
          ? await action("chats.act", {
              chatId,
              messageId,
              action: "suggestion",
              values: { chip: chip.index },
            })
          : await action("chats.act", {
              chatId,
              messageId,
              action: chip.action,
            });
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
    <div className={styles.chipsWrap}>
      {permissionOff && (
        <div role="alert" className={styles.permissionNotice}>
          <span>{t("chat.permissionOff")}</span>
          <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
        </div>
      )}
      <div className={styles.messageChips}>
        {chips.map((chip) => {
          const text = chipLabel(chip.label, language);
          if (chip.kind === "open") {
            return (
              <AppLink
                key={`open-${chip.chatId}-${chip.label.key}`}
                to={{ screen: "chat", chatId: chip.chatId }}
                className={styles.chipLink}
              >
                {text}
              </AppLink>
            );
          }
          return (
            <Button
              key={
                chip.kind === "suggestion"
                  ? `suggestion-${chip.index}`
                  : `act-${chip.action}-${chip.label.key}`
              }
              disabled={busy}
              onClick={() => void run(chip)}
            >
              {text}
            </Button>
          );
        })}
      </div>
      <PermissionDialog
        open={permissionOpen}
        onClose={() => setPermissionOpen(false)}
        onGranted={() => setPermissionOff(false)}
      />
    </div>
  );
}
