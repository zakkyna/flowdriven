import type { CardAction, ChipView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import type { TranslationKey } from "../../i18n/t";
import { AppLink } from "../../nav/AppLink";
import { useRunnerAction } from "../../runner/runner-context";
import { type LanguageContextValue, useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { ToneIcon } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";

type BareCardAction = Exclude<CardAction, "confirm_flow" | "submit_form" | "choose" | "suggestion">;

function isBareCardAction(action: CardAction): action is BareCardAction {
  return (
    action !== "confirm_flow" && action !== "submit_form" && action !== "choose" && action !== "suggestion"
  );
}

function chipLabel(label: ChipView["label"], t: LanguageContextValue["t"]): string {
  if ("text" in label) return label.text;
  switch (label.key) {
    case "chat.codexAllowWrite":
      return t("chat.codexAllowWrite", label.params);
    case "chat.codexAllowCommand":
      return t("chat.codexAllowCommand", label.params);
    default:
      return t(label.key as TranslationKey, label.params);
  }
}

export function MessageChips({
  chatId,
  messageId,
  chips,
  disabled = false,
}: {
  chatId: string;
  messageId: string;
  chips: readonly ChipView[];
  disabled?: boolean;
}): ReactElement | null {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);

  if (chips.length === 0) return null;
  const isCodexPermission = ({ label }: ChipView) =>
    "key" in label && (label.key === "chat.codexAllowWrite" || label.key === "chat.codexAllowCommand");

  const run = async (chip: Extract<ChipView, { kind: "suggestion" | "act" }>) => {
    if (busy || disabled) return;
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
      {chips.some(isCodexPermission) && (
        <p className={styles.codexPermission}>
          <ToneIcon icon="hand" tone="wait" size={14} />
          <span>
            {t("chat.codexPermissionExplanation")}{" "}
            {chips.some(({ label }) => "key" in label && label.key === "chat.codexAllowWrite") && (
              <span>{t("chat.codexWriteExplanation")}</span>
            )}{" "}
            {chips.some(({ label }) => "key" in label && label.key === "chat.codexAllowCommand") && (
              <span>{t("chat.codexCommandExplanation")}</span>
            )}
          </span>
        </p>
      )}
      <div className={styles.messageChips}>
        {chips.map((chip) => {
          const text = chipLabel(chip.label, t);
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
              disabled={busy || disabled}
              onClick={() => void run(chip)}
            >
              {isCodexPermission(chip) ? <SafeText text={text} links="text" /> : text}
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
