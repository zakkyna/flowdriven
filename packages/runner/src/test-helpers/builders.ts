import { RunDetail, type StartOutcome } from "@flowdriven/contracts";
import { FlowManifest, InputDeclV12, type Touch } from "@flowdriven/sdk";
import { callGrant, digestCall } from "../connectors/grants.ts";
import { demoFlow } from "../demo/demo-flow.ts";
import { setSchedule } from "../starts/schedules.ts";
import type { ApprovalRow, RuleInput, RuleRow, Store } from "../storage.ts";
import { fillTimesheetInputs } from "./fill-timesheet.ts";

export function scheduleCard(store: Store, chatId: string, id: string, hash: string, at: string) {
  const card = {
    type: "schedule",
    state: "open" as const,
    flowId: "example.fill-timesheet",
    name: "Fill timesheet",
    confirmedHash: hash,
    schedule: { type: "weekdays", time: "17:00", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
  };
  store.putMessage({
    id,
    chatId,
    seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
    at,
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card,
  });
  return card;
}

export function scheduleSet(store: Store, hash: string, at: string) {
  setSchedule(
    { store, now: () => new Date(at) },
    {
      flowId: "example.fill-timesheet",
      hash,
      schedule: { type: "weekdays", time: "17:00" },
      by: "chat_card",
    },
  );
}

export function pendingDecision(
  store: Store,
  options: {
    id: string;
    createdAt: string;
    kind?: ApprovalRow["kind"];
    effect?: ApprovalRow["effect"];
  },
): ApprovalRow {
  const { manifest, files } = demoFlow();
  const flowId = `local.flow-${options.id}`;
  const runId = `run-${options.id}`;
  const hash = `sha256:${"a".repeat(64)}`;
  store.putFlow({
    id: flowId,
    hash,
    version: manifest.version,
    manifest: { ...manifest, id: flowId },
    files,
    registeredAt: options.createdAt,
  });
  store.createRun({
    id: runId,
    flowId,
    flowHash: hash,
    flowVersion: manifest.version,
    state: "waiting_approval",
    project: ".",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: options.createdAt,
  });
  store.upsertStep({
    runId,
    stepId: "alerts",
    itemKey: "",
    state: "waiting_approval",
    attempts: [],
    outputs: {},
    checks: [],
  });
  const kind = options.kind ?? "result_sign_off";
  const effect =
    options.effect ?? (kind === "outside_flow" || kind === "risky_action" ? "change" : undefined);
  const riskyAction =
    effect === "send" || effect === "post" || effect === "pay" || effect === "delete" || effect === "merge"
      ? effect
      : undefined;
  const row: ApprovalRow = {
    id: options.id,
    kind,
    ...(effect ? { effect } : {}),
    ...(riskyAction ? { riskyAction } : {}),
    runId,
    stepId: "alerts",
    itemKey: "",
    summary: "Review",
    payload: "Review",
    approves: [],
    onExpiry: "end",
    createdAt: options.createdAt,
    expiresAt: new Date(Date.parse(options.createdAt) + 86_400_000).toISOString(),
    state: "pending",
  };
  store.createApproval(row);
  return row;
}

export function approvedDecision(store: Store, options: { id: string; createdAt: string }): ApprovalRow {
  const pending = pendingDecision(store, options);
  const chatId = `chat-${options.id}`;
  store.putChat({
    id: chatId,
    title: "Timesheet",
    titleSource: "flowdriven",
    createdAt: options.createdAt,
    updatedAt: options.createdAt,
    from: "flowdriven",
    language: "en",
    languageSource: "app",
    agent: "claude-code",
    model: "default",
    agentSource: "main_default",
  });
  store.updateRun(pending.runId, { start: { source: "chat", chatId } });
  const tool = "log_entry";
  const input = { duration_h: 2 };
  const digest = digestCall(tool, input);
  const row: ApprovalRow = {
    ...pending,
    kind: "risky_action",
    effect: "change",
    state: "approved",
    resolvedAt: options.createdAt,
    resolvedVia: "window",
    chatId,
    call: { tool, input },
    approves: [callGrant("timesheet", tool, digest)],
  };
  store.updateApproval(row.id, row);
  const card = { type: "decision", state: "open" as const, approvalId: row.id };
  store.putMessage({
    id: `message-${options.id}`,
    chatId,
    seq: 1,
    at: options.createdAt,
    role: "flowdriven",
    kind: "card",
    outside: false,
    card,
  });
  store.putCallGrant({
    runId: row.runId,
    stepId: row.stepId,
    itemKey: row.itemKey,
    tool: `timesheet.${tool}`,
    digest,
    kind: "approve",
    createdAt: options.createdAt,
    approvalId: row.id,
  });
  return row;
}

export function standingRule(store: Store, input: Partial<RuleInput> = {}): RuleRow {
  return store.makeRule({
    flowId: "example.fill-timesheet",
    touchId: "log-hours",
    effect: "change",
    place: { kind: "account", value: "timesheet-account", label: "Timesheet" },
    sentence: "Log hours",
    ...input,
  });
}

export function flowWithRules(store: Store, touches: Touch[], extra: Record<string, unknown> = {}) {
  const at = "2026-11-23T00:00:00.000Z";
  const hash = `sha256:${"a".repeat(64)}`;
  const base = demoFlow();
  const manifest = FlowManifest.parse({ ...base.manifest, format: "flowdriven-flow/1.2", touches, ...extra });
  store.putFlow({
    id: manifest.id,
    hash,
    version: manifest.version,
    manifest,
    files: base.files,
    registeredAt: at,
  });
  store.putFlowHead({
    id: manifest.id,
    name: manifest.name,
    summary: manifest.summary,
    headHash: hash,
    createdAt: at,
    updatedAt: at,
    origin: { kind: "chat", chatId: "chat-1", draftId: "draft-1" },
  });
  return { manifest, hash };
}

export function seedSampleFlow(
  store: Store,
  id: "example.fill-timesheet" | "example.build-apk" | "example.file-report",
) {
  const extra =
    id === "example.fill-timesheet"
      ? { id, name: "Fill timesheet", inputs: fillTimesheetInputs, result: { kind: "chat" as const } }
      : id === "example.file-report"
        ? {
            id,
            name: "File report",
            inputs: [
              InputDeclV12.parse({
                id: "report",
                type: "file",
                label: "Invoice file",
                required: true,
                remember: false,
              }),
            ],
          }
        : { id, name: "Build APK" };
  const { manifest, hash } = flowWithRules(store, [], extra);
  const at = "2026-11-23T00:00:00.000Z";
  store.confirmFlow({
    confirmation: {
      flowId: id,
      hash,
      at,
      by: "confirm_dialog",
      onItsOwn: [],
      pins: { skills: {}, folders: {} },
    },
    rules: [],
  });
  return { manifest, hash };
}

export async function confirmAndStart(
  service: { call(name: string, input: unknown): Promise<unknown> },
  store: Store,
  flowId: string,
  options: { hash?: string; pins?: Record<string, string>; onItsOwn?: string[] } = {},
) {
  store.putSetting("agentPermission", "on");
  const hash = options.hash ?? store.getFlowHead(flowId)?.headHash ?? store.getFlow(flowId)?.hash;
  if (!hash) throw new Error(`Missing hash for ${flowId}`);
  await service.call("flows.confirm", {
    flowId,
    hash,
    onItsOwn: options.onItsOwn ?? [],
    ...(options.pins ? { pins: options.pins } : {}),
  });
  const started = (await service.call("flows.start", { flowId, source: "flows" })) as StartOutcome;
  if (started.outcome !== "started") {
    throw new Error(`Expected started outcome for ${flowId}, got ${started.outcome}`);
  }
  return RunDetail.parse(await service.call("runs.status", { runId: started.runId }));
}

export function savedSkillFlow(store: Store, skillHash: string) {
  const flow = flowWithRules(store, [], {
    id: "example.check-timesheet",
    name: "Check timesheet",
    inputs: [],
    requirements: [
      { id: "timesheet-skill", type: "skill", ref: "claude-code:timesheet-skill", required: true },
    ],
    steps: [
      {
        id: "work",
        do: "worker",
        instructions: "Work.",
        checks: [{ type: "contains", pattern: "done" }],
        uses: ["timesheet-skill"],
      },
    ],
  });
  const head = store.getFlowHead(flow.manifest.id);
  if (!head) throw new Error("Missing flow head");
  store.putFlowHead({
    ...head,
    origin: { kind: "skill", chatId: "chat-1", draftId: "draft-1", skillId: "claude-code:timesheet-skill" },
  });
  store.putConfirmation({
    flowId: flow.manifest.id,
    hash: flow.hash,
    at: "2026-11-23T00:00:00.000Z",
    by: "save_flow",
    onItsOwn: [],
    pins: { skills: { "timesheet-skill": skillHash }, folders: {} },
    chatId: "chat-1",
    draftId: "draft-1",
  });
  return flow;
}
