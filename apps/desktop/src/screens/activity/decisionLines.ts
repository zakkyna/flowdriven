import type { Line } from "@flowdriven/contracts";
import { type TranslationKey, t } from "../../i18n/t";

function trimTitleEnd(title: string): string {
  return title.trimEnd().replace(/[?.]+$/, "");
}

/** Draws a single decision or report Line in the chosen language without doubled trailing punctuation. */
export function drawDecisionLine(line: Line, lang = "en"): string {
  const params =
    line.params && typeof line.params.title === "string"
      ? { ...line.params, title: trimTitleEnd(line.params.title) }
      : line.params;
  return t(line.key as TranslationKey, params, lang);
}

/** Draws a list of decision Lines in order in the chosen language. */
export function drawDecisionLines(lines: readonly Line[], lang = "en"): string[] {
  return lines.map((line) => drawDecisionLine(line, lang));
}
