import type { FlowDetail, ScheduleSpec, Weekday } from "@flowdriven/contracts";
import { useState } from "react";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { scheduleWords } from "../chat/scheduleWords";
import styles from "./ScheduleSection.module.css";

export function ScheduleSection({ flow, zone }: { flow: FlowDetail; zone?: string }) {
  const { t, language } = useLanguage();
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const flows = useRunnerQuery("flows.list", {});
  const current = flow.summary.schedule;
  const [type, setType] = useState(current.type);
  const [time, setTime] = useState(current.time ?? "08:00");
  const [day, setDay] = useState<Weekday>(current.day ?? "mon");
  const [after, setAfter] = useState(current.afterFlow?.id ?? "");
  const [timing, setTiming] = useState(current.whenItsTime);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const others = (flows.data ?? []).filter(
    (item) => item.id !== flow.summary.id && item.state === "confirmed",
  );
  const selectedAfter = others.some((item) => item.id === after) ? after : (others[0]?.id ?? "");
  async function save() {
    let schedule: ScheduleSpec;
    if (type === "manual") schedule = { type };
    else if (type === "after") schedule = { type, afterFlowId: selectedAfter, whenItsTime: timing };
    else if (type === "weekly") schedule = { type, time, day, whenItsTime: timing };
    else schedule = { type, time, whenItsTime: timing };
    setBusy(true);
    setError("");
    const result = await action("flows.setSchedule", { flowId: flow.summary.id, hash: flow.hash, schedule });
    setBusy(false);
    if (!result.ok) setError(result.error.message);
  }
  async function tryNext() {
    const result = await action("flows.tryNextRun", { flowId: flow.summary.id });
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    if (result.data.outcome === "refused") {
      setError(result.data.reason);
      return;
    }
    if (result.data.chatId) navigate({ screen: "chat", chatId: result.data.chatId });
    else if (result.data.outcome === "started")
      navigate({ screen: "activity_run", runId: result.data.runId });
  }
  const next = current.nextAt
    ? new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: zone,
      }).format(new Date(current.nextAt))
    : scheduleWords(current, language);
  return (
    <section className={styles.section}>
      <h2>{t("flows.schedule")}</h2>
      <fieldset disabled={flow.summary.state !== "confirmed" || busy} className={styles.fields}>
        <label>
          {t("flows.when")}
          <select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
            <option value="manual">{t("schedule.manual")}</option>
            <option value="daily">{t("flows.everyDay")}</option>
            <option value="weekdays">{t("flows.everyWeekday")}</option>
            <option value="weekly">{t("flows.everyWeek")}</option>
            <option value="after">{t("flows.afterFlowOption")}</option>
          </select>
        </label>
        {(type === "daily" || type === "weekdays" || type === "weekly") && (
          <label>
            {t("flows.time")}
            <input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
          </label>
        )}
        {type === "weekly" && (
          <label>
            {t("flows.day")}
            <select value={day} onChange={(event) => setDay(event.target.value as Weekday)}>
              {(
                [
                  ["mon", "schedule.monday"],
                  ["tue", "schedule.tuesday"],
                  ["wed", "schedule.wednesday"],
                  ["thu", "schedule.thursday"],
                  ["fri", "schedule.friday"],
                  ["sat", "schedule.saturday"],
                  ["sun", "schedule.sunday"],
                ] as const
              ).map(([value, key]) => (
                <option key={value} value={value}>
                  {t(key)}
                </option>
              ))}
            </select>
          </label>
        )}
        {type === "after" && (
          <label>
            {t("flows.afterFlow")}
            <select value={selectedAfter} onChange={(event) => setAfter(event.target.value)}>
              {others.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {type !== "manual" && current.needsAnswers && (
          <label>
            {t("schedule.whenItsTime")}
            <select value={timing} onChange={(event) => setTiming(event.target.value as "ask" | "last")}>
              <option value="ask">{t("flows.askMeInTheChat")}</option>
              <option value="last" disabled={!current.canUseLast}>
                {t("schedule.useLast")}
              </option>
            </select>
          </label>
        )}
        <Button disabled={type === "after" && !selectedAfter} onClick={() => void save()}>
          {t("flows.saveSchedule")}
        </Button>
      </fieldset>
      {type !== "manual" && current.needsAnswers && !current.canUseLast && (
        <p className={styles.muted}>{t("flows.lastAnswersHint")}</p>
      )}
      <p className={styles.muted}>{t("flows.nextSchedule", { schedule: next })}</p>
      {current.type !== "manual" && <Button onClick={() => void tryNext()}>{t("flows.tryNextRun")}</Button>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
