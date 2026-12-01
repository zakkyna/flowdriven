import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";

export function Composer({
  chatId,
  initialText,
  flowName,
  trailing,
}: {
  chatId: string;
  initialText: string;
  flowName?: string;
  trailing?: ReactNode;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const [text, setText] = useState(initialText);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const composerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pastedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (composerTimerRef.current) clearTimeout(composerTimerRef.current);
    };
  }, []);

  const placeholder = flowName
    ? t("chat.notePlaceholder", { flow: flowName })
    : t("chat.composerPlaceholder");

  const handleChange = (next: string) => {
    setText(next);
    if (next === "") pastedRef.current = false;
    if (composerTimerRef.current) clearTimeout(composerTimerRef.current);
    composerTimerRef.current = setTimeout(() => {
      composerTimerRef.current = null;
      void action("chats.setComposer", { chatId, text: next });
    }, 500);
  };

  const send = async () => {
    const value = text.trim();
    if (!value || sending) return;
    if (composerTimerRef.current) {
      clearTimeout(composerTimerRef.current);
      composerTimerRef.current = null;
    }
    setSending(true);
    const result = await action("chats.send", {
      chatId,
      text: value,
      ...(pastedRef.current ? { pasted: true } : {}),
    });
    setSending(false);
    if (result.ok) {
      setText("");
      pastedRef.current = false;
      setPermissionOff(false);
    } else if (result.error.reason === "permission_off") setPermissionOff(true);
  };

  return (
    <div className={styles.composer}>
      {permissionOff && (
        <div role="alert" className={styles.permissionNotice}>
          <span>{t("chat.permissionOff")}</span>
          <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
        </div>
      )}
      <div className={styles.composeRow}>
        <textarea
          aria-label={placeholder}
          placeholder={placeholder}
          rows={2}
          maxLength={16000}
          value={text}
          onPaste={() => {
            pastedRef.current = true;
          }}
          onDrop={() => {
            pastedRef.current = true;
          }}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className={styles.composeBottom}>
          {trailing}
          <Button
            className={styles.send}
            variant="primary"
            icon="arrow-up"
            aria-label={t("chat.send")}
            disabled={sending}
            onClick={() => void send()}
          />
        </div>
      </div>
      <PermissionDialog
        open={permissionOpen}
        onClose={() => setPermissionOpen(false)}
        onGranted={() => setPermissionOff(false)}
      />
    </div>
  );
}
