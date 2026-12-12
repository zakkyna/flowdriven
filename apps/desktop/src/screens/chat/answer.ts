import type { TypedValue } from "@flowdriven/contracts";
import { clockTime, formatDuration, formatNumber, shortDate } from "../../i18n/when";

function resolveValue(values: Record<string, string>, key: string): string | undefined {
  if (Object.hasOwn(values, key)) return values[key];
  if (key.startsWith("outputs.")) {
    const bare = key.slice(8);
    if (Object.hasOwn(values, bare)) return values[bare];
  }
  return undefined;
}

/** Replaces `{key}` placeholders in a single pass and drops lines with unfilled or empty values. */
export function renderAnswer(lines: readonly string[], values: Record<string, string>): string[] {
  const rendered: string[] = [];
  for (const line of lines) {
    let complete = true;
    const filled = line.replace(/\{([^{}]+)\}/g, (match, key: string) => {
      const value = resolveValue(values, key);
      if (typeof value !== "string" || value.length === 0) {
        complete = false;
        return match;
      }
      return value;
    });
    if (complete) rendered.push(filled);
  }
  return rendered;
}

function formatTypedValue(entry: TypedValue, language: string, zone: string): string | undefined {
  switch (entry.type) {
    case "date": {
      if (typeof entry.value !== "string") return undefined;
      const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.value.trim());
      if (dateMatch) {
        const year = Number(dateMatch[1]);
        const month = Number(dateMatch[2]);
        const day = Number(dateMatch[3]);
        return shortDate(new Date(Date.UTC(year, month - 1, day, 12, 0, 0)), language, "UTC");
      }
      const parsed = new Date(entry.value);
      return Number.isFinite(parsed.getTime()) ? shortDate(parsed, language, zone) : undefined;
    }
    case "time": {
      if (typeof entry.value !== "string") return undefined;
      const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(entry.value.trim());
      if (timeMatch) {
        return `${String(Number(timeMatch[1])).padStart(2, "0")}:${timeMatch[2]}`;
      }
      const parsed = new Date(entry.value);
      return Number.isFinite(parsed.getTime()) ? clockTime(parsed, zone) : entry.value || undefined;
    }
    case "duration":
      return typeof entry.value === "number" && Number.isInteger(entry.value) && entry.value >= 0
        ? formatDuration(entry.value, language)
        : undefined;
    case "number":
      return typeof entry.value === "number" && Number.isFinite(entry.value)
        ? formatNumber(entry.value, language)
        : undefined;
    case "bool":
      return typeof entry.value === "boolean" ? String(entry.value) : undefined;
    case "list<text>":
      return Array.isArray(entry.value)
        ? entry.value.filter((item) => item.length > 0).join(", ") || undefined
        : undefined;
    case "secret_ref":
      return undefined;
    case "text":
    case "longtext":
    case "choice":
    case "url":
    case "file":
    case "folder":
      return typeof entry.value === "string" ? entry.value : undefined;
  }
}

/** Formats typed values in the run's language and zone and fills the answer template lines. */
export function fillAnswerLines(
  lines: readonly string[],
  values: Record<string, TypedValue>,
  options: { language: string; zone: string },
): string[] {
  const formatted: Record<string, string> = {};
  for (const [key, entry] of Object.entries(values)) {
    const text = formatTypedValue(entry, options.language, options.zone);
    if (text !== undefined && text.length > 0) {
      formatted[key] = text;
    }
  }
  return renderAnswer(lines, formatted);
}

/** Fills answer lines in the run's language using the default system time zone. */
export function fillAnswer(
  lines: readonly string[],
  values: Record<string, TypedValue>,
  language: string,
): string[] {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return fillAnswerLines(lines, values, { language, zone });
}
