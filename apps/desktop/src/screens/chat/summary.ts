import type { Line } from "@flowdriven/contracts";
import { type TranslationKey, t } from "../../i18n/t";
import { formatDuration, shortDate } from "../../i18n/when";

function stringParam(params: Record<string, string | number>, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function numberParam(params: Record<string, string | number>, key: string): number | undefined {
  const value = params[key];
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

function addMinutesToClock(hour: number, minute: number, durationMinutes: number): string {
  const total = (((hour * 60 + minute + durationMinutes) % 1440) + 1440) % 1440;
  const endHour = Math.floor(total / 60);
  const endMinute = total % 60;
  return `${String(endHour).padStart(2, "0")}:${String(endMinute).padStart(2, "0")}`;
}

/**
 * Formats a decision summary Line into app-language text without relying on a host time zone.
 */
export function drawDecisionSummary(line: Line, language: string): string {
  const params = line.params;
  if (params) {
    const dateRaw = stringParam(params, "date");
    const startRaw = stringParam(params, "start");
    const duration = numberParam(params, "duration");
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateRaw);
    const startMatch = /^(\d{1,2}):(\d{2})$/.exec(startRaw);
    if (dateMatch && startMatch && duration !== undefined) {
      const year = Number(dateMatch[1]);
      const month = Number(dateMatch[2]);
      const day = Number(dateMatch[3]);
      const startHour = Number(startMatch[1]);
      const startMinute = Number(startMatch[2]);
      const calendarNoon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
      const dateText = shortDate(calendarNoon, language, "UTC");
      const start = `${String(startHour).padStart(2, "0")}:${String(startMinute).padStart(2, "0")}`;
      const end = addMinutesToClock(startHour, startMinute, duration);
      const durationText = formatDuration(duration, language);
      const rawProject = stringParam(params, "project");
      const customer = stringParam(params, "customer");
      const project = customer ? `${rawProject} (${customer})` : rawProject;
      const activity = stringParam(params, "activity");
      const quoted =
        stringParam(params, "what_you_did") ||
        stringParam(params, "whatYouDid") ||
        stringParam(params, "text") ||
        stringParam(params, "note");
      if (quoted) {
        return t(
          "decision.timesheetSummaryQuoted",
          { date: dateText, start, end, duration: durationText, project, activity, text: quoted },
          language,
        );
      }
      return t(
        "decision.timesheetSummary",
        { date: dateText, start, end, duration: durationText, project, activity },
        language,
      );
    }
  }
  return t(line.key as TranslationKey, line.params, language);
}
