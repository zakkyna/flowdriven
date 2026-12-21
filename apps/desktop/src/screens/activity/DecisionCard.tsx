import { type Approval, type CardView, containsHiddenText } from "@flowdriven/contracts";
import { type ReactElement, useId, useState } from "react";
import { t } from "../../i18n/t";
import { clockTime, shortDate } from "../../i18n/when";
import { AppLink } from "../../nav/AppLink";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge, StatusBadge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { AnotherWayBox, canUseAnotherWay, useAnotherWay } from "../chat/AnotherWayBox";
import styles from "../chat/DecisionCard.module.css";
import { HeldPayload } from "../chat/HeldPayload";
import { drawDecisionSummary } from "../chat/summary";
import { SimilarDialog } from "./SimilarDialog";

function localDayIndex(ms: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date(ms));
  const year = Number(parts.find((part) => part.type === "year")?.value ?? "1970");
  const month = Number(parts.find((part) => part.type === "month")?.value ?? "1");
  const day = Number(parts.find((part) => part.type === "day")?.value ?? "1");
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Formats a pending decision's creation time as "Asked today/yesterday HH:MM" in the app language.
 */
export function formatAskedWhen(createdAt: string, language: string, nowMs: number, zone: string): string {
  const createdMs = Date.parse(createdAt);
  const createdDate = new Date(createdMs);
  const diff = localDayIndex(nowMs, zone) - localDayIndex(createdMs, zone);
  const time = clockTime(createdDate, zone);
  const clockPhrase = language === "id" ? t("time.atClock", { time }, language) : time;
  if (diff === 0) {
    const todayWord = t("time.today", {}, language).toLowerCase();
    return t("decision.asked", { when: `${todayWord} ${clockPhrase}` }, language);
  }
  if (diff === 1) {
    const yesterdayWord = t("time.yesterday", {}, language).toLowerCase();
    return t("decision.asked", { when: `${yesterdayWord} ${clockPhrase}` }, language);
  }
  const dateLabel = shortDate(createdDate, language, zone);
  return t("decision.asked", { when: `${dateLabel} ${clockPhrase}` }, language);
}

/**
 * Renders a decision card inside the chat thread.
 */
