import type { TypedValue } from "@flowdriven/contracts";
import { t } from "../../i18n/t";
import { clockTime, formatDuration, formatNumber, shortDate } from "../../i18n/when";

export function valueWords(
  entry: TypedValue,
  language: string,
  zone: string,
  now: number,
): string | undefined {
  let text: string | undefined;
  switch (entry.type) {
    case "date": {
      if (typeof entry.value !== "string" || !entry.value) break;
      const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.value);
      const date = parts
        ? new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 12))
        : new Date(entry.value);
      if (!Number.isFinite(date.getTime())) break;
      const dateZone = parts ? "UTC" : zone;
      const day = (at: Date, timeZone: string) =>
        new Intl.DateTimeFormat("en-CA", {
          timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(at);
      text =
        day(date, dateZone) === day(new Date(now), zone)
          ? t("time.today", {}, language).toLowerCase()
          : shortDate(date, language, dateZone);
      break;
    }
    case "time": {
      if (typeof entry.value !== "string" || !entry.value) break;
      const match = /^(\d{1,2}):(\d{2})$/.exec(entry.value);
      if (match) text = `${match[1]?.padStart(2, "0")}:${match[2]}`;
      else {
        const date = new Date(entry.value);
        text = Number.isFinite(date.getTime()) ? clockTime(date, zone) : entry.value;
      }
      break;
    }
    case "duration":
      if (typeof entry.value === "number" && Number.isInteger(entry.value) && entry.value >= 0)
        text = formatDuration(entry.value, language);
      break;
    case "number":
      if (typeof entry.value === "number" && Number.isFinite(entry.value))
        text = formatNumber(entry.value, language);
      break;
    case "bool":
      if (typeof entry.value === "boolean")
        text = entry.value ? t("chat.yes", {}, language) : t("chat.no", {}, language);
      break;
    case "list<text>":
      if (Array.isArray(entry.value)) text = entry.value.filter(Boolean).join(", ");
      break;
    case "secret_ref":
      break;
    default:
      if (typeof entry.value === "string") text = entry.value;
  }
  if (!text) return undefined;
  return Array.from(text).length > 80 ? `${Array.from(text).slice(0, 80).join("")}…` : text;
}
