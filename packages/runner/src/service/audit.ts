import { AuditRecord, type OperationInput } from "@flowdriven/contracts";
import { FlowManifest } from "@flowdriven/sdk";
import type { Store } from "../storage.ts";

function detailOf(value: unknown): Record<string, string | number | boolean | null | string[]> {
  const result: Record<string, string | number | boolean | null | string[]> = {};
  const visit = (value: unknown, key: string) => {
    if (
      /^(?:message|text|body|prompt|payload|input|output|path|address|value)$/i.test(
        key.split(".").at(-1) ?? "",
      )
    )
      return;
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    )
      result[key] = value;
    else if (Array.isArray(value)) {
      if (value.every((item) => typeof item === "string")) result[key] = value;
    } else if (typeof value === "object")
      for (const [part, child] of Object.entries(value)) visit(child, key ? `${key}.${part}` : part);
  };
  if (value && typeof value === "object" && !Array.isArray(value)) visit(value, "");
  return result;
}
export function createAuditHandler(store: Store) {
  return (input: OperationInput<"audit.list">) =>
    store.listAuditRecords(input).map((row) => {
      if (row.kind === "start_requested") {
        const detail = row.detail as Record<string, unknown>;
        const flowId = typeof detail.flowId === "string" ? detail.flowId : undefined;
        const startId = typeof detail.startId === "string" ? detail.startId : undefined;
        const start = startId ? store.listStarts().find((item) => item.id === startId) : undefined;
        const flow = flowId ? FlowManifest.safeParse(store.getFlow(flowId)?.manifest) : undefined;
        return AuditRecord.parse({
          ...row,
          detail: {
            ...(typeof detail.source === "string" ? { source: detail.source } : {}),
            ...(typeof detail.outcome === "string" ? { outcome: detail.outcome } : {}),
            ...(typeof detail.reason === "string" ? { reason: detail.reason } : {}),
            ...(flow?.success ? { flowName: flow.data.name } : {}),
            ...(detail.source === "schedule" && start?.slotAt ? { slotAt: start.slotAt } : {}),
          },
        });
      }
      if (row.kind === "run_stopped" || row.kind === "run_resumed") {
        const detail = row.detail as Record<string, unknown>;
        return AuditRecord.parse({
          ...row,
          detail: {
            ...(typeof detail.outcome === "string" ? { outcome: detail.outcome } : {}),
            ...(typeof detail.by === "string" ? { by: detail.by } : {}),
          },
        });
      }
      const detail = detailOf(row.detail);
      if (["rule_used", "decision_made", "call_held"].includes(row.kind)) {
        delete detail.title;
        const run = row.runId ? store.getRun(row.runId) : undefined;
        const approval =
          typeof detail.approvalId === "string" ? store.getApproval(detail.approvalId) : undefined;
        const touchId = typeof detail.touchId === "string" ? detail.touchId : approval?.touchId;
        const flow = run
          ? FlowManifest.safeParse(store.getFlow(run.flowId, run.flowHash)?.manifest)
          : undefined;
        const touch =
          flow?.success && "touches" in flow.data
            ? flow.data.touches?.find((item) => item.id === touchId)
            : undefined;
        const tool = approval?.call?.tool ?? detail.tool;
        if (touch) detail.title = touch.sentence;
        else if (typeof tool === "string" && /^[\p{L}\p{N}_.-]{1,120}$/u.test(tool)) detail.title = tool;
      }
      if (
        [
          "command_run",
          "grant_used",
          "connector_call",
          "page_read",
          "page_withheld",
          "tool_calls",
          "tool_unchecked",
          "connector_withheld",
        ].includes(row.kind)
      ) {
        const label = detail["place.label"];
        for (const key of Object.keys(detail)) {
          if (key === "place" || key.startsWith("place.") || key.split(".").at(-1) === "sentence")
            delete detail[key];
        }
        if (typeof label === "string" && /^[\p{L}\p{N} _-]{1,100}$/u.test(label)) detail.place = label;
      }
      return AuditRecord.parse({ ...row, detail });
    });
}
