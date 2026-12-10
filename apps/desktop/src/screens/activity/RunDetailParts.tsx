import type { AuditRecord, RunDetail } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { clockTime } from "../../i18n/when";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Icon } from "../../ui/icons";
import { Badge, StatusBadge } from "../../ui/StatusBadge";
import { auditLine } from "./audit-lines";
import { describeCause } from "./cause";
import { drawDecisionLines } from "./decisionLines";
import styles from "./RunPage.module.css";

export function RunDetailParts({
  run,
  audit,
  now,
  zone,
}: {
  run: RunDetail;
  audit: AuditRecord[];
  now: () => number;
  zone: string;
}): ReactElement {
  const { t, language } = useLanguage();
  const day = (value: string) => {
    const format = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const target = format.format(new Date(value));
    const today = format.format(new Date(now()));
    const yesterday = format.format(new Date(now() - 86400000));
    return `${target === today ? t("time.today") : target === yesterday ? t("time.yesterday") : target} ${clockTime(new Date(value), zone)}`;
  };
  const mark = (text: string) =>
    text.replace(
      /\[U\+([0-9A-F]{4,6})\]/g,
      (_match, code: string) => `[U+${code} ${t("text.hiddenCharacter")}]`,
    );
  const causeWords = run.cause ? describeCause(run.cause, language).words : undefined;
  const auditLines = [...audit]
    .sort((a, b) => a.id - b.id)
    .map((item) => auditLine(item, language, zone))
    .filter((line) => line !== causeWords);
  const auditCounts = new Map<string, number>();
  for (const line of auditLines) auditCounts.set(line, (auditCounts.get(line) ?? 0) + 1);
  const decisionLines = drawDecisionLines(run.decisionLines, language)
    .map((text, index) => ({ text, outside: run.decisionLines[index]?.outside === true }))
    .filter((line) => !auditLines.includes(line.text));
  const resultLines = [
    ...new Set([...(run.report?.lines ?? []), ...run.outputs.map((output) => output.value)]),
  ];
  return (
    <>
      {run.state === "waiting_approval" && (
        <>
          <p>{t("activity.waitingForApproval")}</p>
          <p>{t("activity.noAutomaticRejection")}</p>
        </>
      )}
      {run.cause?.code === "stuck_repeating" && <p>{t("activity.stuckQuota")}</p>}
      {run.attemptLog.map((item) => (
        <SafeText
          key={`${item.step}-${item.attempt}-${item.reason}`}
          text={t(
            item.reason === "repeated_call" ? "activity.attemptRepeated" : "activity.attemptSameError",
            { number: item.attempt, count: item.count, what: mark(item.evidence) },
          )}
          outside={item.outside}
          links="text"
        />
      ))}
      {run.notes.length > 0 && (
        <section className={styles.section}>
          <h2>{t("activity.yourNotes")}</h2>
          {run.notes.map((note) => (
            <div className={styles.note} key={note.id}>
              <SafeText text={mark(note.text)} outside={note.outside} links="text" />
              <time dateTime={note.at}>{day(note.at)}</time>
              <Badge tone="neutral" icon={note.state === "used" ? "check" : "clock"}>
                {note.state === "used"
                  ? t("activity.usedFromStep", { number: note.fromStep ?? 1 })
                  : note.state === "not_used"
                    ? t("activity.noteNotUsed")
                    : t("status.note_waiting")}
              </Badge>
            </div>
          ))}
        </section>
      )}
      {run.state === "done" && resultLines.length > 0 && (
        <section className={styles.section}>
          <h2>{t("activity.result")}</h2>
          {resultLines.map((line) => (
            <SafeText key={line} text={mark(line)} links="text" />
          ))}
        </section>
      )}
      <section className={styles.section}>
        <h2>{t("activity.steps")}</h2>
        {run.steps.length > 0 && (
          <div
            className={styles.track}
            role="meter"
            aria-valuemin={0}
            aria-valuemax={run.steps.length}
            aria-valuenow={run.steps.filter((step) => step.state === "passed").length}
            aria-label={t("rail.stepProgress", {
              value: run.steps.filter((step) => step.state === "passed").length,
              count: run.steps.length,
            })}
          >
            <div className={styles.trackLine} />
            {run.steps.map((step) => (
              <span
                key={step.stepId}
                className={`${styles.node} ${step.state === "passed" ? styles.nodeDone : ""}`}
              >
                {step.state === "passed" && <Icon name="tick" size={12} />}
              </span>
            ))}
          </div>
        )}
        <ol className={styles.steps}>
          {run.steps.map((step) => (
            <li key={step.stepId}>
              <div className={styles.stepHeading}>
                <SafeText text={mark(step.title)} links="text" />
                <StatusBadge kind="step" code={step.state} />
              </div>
              {step.checks.map(
                (check) =>
                  check.evidence && (
                    <SafeText
                      key={JSON.stringify(check)}
                      text={mark(check.evidence)}
                      outside={step.outside}
                      links="text"
                    />
                  ),
              )}
              {step.pagesRead !== undefined &&
                step.pagesRead > 0 &&
                audit.some((item) => item.kind === "run_resumed") && (
                  <p>{t("activity.pagesAfterSignIn", { count: step.pagesRead })}</p>
                )}
            </li>
          ))}
        </ol>
      </section>
      {run.skippedStarts.map((item) => (
        <p key={`${item.at}-${item.runId}`}>{t("activity.skippedForRun", { when: day(item.at) })}</p>
      ))}
      {[...auditCounts].map(([line, count]) => (
        <SafeText
          key={`audit-${line}`}
          text={mark(count === 1 ? line : t("activity.auditLines.repeated", { line, count }))}
          links="text"
        />
      ))}
      {decisionLines.map((line) => (
        <SafeText key={`decision-${line.text}`} text={mark(line.text)} outside={line.outside} links="text" />
      ))}
    </>
  );
}
