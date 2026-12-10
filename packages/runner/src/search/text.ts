import type { MessageRow } from "../storage.ts";

export const MAX_SEARCH_TEXT = 16_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatResultValue(entry: unknown): string | undefined {
  if (!isRecord(entry) || typeof entry.type !== "string") return undefined;
  if (entry.type !== "text" && entry.type !== "choice") return undefined;
  return typeof entry.value === "string" ? entry.value : undefined;
}

/** Extracts plain searchable text from a stored chat message, or null when not searchable. */
export function searchTextOf(message: Pick<MessageRow, "kind" | "text" | "result">): string | null {
  if (message.kind === "text" || message.kind === "reply") {
    return typeof message.text === "string" ? message.text.slice(0, MAX_SEARCH_TEXT) : null;
  }
  if (message.kind === "result") {
    if (!isRecord(message.result) || !Array.isArray(message.result.lines)) return null;
    const values = isRecord(message.result.values) ? message.result.values : {};
    const lines = message.result.lines.filter((line): line is string => typeof line === "string");
    if (lines.length === 0) return null;
    const filled = lines.map((line) =>
      line.replace(/\{([^{}]+)\}/g, (match, key: string) => {
        const lookup = Object.hasOwn(values, key)
          ? key
          : key.startsWith("outputs.") && Object.hasOwn(values, key.slice(8))
            ? key.slice(8)
            : undefined;
        if (lookup === undefined) return match;
        return formatResultValue(values[lookup]) ?? match;
      }),
    );
    return filled.join("\n").slice(0, MAX_SEARCH_TEXT);
  }
  return null;
}
