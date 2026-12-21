import type { FlowDetail, TouchView } from "@flowdriven/contracts";
import { type ReactElement, useId, useMemo, useState } from "react";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { ToneIcon } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { TouchLine } from "../../ui/TouchLine";
import styles from "./ConfirmDialog.module.css";
import { defaultWords } from "./defaultWords";

function canMoveTouch(touch: TouchView, neverSet: ReadonlySet<string>): boolean {
  if (touch.alwaysAsks || neverSet.has(touch.id) || touch.declared === "not_allowed") return false;
  if (!touch.fixedPlace || !touch.place) return false;
  if (touch.effect === "change") {
    return touch.place.kind === "account" || touch.place.kind === "folder";
  }
  if (touch.effect === "local_write") {
    return touch.place.kind === "folder";
  }
  if (touch.effect === "run_command") {
    return touch.place.kind === "command";
  }
  return false;
}

function ConfirmDialogBody({
  flowId,
  hash,
  chatTarget,
  onClose,
  onConfirmed,
}: {
  flowId: string;
  hash?: string;
  chatTarget?: { chatId: string; messageId: string };
  onClose: () => void;
  onConfirmed?: () => void;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const baseId = useId();
  const { data: flow, error } = useRunnerQuery("flows.get", { flowId });
  const [submitting, setSubmitting] = useState(false);
  const [selection, setSelection] = useState<{ key: string; ids: string[] } | null>(null);

  const neverSet = useMemo(() => new Set(flow?.confirmLists.never ?? []), [flow]);
  const initialKey = flow ? `${flow.summary.id}:${flow.hash}` : null;

  const defaultOnItsOwnIds = useMemo(() => {
    if (!flow) return [];
    const touchById = new Map(flow.touches.map((touch) => [touch.id, touch]));
    return flow.confirmLists.onItsOwn.filter((id) => {
      const touch = touchById.get(id);
      return touch !== undefined && !touch.alwaysAsks && !neverSet.has(id);
    });
  }, [flow, neverSet]);

  const onItsOwnIds =
    initialKey !== null && selection?.key === initialKey ? selection.ids : defaultOnItsOwnIds;
  const onItsOwnSet = useMemo(() => new Set(onItsOwnIds), [onItsOwnIds]);

  const onOwnTouches = useMemo(
    () => (flow ? flow.touches.filter((touch) => onItsOwnSet.has(touch.id)) : []),
    [flow, onItsOwnSet],
  );
  const asksFirstTouches = useMemo(
    () => (flow ? flow.touches.filter((touch) => !onItsOwnSet.has(touch.id) && !neverSet.has(touch.id)) : []),
    [flow, onItsOwnSet, neverSet],
  );
  const neverTouches = useMemo(
    () => (flow ? flow.touches.filter((touch) => neverSet.has(touch.id)) : []),
    [flow, neverSet],
  );

  const moveToOnItsOwn = (touchId: string) => {
    if (!initialKey) return;
    setSelection((current) => {
      const base = current?.key === initialKey ? current.ids : defaultOnItsOwnIds;
      return { key: initialKey, ids: base.includes(touchId) ? base : [...base, touchId] };
    });
  };

  const moveToAsksFirst = (touchId: string) => {
    if (!initialKey) return;
    setSelection((current) => {
      const base = current?.key === initialKey ? current.ids : defaultOnItsOwnIds;
      return { key: initialKey, ids: base.filter((id) => id !== touchId) };
    });
  };

  const handleConfirm = async () => {
    if (!flow || submitting || flow.pinsNeeded.length > 0) return;
    setSubmitting(true);
    try {
      const effectiveHash = hash ?? flow.hash;
      const orderedOnItsOwn = flow.touches
        .filter((touch) => onItsOwnSet.has(touch.id))
        .map((touch) => touch.id);
      const result = chatTarget
        ? await action("chats.act", {
            chatId: chatTarget.chatId,
            messageId: chatTarget.messageId,
            action: "confirm_flow",
            values: { hash: effectiveHash, onItsOwn: orderedOnItsOwn },
          })
        : await action("flows.confirm", {
            flowId,
            hash: effectiveHash,
            onItsOwn: orderedOnItsOwn,
          });
      if (!result.ok) {
        toast(result.error.message);
        return;
      }
      onConfirmed?.();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const title = flow
    ? flow.summary.state === "changed"
      ? t("flows.confirmAgainName", { name: flow.summary.name })
      : t("common.confirmName", { name: flow.summary.name })
    : t("common.confirm");

  const headingIds = {
    changed: `${baseId}-changed`,
    does: `${baseId}-does`,
    inputs: `${baseId}-inputs`,
    onOwn: `${baseId}-own`,
    asks: `${baseId}-asks`,
    never: `${baseId}-never`,
  };
  const seenChanges = new Map<string, number>();

  return (
    <Dialog
      title={title}
      confirmLabel={t("common.confirm")}
      confirmDisabled={submitting || !flow || flow.pinsNeeded.length > 0}
      cancelDisabled={submitting}
      onCancel={onClose}
      onConfirm={() => void handleConfirm()}
    >
      {error && <p role="alert">{error.message}</p>}
      {flow && (
        <div className={styles.content}>
          {flow.summary.state === "changed" && flow.changes && flow.changes.length > 0 && (
            <section className={styles.section} aria-labelledby={headingIds.changed}>
              <h3 id={headingIds.changed} className={styles.sectionHeading}>
                {t("flows.whatChanged")}
              </h3>
              <ul className={styles.list}>
                {flow.changes.map((change) => {
                  const label = `${change.sign} ${change.code === "skill_changed" && change.skill ? t("flows.skillChanged", { skill: change.skill }) : change.text}`;
                  const count = (seenChanges.get(label) ?? 0) + 1;
                  seenChanges.set(label, count);
                  return (
                    <li key={`${label}#${count}`} className={styles.listItem}>
                      <span className={styles.itemText}>
                        <SafeText text={label} links="text" />
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section className={styles.section} aria-labelledby={headingIds.does}>
            <h3 id={headingIds.does} className={styles.sectionHeading}>
              {t("common.whatItDoes")}
            </h3>
            <ol className={styles.steps}>
              {flow.steps.map((step) => (
                <li key={step.id} className={styles.itemText}>
                  <SafeText text={step.title} links="text" />
                </li>
              ))}
            </ol>
          </section>

          {flow.inputs.length > 0 && (
            <section className={styles.section} aria-labelledby={headingIds.inputs}>
              <h3 id={headingIds.inputs} className={styles.sectionHeading}>
                {t("flows.asksYouFor")}
              </h3>
              <ul className={styles.list}>
                {flow.inputs.map((input) => (
                  <li key={input.id} className={styles.itemText}>
                    <SafeText
                      text={`${input.label}${input.choices?.length ? `: ${input.choices.map((choice) => choice.label).join(", ")}` : ""}`}
                      links="text"
                    />
                    {input.ask?.trim() && input.ask.trim() !== input.label.trim() && (
                      <p className={styles.note}>
                        <SafeText text={input.ask} links="text" />
                      </p>
                    )}
                    {input.default && (
                      <p className={styles.note}>
                        <SafeText
                          text={t("flows.defaultAnswer", { value: defaultWords(input.default, t) })}
                          links="text"
                        />
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className={styles.section} aria-labelledby={headingIds.onOwn}>
            <h3 id={headingIds.onOwn} className={styles.sectionHeading}>
              <ToneIcon icon="check" tone="ok" size={14} />
              <span>{t("common.doesOnItsOwn")}</span>
            </h3>
            {onOwnTouches.length > 0 ? (
              <ul className={styles.list}>
                {onOwnTouches.map((touch) => (
                  <li key={touch.id} className={styles.listItem}>
                    <span className={styles.itemText}>
                      <TouchLine touch={touch} />
                    </span>
                    {canMoveTouch(touch, neverSet) && (
                      <Button variant="quiet" disabled={submitting} onClick={() => moveToAsksFirst(touch.id)}>
                        {t("flows.moveToAsksFirst")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.emptyLine}>{t("chat.nothing")}</p>
            )}
            {onOwnTouches.some((touch) => touch.effect === "run_command") && (
              <p className={styles.note}>{t("flows.commandNote")}</p>
            )}
          </section>

          <section className={styles.section} aria-labelledby={headingIds.asks}>
            <h3 id={headingIds.asks} className={styles.sectionHeading}>
              <ToneIcon icon="hand" tone="wait" size={14} />
              <span>{t("common.asksYouFirst")}</span>
            </h3>
            {asksFirstTouches.length > 0 ? (
              <ul className={styles.list}>
                {asksFirstTouches.map((touch) => (
                  <li key={touch.id} className={styles.listItem}>
                    <span className={styles.itemText}>
                      <TouchLine touch={touch} />
                    </span>
                    {canMoveTouch(touch, neverSet) && (
                      <Button variant="quiet" disabled={submitting} onClick={() => moveToOnItsOwn(touch.id)}>
                        {t("flows.moveToOnItsOwn")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.emptyLine}>{t("chat.nothing")}</p>
            )}
            {!onOwnTouches.some((touch) => touch.effect === "run_command") &&
              asksFirstTouches.some((touch) => touch.effect === "run_command") && (
                <p className={styles.note}>{t("flows.commandNote")}</p>
              )}
          </section>

          <section className={styles.section} aria-labelledby={headingIds.never}>
            <h3 id={headingIds.never} className={styles.sectionHeading}>
              <ToneIcon icon="stop" tone="bad" size={14} />
              <span>{t("common.neverDoes")}</span>
            </h3>
            {neverTouches.length > 0 ? (
              <ul className={styles.list}>
                {neverTouches.map((touch) => (
                  <li key={touch.id} className={styles.listItem}>
                    <span className={styles.itemText}>
                      <TouchLine touch={touch} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.emptyLine}>{t("chat.nothing")}</p>
            )}
          </section>

          {flow.pinsNeeded.length > 0 && (
            <div className={styles.pinsNotice} role="note">
              <p>
                <strong>{t("flows.foldersToPin")}</strong>
              </p>
              <p>{t("flows.foldersToPinNote")}</p>
              <ul className={styles.list}>
                {flow.pinsNeeded.map((pin: FlowDetail["pinsNeeded"][number]) => (
                  <li key={pin.requirementId} className={styles.itemText}>
                    <SafeText text={pin.label} links="text" />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className={styles.note}>{t("chat.editLater")}</p>
        </div>
      )}
    </Dialog>
  );
}

/**
 * Confirmation dialog for `new` and `changed` flows opened from chat cards or the flow page.
 */
export function ConfirmDialog({
  open,
  flowId,
  hash,
  chatTarget,
  onClose,
  onConfirmed,
}: {
  open: boolean;
  flowId: string;
  hash?: string;
  chatTarget?: { chatId: string; messageId: string };
  onClose: () => void;
  onConfirmed?: () => void;
}): ReactElement | null {
  if (!open) return null;
  return (
    <ConfirmDialogBody
      flowId={flowId}
      hash={hash}
      chatTarget={chatTarget}
      onClose={onClose}
      onConfirmed={onConfirmed}
    />
  );
}
