import type { RunsExportOutput } from "@flowdriven/contracts";
import { buildExportMarkdown } from "./export-markdown";

export function buildReportMarkdown(parts: RunsExportOutput, language: string, zone: string): string {
  return buildExportMarkdown(parts, { zone, language });
}
