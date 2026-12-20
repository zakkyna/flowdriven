import { Approval, Payload } from "@flowdriven/contracts";
import { FlowManifest } from "@flowdriven/sdk";
import { normalizeDecl } from "../inputs/parse.ts";
import type { ParseInputDecl } from "../inputs/types.ts";
import { canAlwaysAllow } from "../rules/always-allow.ts";
import type { ApprovalRow, RunRow, Store } from "../storage.ts";

function clampParam(value: string, max = 400): string {
  if (value.length <= max) return value;
  let cut = value.slice(0, max);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut;
}

function buildTimesheetSummaryLine(manifest: FlowManifest, run: RunRow) {
  const decls = manifest.inputs as readonly ParseInputDecl[];
  const singleOfType = (type: "date" | "time" | "duration") => {
    const matches = decls.filter((decl) => decl.type === type && run.inputs[decl.id] !== undefined);
    return matches.length === 1 && matches[0] ? run.inputs[matches[0].id] : undefined;
  };
  const date = singleOfType("date");
  const start = singleOfType("time");
  const duration = singleOfType("duration");
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    typeof start !== "string" ||
    !/^\d{1,2}:\d{2}$/.test(start) ||
    typeof duration !== "number" ||
    !Number.isInteger(duration) ||
    duration < 0
  ) {
    return undefined;
  }
  const params: Record<string, string | number> = { date, start, duration };
  for (const id of ["project", "customer", "activity", "did", "what_you_did"] as const) {
    const raw = run.inputs[id];
    if (typeof raw !== "string" || !raw) continue;
    const decl = decls.find((item) => item.id === id);
    const normalized = decl ? normalizeDecl(decl) : undefined;
    const display =
      normalized?.type === "choice"
        ? (normalized.choices?.find((choice) => choice.key === raw)?.label ?? raw)
        : raw;
    params[id === "did" ? "what_you_did" : id] = clampParam(display);
  }
  return { key: "decision.timesheetSummary", params };
}

export function toDecision(row: ApprovalRow, run: RunRow, store: Store): Approval {
  const flow = store.getFlow(run.flowId, run.flowHash);
  if (!flow) throw new Error("Flow not found");
  const manifest = FlowManifest.parse(flow.manifest);
  const step = manifest.steps.flatMap((s) => ("do" in s ? [s] : s.steps)).find((s) => s.id === row.stepId);
  if (!step) throw new Error("Approval step not found");
  let payload: Payload;
  if (row.kind === "ask") {
    if (
      !row.payload ||
      typeof row.payload !== "object" ||
      Array.isArray(row.payload) ||
      !Array.isArray(row.payload.options)
    )
      throw new Error("Invalid choice payload");
    payload = Payload.parse({
      kind: "choice",
      question: row.payload.question,
      options: row.payload.options.map((option) => {
        if (!option || typeof option !== "object" || Array.isArray(option))
          throw new Error("Invalid choice option");
        return { key: option.key, label: option.label };
      }),
      maxPick: row.payload.maxPick,
      approves: row.approves,
    });
  } else {
    const structured = Payload.safeParse(row.payload);
    payload = structured.success ? structured.data : Payload.parse({ kind: "text", text: row.payload });
  }
  const candidate = row.kind === "risky_action" ? buildTimesheetSummaryLine(manifest, run) : undefined;
  const args = row.call?.input;
  const summaryLine =
    candidate &&
    args &&
    typeof args === "object" &&
    !Array.isArray(args) &&
    args.date === candidate.params.date &&
    args.start === candidate.params.start &&
    args.duration === candidate.params.duration
      ? candidate
      : undefined;
  return Approval.parse({
    id: row.id,
    kind: row.kind,
    state: row.state,
    flowId: run.flowId,
    flowName: manifest.name,
    runId: row.runId,
    stepId: row.stepId,
    stepTitle: step.title ?? step.id,
    itemKey: row.itemKey || undefined,
    summary: row.summary,
    summaryLine,
    payload,
    editable: row.kind === "risky_action" && (payload.kind === "email" || payload.kind === "text"),
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    picks: row.picks,
    ...(row.outside === true ? { outside: true } : {}),
    ...(row.alreadyRan === true ? { alreadyRan: true } : {}),
    riskyAction: row.riskyAction,
    effect: row.effect ?? row.riskyAction,
    place: row.place,
    fixedPlace: row.fixedPlace,
    chatId: row.chatId,
    ...(row.similarGroup ? { similarGroup: row.similarGroup } : {}),
    resolvedVia: row.resolvedVia,
    editedSubject: row.editedSubject,
    editedText: row.editedText,
    anotherWayText: row.anotherWayText,
    newTry: row.newTry,
    ruleId: row.ruleId,
    canAlwaysAllow:
      row.kind === "risky_action" &&
      row.state === "pending" &&
      !!row.place &&
      ["account", "folder"].includes(row.place.kind) &&
      canAlwaysAllow({
        effect: row.effect ?? row.riskyAction,
        place: row.outside ? "outside" : row.fixedPlace ? "fixed" : "none",
        caller: "window",
      }),
    ...(row.similarGroup
      ? {
          similarWaiting: store
            .listApprovals({ runId: row.runId, state: "pending" })
            .filter((item) => item.similarGroup === row.similarGroup).length,
        }
      : {}),
    stepWaiting: store
      .listApprovals({ runId: row.runId, state: "pending" })
      .filter((item) => item.stepId === row.stepId && item.id !== row.id).length,
  });
}
