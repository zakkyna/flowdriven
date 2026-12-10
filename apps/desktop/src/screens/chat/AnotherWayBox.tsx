import { type Approval, containsHiddenText } from "@flowdriven/contracts";
import { type ReactElement, useId, useRef, useState, useSyncExternalStore } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import styles from "./DecisionCard.module.css";

type StoreSnapshot = { openId: string | null; drafts: Map<string, string> };

let snapshot: StoreSnapshot = { openId: null, drafts: new Map() };
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = { openId: snapshot.openId, drafts: new Map(snapshot.drafts) };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      snapshot = { openId: null, drafts: new Map() };
    }
  };
}

function getSnapshot(): StoreSnapshot {
  return snapshot;
}

function setOpenDecision(decisionId: string | null): void {
  if (snapshot.openId === decisionId) return;
  snapshot = { openId: decisionId, drafts: snapshot.drafts };
  emit();
}

function setDraftText(decisionId: string, text: string): void {
  const next = new Map(snapshot.drafts);
  if (text) next.set(decisionId, text);
  else next.delete(decisionId);
  snapshot = { openId: snapshot.openId, drafts: next };
  emit();
}

function clearDraftText(decisionId: string): void {
  if (!snapshot.drafts.has(decisionId) && snapshot.openId !== decisionId) return;
  const next = new Map(snapshot.drafts);
  next.delete(decisionId);
  snapshot = { openId: snapshot.openId === decisionId ? null : snapshot.openId, drafts: next };
  emit();
}

export function canUseAnotherWay(decision: Approval): boolean {
  return ["risky_action", "outside_flow", "result_sign_off"].includes(decision.kind);
}

/**
 * Shared state hook ensuring one Another way box is open at a time and drafts survive re-renders.
 */
export function useAnotherWay(decisionId: string): {
  open: boolean;
  openerId: string;
  boxId: string;
  toggle: () => void;
  close: () => void;
} {
  const uid = useId();
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const open = state.openId === decisionId;
  const openerId = `${uid}-another-open`;
  const boxId = `${uid}-another-box`;

  const toggle = () => {
    const nextOpen = !open;
    setOpenDecision(nextOpen ? decisionId : null);
    if (nextOpen) {
      queueMicrotask(() => {
        const box = document.getElementById(boxId);
        box?.querySelector("textarea")?.focus();
      });
    }
  };

  const close = () => {
    setOpenDecision(null);
    queueMicrotask(() => document.getElementById(openerId)?.focus());
  };

  return { open, openerId, boxId, toggle, close };
}

function placeholderFor(decision: Approval, t: ReturnType<typeof useLanguage>["t"]): string {
  if (decision.kind === "outside_flow") return t("decision.outside");
  if (decision.payload.kind === "email") return t("decision.email");
  if (decision.payload.kind === "post") return t("decision.post");
  if (decision.kind === "result_sign_off") return t("decision.plan");
  if (decision.effect === "change") return t("decision.timesheet");
  return t("decision.generic");
}

/**
 * Shared Another way composer box used on decision cards in chat, Activity, and the run page.
 */
export function AnotherWayBox({
  decision,
  open,
  boxId,
  onClose,
  disabled = false,
}: {
  decision: Approval;
  open: boolean;
  boxId: string;
  onClose: () => void;
  disabled?: boolean;
}): ReactElement | null {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const inputId = `${boxId}-input`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const value = state.drafts.get(decision.id) ?? "";
  const busy = disabled || submitting;

  const submit = async () => {
    if (busy) return;
    if (!value.trim()) {
      inputRef.current?.focus();
      return;
    }
    if (containsHiddenText(value)) {
      setError(t("decision.hiddenCharacters"));
      return;
    }
    if (value.length > 4000) {
      setError(t("decision.textTooLong"));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const result = await action("approvals.resolve", {
        approvalId: decision.id,
        decision: "another_way",
        anotherWayText: value,
      });
      if (result.ok) {
        clearDraftText(decision.id);
        toast(t("notify.anotherWay"));
      } else {
        setError(result.error.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.anotherBox} id={boxId}>
      <label htmlFor={inputId}>{t("decision.label")}</label>
      <textarea
        ref={inputRef}
        id={inputId}
        rows={2}
        disabled={busy}
        placeholder={placeholderFor(decision, t)}
        value={value}
        onChange={(event) => {
          setDraftText(decision.id, event.target.value);
          if (error) setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
        }}
      />
      {error && <p className={styles.anotherError}>{error}</p>}
      <div className={styles.anotherActions}>
        <Button variant="primary" disabled={busy} onClick={() => void submit()}>
          {t("common.send")}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