export function DecisionCard({
  card,
  now = Date.now,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  similar = [],
}: {
  card: Extract<CardView, { type: "decision" }>;
  now?: () => number;
  zone?: string;
  similar?: Approval[];
}): ReactElement {
  const { decision } = card;
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const choiceBaseId = useId();
  const [acting, setActing] = useState(false);
  const [picks, setPicks] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [similarOpen, setSimilarOpen] = useState(false);
  const [editedText, setEditedText] = useState("");
  const [editedSubject, setEditedSubject] = useState("");
  const [editError, setEditError] = useState("");
  const anotherWay = useAnotherWay(decision.id);

  const isPending = decision.state === "pending" && card.state === "open";
  const isOutsideFlow = decision.kind === "outside_flow";
  const isAsk = decision.kind === "ask" && decision.payload.kind === "choice";
  const isLimit = decision.kind === "budget_raise" || decision.kind === "weekly_limit";
  const newTryText = decision.newTry?.params?.text;
  const fullResultTitle =
    decision.kind === "result_sign_off" && decision.stepTitle && /"[^"]*…"/.test(decision.summary)
      ? decision.summary.replace(/"[^"]*…"/, () => `"${decision.stepTitle}"`)
      : undefined;

  const resolve = async (choice: "approve" | "reject" | "always_allow") => {
    if (acting) return;
    setActing(true);
    try {
      const result = await action("approvals.resolve", {
        approvalId: decision.id,
        decision: choice,
      });
      if (!result.ok) {
        toast(result.error.message);
        return;
      }
      if (choice === "approve") {
        toast(t("notify.approved"));
      } else if (choice === "always_allow") {
        const askMeAgain = t("common.askMeAgain");
        toast(t("notify.ruleSaved", { name: decision.flowName ?? "", button: askMeAgain }));
      } else {
        toast(
          isOutsideFlow
            ? t("notify.outsideRejected")
            : decision.riskyAction === "post"
              ? t("notify.rejectedPost")
              : t("notify.rejectedSend"),
        );
      }
    } finally {
      setActing(false);
    }
  };

  const saveEdit = async () => {
    if (!editedText.trim() || !editedSubject.trim()) {
      setEditError(t("activity.editEmpty"));
      return;
    }
    if (containsHiddenText(editedText) || containsHiddenText(editedSubject)) {
      setEditError(t("decision.hiddenCharacters"));
      return;
    }
    setActing(true);
    const result = await action("approvals.resolve", {
      approvalId: decision.id,
      decision: "edit",
      editedText,
      editedSubject,
    });
    setActing(false);
    if (result.ok) {
      setEditing(false);
      toast(t("notify.approved"));
    } else setEditError(result.error.message);
  };
  const answerChoice = async (selected: string[]) => {
    if (acting) return;
    setActing(true);
    try {
      const result = await action("approvals.answer", {
        approvalId: decision.id,
        picks: selected,
      });
      if (result.ok) {
        toast(t("notify.choiceSent"));
      } else {
        toast(result.error.message);
      }
    } finally {
      setActing(false);
    }
  };

  return (
    <article className={isPending ? `${styles.card} ${styles.pending}` : styles.card}>
      {isPending && (
        <Badge tone="wait" icon="hand">
          {t("activity.needsYou")}
        </Badge>
      )}
      <SafeText text={fullResultTitle ?? decision.summary} links="text" className={styles.title} />
      {!fullResultTitle && decision.summary.includes("…") && decision.stepTitle && (
        <SafeText text={decision.stepTitle} links="text" />
      )}
      {decision.flowName && <SafeText text={decision.flowName} links="text" />}
      {decision.summaryLine && (
        <SafeText text={drawDecisionSummary(decision.summaryLine, language)} links="text" />
      )}
      {decision.state === "pending" && (
        <p className={styles.asked}>{formatAskedWhen(decision.createdAt, language, now(), zone)}</p>
      )}
      {typeof newTryText === "string" && newTryText.length > 0 && (
        <SafeText text={t("decision.newTry", { text: newTryText })} links="text" className={styles.newTry} />
      )}
      {isPending && decision.alreadyRan && (
        <div className={styles.notice} role="note">
          <p>{t("decision.alreadyRan")}</p>
        </div>
      )}
      {isOutsideFlow && (
        <div className={styles.notice} role="note">
          <Badge tone="wait" icon="alert">
            {t("status.outside_flow")}
          </Badge>
          <p>{t("decision.danger", { name: decision.flowName ?? "" })}</p>
          {decision.outside && decision.stepTitle && (
            <SafeText text={t("decision.source", { source: decision.stepTitle })} links="text" />
          )}
          <p className={styles.once}>{t("decision.once")}</p>
        </div>
      )}
      <HeldPayload
        payload={decision.payload}
        outside={decision.outside === true && !isOutsideFlow}
        place={decision.place}
      />
      {isPending ? (
        isAsk && decision.payload.kind === "choice" ? (
          <div>
            <div className={styles.choiceList}>
              {decision.payload.options.map((option) => {
                const checkboxId = `${choiceBaseId}-${option.key}`;
                const checked = picks.includes(option.key);
                const maxPick = decision.payload.kind === "choice" ? decision.payload.maxPick : 1;
                return (
                  <div className={styles.choiceItem} key={option.key}>
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={checked}
                      disabled={acting}
                      onChange={(event) => {
                        if (event.target.checked) {
                          if (picks.length >= maxPick) {
                            toast(t("common.pickLimit", { count: maxPick }));
                            return;
                          }
                          setPicks((prev) => [...prev, option.key]);
                        } else {
                          setPicks((prev) => prev.filter((item) => item !== option.key));
                        }
                      }}
                    />
                    <label htmlFor={checkboxId}>
                      <SafeText text={option.label} links="text" />
                    </label>
                  </div>
                );
              })}
            </div>
            <div className={styles.actions}>
              <Button variant="primary" disabled={acting} onClick={() => void answerChoice(picks)}>
                {t("common.sendChoice")}
              </Button>
              <Button variant="secondary" disabled={acting} onClick={() => void answerChoice([])}>
                {t("common.pickNone")}
              </Button>
              {decision.runId && (
                <AppLink to={{ screen: "activity_run", runId: decision.runId }}>
                  {t("common.details")}
                </AppLink>
              )}
            </div>
          </div>
        ) : isLimit ? (
          <div className={styles.actions}>
            <AppLink to={{ screen: "settings", section: "spending" }}>{t("settings.raiseLimit")}</AppLink>
            {decision.runId && (
              <AppLink to={{ screen: "activity_run", runId: decision.runId }}>{t("common.details")}</AppLink>
            )}
          </div>
        ) : (
          <>
            {editing && decision.payload.kind === "email" && (
              <div className={styles.payload}>
                <label htmlFor={`${choiceBaseId}-subject`}>{t("activity.subject")}</label>
                <input
                  id={`${choiceBaseId}-subject`}
                  value={editedSubject}
                  onChange={(event) => setEditedSubject(event.target.value)}
                />
                <label htmlFor={`${choiceBaseId}-body`}>{t("activity.editReply")}</label>
                <textarea
                  id={`${choiceBaseId}-body`}
                  value={editedText}
                  onChange={(event) => setEditedText(event.target.value)}
                />
                {editError && <p role="alert">{editError}</p>}
              </div>
            )}
            <div className={styles.actions}>
              {editing ? (
                <>
                  <Button variant="primary" disabled={acting} onClick={() => void saveEdit()}>
                    {t("activity.saveAndApprove")}
                  </Button>
                  <Button
                    onClick={() => {
                      setEditing(false);
                      setEditError("");
                    }}
                  >
                    {t("activity.cancelEdit")}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant={isOutsideFlow ? "secondary" : "primary"}
                    disabled={acting}
                    onClick={() => void resolve("approve")}
                  >
                    {t("common.approve")}
                  </Button>
                  {decision.editable && decision.payload.kind === "email" && !isOutsideFlow && (
                    <Button
                      onClick={() => {
                        if (decision.payload.kind === "email") {
                          setEditedText(decision.payload.body);
                          setEditedSubject(decision.payload.subject);
                          setEditing(true);
                        }
                      }}
                    >
                      {t("common.edit")}
                    </Button>
                  )}
                </>
              )}
              {similar.length > 1 &&
                !isOutsideFlow &&
                decision.kind === "risky_action" &&
                (decision.effect === "send" || decision.effect === "post") && (
                  <Button onClick={() => setSimilarOpen(true)}>
                    {t("activity.approveSimilarCount", { count: similar.length })}
                  </Button>
                )}
              {decision.canAlwaysAllow && !isOutsideFlow && (
                <Button variant="secondary" disabled={acting} onClick={() => void resolve("always_allow")}>
                  {t("common.alwaysAllowForThisFlow")}
                </Button>
              )}
              <Button
                variant={isOutsideFlow ? "secondary" : "danger"}
                disabled={acting}
                onClick={() => void resolve("reject")}
              >
                {t("common.reject")}
              </Button>
              {canUseAnotherWay(decision) && (
                <Button
                  id={anotherWay.openerId}
                  variant="secondary"
                  disabled={acting}
                  aria-expanded={anotherWay.open}
                  aria-controls={anotherWay.boxId}
                  onClick={anotherWay.toggle}
                >
                  {t("common.anotherWay")}
                </Button>
              )}
              {decision.runId && (
                <AppLink to={{ screen: "activity_run", runId: decision.runId }}>
                  {t("common.details")}
                </AppLink>
              )}
            </div>
            <AnotherWayBox
              decision={decision}
              open={anotherWay.open}
              boxId={anotherWay.boxId}
              onClose={anotherWay.close}
              disabled={acting}
            />
          </>
        )
      ) : (
        <div className={styles.resolved}>
          <StatusBadge kind="decision" code={decision.state === "pending" ? "expired" : decision.state} />
          {decision.runId && (
            <AppLink to={{ screen: "activity_run", runId: decision.runId }}>{t("common.details")}</AppLink>
          )}
        </div>
      )}
      {similarOpen && <SimilarDialog decisions={similar} onClose={() => setSimilarOpen(false)} />}
    </article>
  );
}
