import type { ScheduleSpec, ScheduleView, Weekday } from "@flowdriven/contracts";
import { pluralLocale } from "../../i18n/plural";
import { t } from "../../i18n/t";

export type ScheduleLike =
  | Pick<ScheduleView, "type" | "time" | "day" | "afterFlow">
  | (ScheduleSpec & { afterFlow?: { id: string; name: string } });

const weekdayDayOfMonth: Record<Weekday, number> = {
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  sun: 7,
};

function formatWeekday(day: Weekday, language: string): string {
  const date = new Date(Date.UTC(2024, 0, weekdayDayOfMonth[day]));
  return new Intl.DateTimeFormat(pluralLocale(language), {
    weekday: "long",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Formats a flow or draft schedule as plain localized words.
 */
export function scheduleWords(schedule: ScheduleLike, language: string): string {
  switch (schedule.type) {
    case "manual":
      return t("schedule.manual", {}, language);
    case "daily":
      return t("schedule.daily", { time: schedule.time ?? "" }, language);
    case "weekdays":
      return t("schedule.weekdays", { time: schedule.time ?? "" }, language);
    case "weekly":
      return t(
        "schedule.weekly",
        {
          day: schedule.day ? formatWeekday(schedule.day, language) : "",
          time: schedule.time ?? "",
        },
        language,
      );
    case "after":
      return t("schedule.after", { name: schedule.afterFlow?.name ?? "" }, language);
  }
}

/**
 * Formats schedule words for mid-sentence interpolation such as `chat.flowSaved`.
 */
export function scheduleWordsInSentence(schedule: ScheduleLike, language: string): string {
  const words = scheduleWords(schedule, language);
  if (!words) return words;
  return words.slice(0, 1).toLocaleLowerCase(pluralLocale(language)) + words.slice(1);
}
