import type { RunsExportOutput } from "@flowdriven/contracts";
import { t } from "../../i18n/t";
import { fillAnswerLines } from "../chat/answer";
import { drawDecisionLines } from "./decisionLines";

type ExportParts = RunsExportOutput;
type ExportOptions = { zone: string; language: string };

function moment(value: string, zone: string, language: string): string {
  const parts = new Intl.DateTimeFormat(language, {
    timeZone: zone,
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("hour")}:${get("minute")}`;
}

function safe(text: string, language: string): string {
  return text
    .replace(/\r\n|\n|\t/g, " ")
    .replace(
      /\[U\+([0-9A-F]{4,6})\]/g,
      (_match, code: string) => `[U+${code} ${t("text.hiddenCharacter", undefined, language)}]`,
    );
}

function ending(state: ExportParts["state"], language: string): string {
  if (state === "failed") return t("export.failedBeforeFinishing", undefined, language);
  if (state === "blocked") return t("export.stuckBeforeFinishing", undefined, language);
  if (state === "needs_login") return t("export.waitingBeforeFinishing", undefined, language);
  if (state === "interrupted") return t("export.interruptedBeforeFinishing", undefined, language);
  return t("export.stoppedBeforeFinishing", undefined, language);
}

function result(state: ExportParts["state"], language: string): string {
  if (state === "done") return t("export.resultDone", undefined, language);
  if (state === "failed") return t("export.resultFailed", undefined, language);
  if (state === "blocked") return t("export.resultBlocked", undefined, language);
  if (state === "needs_login") return t("export.resultNeedsLogin", undefined, language);
  if (state === "interrupted") return t("export.resultInterrupted", undefined, language);
  return t("export.resultStopped", undefined, language);
}

export function buildExportMarkdown(parts: ExportParts, { zone, language }: ExportOptions): string {
  const lines = [
    `# ${safe(parts.flowName, language)}, ${moment(parts.startedAt, zone, language)}`,
    result(parts.state, language),
  ];
  if (parts.endedAt)
    lines.push(
      `${t("export.ended", undefined, language)}: ${moment(parts.endedAt, zone, language).slice(-5)}`,
    );
  lines.push("## Summary");
  const decisionLines = drawDecisionLines(parts.decisionLines, language).map((line, index) => {
    const title = parts.decisionLines[index]?.params?.title;
    const restored =
      typeof title === "string" && title.endsWith("?")
        ? line.replace(`${title.slice(0, -1)}.`, `${title.slice(0, -1)}?`)
        : line;
    return safe(restored, language);
  });
  if (parts.state === "done") {
    lines.push(
      ...parts.summary.map(
        (part) =>
          `- ${safe(part.text, language)}${part.outside ? ` (${t("text.outsideTag", undefined, language)})` : ""}`,
      ),
    );
  } else {
    lines.push(
      ...parts.steps
        .filter((step) => step.state === "passed")
        .map(
          (step) =>
            `- ${safe(step.title, language)}${step.outside ? ` (${t("text.outsideTag", undefined, language)})` : ""}`,
        ),
    );
  }
  lines.push(...decisionLines);
  if (parts.answer?.lines.length)
    lines.push(
      ...fillAnswerLines(parts.answer.lines, parts.answer.values, { language: parts.language, zone }).map(
        (line) => `- ${safe(line, language)}`,
      ),
    );
  lines.push(parts.state === "done" ? "" : ending(parts.state, language));
  return lines.filter((line, index) => line !== "" || index < lines.length - 1).join("\n");
}
