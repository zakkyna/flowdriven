import { type FlowManifest, parseManifest } from "@flowdriven/sdk";
import {
  activeTouches,
  agentCapability,
  canRun,
  codexPermissionTouches,
  outsideAtStart,
} from "../agents/capability.ts";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { runsCardMessage, startingLineMessage } from "../assistant/cards.ts";
import type { Engine, StartOptions } from "../engine.ts";
import { EngineError } from "../errors.ts";
import { effectiveLimits } from "../exec/limits.ts";
import { flowState } from "../flow-state.ts";
import { buildAsk } from "../inputs/ask.ts";
import { fillInputs, toRunInputs } from "../inputs/fill.ts";
import { normalizeDecl } from "../inputs/parse.ts";
import { canUseLast } from "../inputs/remember.ts";
import type { ParseInputDecl, TypedValue } from "../inputs/types.ts";
import { codexOfferTouchIdsForFlow, fixedTouchIdsForFlow } from "../service/flows.ts";
import { runLinkage, toRunSummary } from "../service/map-run.ts";
import type { SkillHash } from "../skills/pins.ts";
import type { ChatRow, MessageRow, StartRow, Store, WaitingQuestion } from "../storage.ts";
import { GRACE_MS } from "../triggers/constants.ts";
import { findOpenQuestion, postAlreadyWaiting, touchQuestionChat } from "./proactive.ts";

export type StartSource =
  | "chat"
  | "flows"
  | "again"
  | "schedule"
  | "after"
  | "try_next"
  | "proactive"
  | "phone"
  | "tool";

export type StartOutcome =
  | { outcome: "started"; startId: string; runId: string; chatId?: string }
  | { outcome: "asked"; startId: string; chatId: string; questionId: string; reused: boolean }
  | { outcome: "needs_confirmation"; startId: string; chatId: string; questionId: string; reused: boolean }
  | {
      outcome: "refused";
      startId: string;
      reason: "permission_off" | "daily_limit" | "flow_deleted" | "agent_cannot_be_limited";
      capabilityRefusal?: { agent: string; permissionTouchIds: string[] };
    };

export type StartAgent = {
  agent: string;
  model: string;
  choice: "chat" | "main" | "busy_fallback";
};

export type StartContext = {
  chatId?: string;
  messageId?: string;
  chainId?: string;
  chainIndex?: number;
  afterRunId?: string;
  fromRunId?: string;
  questionId?: string;
  slotAt?: string;
  missedReason?: "too_old" | "clock_changed";
  clockCursorAt?: string;
  inputs?: Record<string, TypedValue>;
  listedInputs?: string[];
  outsideInputs?: string[];
  agent?: StartAgent;
};

export type StartDecisionInput = {
  permission: "on" | "off";
  flowState: "new" | "confirmed" | "changed";
  missingInputs: string[];
  rememberedCovers: boolean;
  rememberedOutside: boolean;
  whenItsTime: "ask" | "last";
};

export type StartDecision =
  | { kind: "refuse"; reason: "permission_off" }
  | { kind: "confirm" }
  | { kind: "ask" }
  | { kind: "start"; useRemembered: boolean };

export type StartRuleDeps = {
  store: Store;
  agentAtLimit?: (agent: string) => boolean;
  skillHash?: SkillHash;
  engine: Engine;
  projectDir: string;
  now: () => Date;
  dayOf: (date: Date) => string;
  newId: (prefix: string) => string;
  languages?: readonly string[];
  zone?: string;
  markChanged?: (topic: "activity" | "runs" | "chats") => void;
  onQuestion?: (question: WaitingQuestion) => void;
  onFlood?: (event: { flowId: string; flowName: string; day: string; cap: number }) => void;
};

export function decideStart(input: StartDecisionInput): StartDecision {
  if (input.permission !== "on") return { kind: "refuse", reason: "permission_off" };
  if (input.flowState !== "confirmed") return { kind: "confirm" };
  if (input.missingInputs.length === 0) return { kind: "start", useRemembered: false };
  if (input.whenItsTime === "last" && input.rememberedCovers && !input.rememberedOutside) {
    return { kind: "start", useRemembered: true };
  }
  return { kind: "ask" };
}

function deriveStartKey(source: StartSource, context: StartContext): string | undefined {
  if (source === "schedule" && context.clockCursorAt) return `clock_changed:${context.clockCursorAt}`;
  if (context.questionId) return `answer:${context.questionId}`;
  if (context.chainId !== undefined && context.chainIndex !== undefined) {
    return `chain:${context.chainId}:${context.chainIndex}`;
  }
  if (source === "after" && context.afterRunId) return `after:${context.afterRunId}`;
  if (source === "schedule" && context.slotAt) return `slot:${context.slotAt}`;
  return undefined;
}

function buildRequest(context: StartContext): StartRow["request"] {
  return {
    ...(context.chatId !== undefined ? { chatId: context.chatId } : {}),
    ...(context.messageId !== undefined ? { messageId: context.messageId } : {}),
    ...(context.chainId !== undefined ? { chainId: context.chainId } : {}),
    ...(context.chainIndex !== undefined ? { chainIndex: context.chainIndex } : {}),
    ...(context.afterRunId !== undefined ? { afterRunId: context.afterRunId } : {}),
    ...(context.fromRunId !== undefined ? { fromRunId: context.fromRunId } : {}),
    ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
  };
}

function toOutcomeFromRow(row: StartRow): StartOutcome {
  switch (row.outcome) {
    case "started":
      return {
        outcome: "started",
        startId: row.id,
        runId: row.runId ?? "",
        ...(row.chatId !== undefined ? { chatId: row.chatId } : {}),
      };
    case "asked":
      return {
        outcome: "asked",
        startId: row.id,
        chatId: row.chatId ?? "",
        questionId: row.questionId ?? "",
        reused: true,
      };
    case "needs_confirmation":
      return {
        outcome: "needs_confirmation",
        startId: row.id,
        chatId: row.chatId ?? "",
        questionId: row.questionId ?? "",
        reused: true,
      };
    default:
      return {
        outcome: "refused",
        startId: row.id,
        ...(row.agent ? { capabilityRefusal: { agent: row.agent.agent, permissionTouchIds: [] } } : {}),
        reason: (row.reason ?? "permission_off") as Extract<StartOutcome, { outcome: "refused" }>["reason"],
      };
  }
}

function slotInfo(at: string, zone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    at,
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

class StartAlreadyClaimed extends Error {
  readonly row: StartRow;
  constructor(row: StartRow) {
    super("Start already claimed");
    this.row = row;
  }
}

function claimStart(store: Store, row: StartRow): void {
  const recorded =
    row.key?.startsWith("answer:") && row.outcome !== "started"
      ? { ...row, key: `${row.key}:attempt:${row.id}` }
      : row;
  const claimed = store.claimStart(recorded);
  if (!claimed.created) throw new StartAlreadyClaimed(claimed.row);
}

function transactionStart(store: Store, fn: () => { outcome: StartOutcome; created: boolean }) {
  try {
    return store.transaction(fn);
  } catch (error) {
    if (!(error instanceof StartAlreadyClaimed)) throw error;
    return { outcome: toOutcomeFromRow(error.row), created: false };
  }
}

function dailyLimit(manifest: FlowManifest): number {
  return effectiveLimits(manifest).dailyRuns;
}

function appLanguageOf(store: Store, languages: readonly string[]): string {
  const value = store.getSetting("language");
  return typeof value === "string" && languages.includes(value) ? value : (languages[0] ?? "en");
}

function resolveMainAgent(store: Store): { agent: string; model: string } {
  const main = store.getSetting("mainAgent");
  if (
    main &&
    typeof main === "object" &&
    !Array.isArray(main) &&
    typeof main.agent === "string" &&
    typeof main.model === "string"
  ) {
    const row = store.getHarnessState(main.agent);
    const listed = row?.state === "ready" ? row.models?.list : undefined;
    const model =
      listed?.length && !listed.some((item) => item.id === main.model)
        ? (listed.find((item) => item.isDefault)?.id ?? listed[0]?.id ?? main.model)
        : main.model;
    return { agent: main.agent, model };
  }
  return { agent: "claude-code", model: "claude-sonnet-5-5" };
}

export function resolveRunAgent(store: Store, source: StartSource, context: StartContext = {}): StartAgent {
  const chat = context.chatId ? store.getChat(context.chatId) : undefined;
  const mainAgent = resolveMainAgent(store);
  const resolvedAgent: StartAgent =
    context.agent ??
    (source === "chat" && chat
      ? { agent: chat.agent, model: chat.model, choice: "chat" }
      : { ...mainAgent, choice: "main" });
  if (
    resolvedAgent.choice === "chat" &&
    chat &&
    chat.agentSource !== "person" &&
    AGENT_CATALOG.find((entry) => entry.id === mainAgent.agent)?.toolFreeChat === false
  ) {
    return { ...mainAgent, choice: "main" };
  }
  return resolvedAgent;
}

function upstreamName(store: Store, id: string): string {
  const parsed = parseManifest(store.getFlow(id)?.manifest);
  return parsed.ok ? parsed.manifest.name : id;
}

export function createStartRule(deps: StartRuleDeps) {
  const { store, engine, projectDir, now, newId } = deps;
  const languages = deps.languages ?? ["en"];
  let manifestTrigger: StartOptions["trigger"];

  function resolveChat(
    source: StartSource,
    context: StartContext,
    flowId: string,
    flowName: string,
    at: string,
  ): ChatRow {
    if ((source === "chat" || context.questionId !== undefined) && context.chatId) {
      const chat = store.getChat(context.chatId);
      if (chat) return chat;
    }
    if (source === "after") {
      if (context.chatId) {
        const chat = store.getChat(context.chatId);
        if (chat) return chat;
      }
      if (context.afterRunId) {
        const afterChatId = store.getRun(context.afterRunId)?.start?.chatId;
        if (afterChatId) {
          const chat = store.getChat(afterChatId);
          if (chat) return chat;
        }
      }
    }
    const language = appLanguageOf(store, languages);
    const main = resolveMainAgent(store);
    const chat: ChatRow = {
      id: newId("chat"),
      title: flowName.slice(0, 200),
      titleSource: "flowdriven",
      createdAt: at,
      updatedAt: at,
      from: "flowdriven",
      language,
      languageSource: "app",
      agent: main.agent,
      model: main.model,
      agentSource: "main_default",
      subject: { kind: "flow", flowId },
    };
    store.putChat(chat);
    return chat;
  }

  function closeStaleOpenQuestion(flowId: string, at: string) {
    const open = store.listQuestions().find((q) => q.flowId === flowId && q.state === "open");
    if (!open) return;
    store.putQuestion({ ...open, state: "closed", updatedAt: at });
    const message = store.getMessage(open.messageId);
    if (message?.card?.state === "open") {
      store.putMessage({ ...message, card: { ...message.card, state: "replaced" } });
    }
  }

  return {
    chainStopped(flowId: string, afterRunId: string): void {
      const at = now().toISOString();
      const flowName = upstreamName(store, flowId);
      const chatId = store.getRun(afterRunId)?.start?.chatId;
      const chat = resolveChat("after", { afterRunId, ...(chatId ? { chatId } : {}) }, flowId, flowName, at);
      store.putMessage({
        id: newId("msg"),
        chatId: chat.id,
        seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
        at,
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: chat.language,
        line: { key: "chat.chainStopped", params: { names: flowName } },
      });
      store.putChat({ ...chat, updatedAt: at });
      deps.markChanged?.("chats");
    },
    withTrigger<T>(trigger: NonNullable<StartOptions["trigger"]>, run: () => T): T {
      const previous = manifestTrigger;
      manifestTrigger = trigger;
      try {
        return run();
      } finally {
        manifestTrigger = previous;
      }
    },
    request(flowId: string, source: StartSource, context: StartContext = {}): StartOutcome {
      let flood: { flowId: string; flowName: string; day: string; cap: number } | undefined;
      let chatTouched = false;
      const trigger = manifestTrigger;
      manifestTrigger = undefined;
      const at = now().toISOString();
      const key =
        flowState(store, flowId, deps.skillHash) !== "confirmed" &&
        context.chainId !== undefined &&
        context.chainIndex !== undefined
          ? `confirm:chain:${context.chainId}:${context.chainIndex}`
          : context.questionId && flowState(store, flowId, deps.skillHash) !== "confirmed"
            ? undefined
            : deriveStartKey(source, context);
      const requestMeta = buildRequest(context);

      const result = transactionStart(store, (): { outcome: StartOutcome; created: boolean } => {
        if (context.afterRunId && !context.questionId) {
          const existing = store
            .listStarts()
            .find(
              (row) =>
                row.flowId === flowId &&
                row.request.afterRunId === context.afterRunId &&
                !(
                  row.outcome === "needs_confirmation" &&
                  row.questionId &&
                  store
                    .listQuestions()
                    .some((question) => question.id === row.questionId && question.state === "closed")
                ),
            );
          if (existing) return { outcome: toOutcomeFromRow(existing), created: false };
        }
        if (key !== undefined) {
          const existing = store.listStarts().find((row) => row.flowId === flowId && row.key === key);
          if (existing) {
            return { outcome: toOutcomeFromRow(existing), created: false };
          }
        }

        if (source === "schedule" && context.missedReason) {
          const reason =
            context.missedReason === "too_old" && store.getSetting("agentPermission") !== "on"
              ? "permission_off"
              : context.missedReason;
          const row: StartRow = {
            id: newId("start"),
            flowId,
            at,
            source,
            outcome: "missed",
            reason,
            ...(key ? { key } : {}),
            ...(context.slotAt ? { slotAt: context.slotAt } : {}),
            request: requestMeta,
          };
          claimStart(store, row);
          store.appendAudit({
            at,
            kind: "start_requested",
            detail: { flowId, source, outcome: "missed", reason, startId: row.id },
          });
          return { outcome: toOutcomeFromRow(row), created: true };
        }

        const fromRun =
          source === "again" && context.fromRunId !== undefined ? store.getRun(context.fromRunId) : undefined;
        if (
          source === "again" &&
          context.fromRunId !== undefined &&
          (!fromRun || fromRun.flowId !== flowId)
        ) {
          throw new EngineError("not_found", "Run not found.");
        }

        const liveFlow = store.listFlows().find((row) => row.id === flowId);
        if (!liveFlow) {
          if (!store.hasFlowId(flowId)) {
            throw new EngineError("not_found", "Flow not found.");
          }
          const startId = newId("start");
          const row: StartRow = {
            id: startId,
            flowId,
            at,
            source,
            outcome: "refused",
            reason: "flow_deleted",
            ...(key !== undefined ? { key } : {}),
            ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
            request: requestMeta,
          };
          claimStart(store, row);
          store.appendAudit({
            at,
            kind: "start_requested",
            detail: {
              flowId,
              source,
              outcome: "refused",
              reason: "flow_deleted",
              startId,
              ...(key !== undefined ? { key } : {}),
            },
          });
          return {
            outcome: { outcome: "refused", startId, reason: "flow_deleted" },
            created: true,
          };
        }

        const manifest = liveFlow.manifest as FlowManifest;
        const flowName = manifest.name ?? flowId;
        const decls = (manifest.inputs ?? []) as readonly ParseInputDecl[];
        const permission = store.getSetting("agentPermission") === "on" ? "on" : "off";
        const state = flowState(store, flowId, deps.skillHash);

        const given: Record<string, unknown> = {};
        const fromRunGivenIds = new Set<string>();
        const contextGivenIds = new Set<string>();
        if (fromRun) {
          for (const [inputId, val] of Object.entries(fromRun.inputs)) {
            const decl = decls.find((d) => d.id === inputId);
            if (decl && decl.type !== "secret_ref" && val !== null) {
              given[inputId] = { type: normalizeDecl(decl).type, value: val };
              fromRunGivenIds.add(inputId);
            }
          }
        }
        for (const id of context.listedInputs ?? []) given[id] = "";
        for (const [id, val] of Object.entries(context.inputs ?? {})) {
          given[id] = val;
          contextGivenIds.add(id);
        }
        const sourceQuestion =
          context.questionId !== undefined
            ? store.listQuestions().find((q) => q.id === context.questionId)
            : undefined;
        const questionOutside = [
          ...(Array.isArray(sourceQuestion?.outsideInputs) ? sourceQuestion.outsideInputs : []),
          ...(Array.isArray(sourceQuestion?.pendingStart.request.outsideInputs)
            ? sourceQuestion.pendingStart.request.outsideInputs.filter(
                (id): id is string => typeof id === "string",
              )
            : []),
        ];
        const effectiveOutsideSet = new Set<string>();
        for (const id of fromRun?.outsideInputs ?? []) {
          if (fromRunGivenIds.has(id) && !contextGivenIds.has(id)) {
            effectiveOutsideSet.add(id);
          }
        }
        for (const id of context.outsideInputs ?? []) {
          effectiveOutsideSet.add(id);
        }
        for (const id of questionOutside) {
          effectiveOutsideSet.add(id);
        }

        const remembered = store.listRemembered(flowId);
        const schedule = store.getSchedule(flowId);
        const whenItsTime = ["schedule", "after", "try_next", "proactive"].includes(source)
          ? (schedule?.whenItsTime ?? "ask")
          : "ask";
        const zone = deps.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        const ctx = {
          now: now(),
          zone,
          ...(context.slotAt ? { slot: new Date(context.slotAt) } : {}),
        };

        const baseFill = fillInputs(decls, {
          given,
          remembered: source === "again" ? [] : remembered,
          ctx,
        });
        const typedGiven: Record<string, TypedValue> = {};
        for (const [id, val] of Object.entries(baseFill.values)) {
          if (val.type === "secret_ref") continue;
          if (fromRunGivenIds.has(id) || contextGivenIds.has(id)) {
            typedGiven[id] = val;
          }
        }
        const questionOutsideInputs = [...effectiveOutsideSet].filter((id) => Object.hasOwn(typedGiven, id));
        const missingInputs = [...baseFill.missing, ...baseFill.invalid.map((e) => e.inputId)];
        const lastRows = remembered.filter((r) => r.kind === "last");
        const lastFill = fillInputs(decls, { given, remembered, last: lastRows, ctx });
        const uncheckedLastFill = fillInputs(decls, {
          given,
          remembered,
          last: lastRows.map((r) => ({ ...r, outside: false })),
          ctx,
        });
        const rememberedCovers =
          uncheckedLastFill.missing.length === 0 && uncheckedLastFill.invalid.length === 0;
        const rememberedOutside = missingInputs.some((id) =>
          lastRows.some((r) => r.inputId === id && r.outside),
        );

        const decision = decideStart({
          permission,
          flowState: state,
          missingInputs,
          rememberedCovers,
          rememberedOutside,
          whenItsTime,
        });

        const startId = newId("start");

        let resolvedAgent = resolveRunAgent(store, source, context);
        const onItsOwn = activeTouches(store.listRules(), flowId);
        const outside = () =>
          outsideAtStart(
            manifest,
            [...effectiveOutsideSet].filter((id) =>
              Object.hasOwn(
                (decision.kind === "start" && decision.useRemembered ? lastFill : baseFill).values,
                id,
              ),
            ),
            trigger,
          );
        const reason =
          decision.kind === "refuse"
            ? decision.reason
            : store
                  .listRuns({ flowId })
                  .filter((run) => deps.dayOf(new Date(run.startedAt)) === deps.dayOf(new Date(at))).length >=
                dailyLimit(manifest)
              ? "daily_limit"
              : state === "confirmed" &&
                  !canRun(agentCapability(resolvedAgent.agent), manifest, onItsOwn, outside()).ok
                ? "agent_cannot_be_limited"
                : undefined;
        if (reason) {
          if (source === "schedule" && !trigger && schedule && reason === "daily_limit") {
            const day = deps.dayOf(new Date(at));
            if (store.increment(`schedule-cap:${flowId}`, day) === 1)
              flood = { flowId, flowName, day, cap: dailyLimit(manifest) };
          }
          const agent = reason === "agent_cannot_be_limited" ? resolvedAgent : undefined;
          const candidates = agent?.agent === "codex" ? codexPermissionTouches(manifest, onItsOwn) : [];
          const fixedTouchIds = candidates.length ? fixedTouchIdsForFlow(store, liveFlow) : undefined;
          const codexOfferTouchIds = candidates.length ? codexOfferTouchIdsForFlow(store, liveFlow) : [];
          const eligibleTouchIds = candidates
            .filter(
              (touch) =>
                !fixedTouchIds ||
                fixedTouchIds.includes(touch.id) ||
                (touch.effect === "local_write" && codexOfferTouchIds.includes(touch.id)),
            )
            .map((touch) => touch.id);
          const permissionTouchIds =
            eligibleTouchIds.length &&
            canRun(agentCapability("codex"), manifest, [...onItsOwn, ...eligibleTouchIds], outside()).ok
              ? eligibleTouchIds
              : undefined;
          const recordedOutcome = source === "schedule" ? "missed" : "refused";
          const row: StartRow = {
            id: startId,
            flowId,
            at,
            source,
            outcome: recordedOutcome,
            reason,
            ...(key !== undefined ? { key } : {}),
            ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
            request: requestMeta,
            ...(agent ? { agent } : {}),
            flowHash: liveFlow.hash,
          };
          claimStart(store, row);
          store.appendAudit({
            at,
            kind: "start_requested",
            detail: {
              flowId,
              source,
              outcome: recordedOutcome,
              reason,
              startId,
              hash: liveFlow.hash,
              ...(key !== undefined ? { key } : {}),
            },
          });
          return {
            outcome: {
              outcome: "refused",
              startId,
              reason,
              ...(agent
                ? { capabilityRefusal: { agent: agent.agent, permissionTouchIds: permissionTouchIds ?? [] } }
                : {}),
            },
            created: true,
          };
        }

        if (
          source !== "chat" &&
          resolvedAgent.choice === "main" &&
          state === "confirmed" &&
          store.getSetting("busyFallback") === true &&
          deps.agentAtLimit?.(resolvedAgent.agent)
        ) {
          const other = AGENT_CATALOG.find(
            (entry) =>
              entry.id !== resolvedAgent.agent &&
              (entry.reportsCost || store.getHarnessState(entry.id)?.billing === "plan") &&
              store.getHarnessState(entry.id)?.state === "ready" &&
              canRun(
                agentCapability(entry.id),
                manifest,
                activeTouches(store.listRules(), flowId),
                outsideAtStart(
                  manifest,
                  [...effectiveOutsideSet].filter((id) =>
                    Object.hasOwn(
                      (decision.kind === "start" && decision.useRemembered ? lastFill : baseFill).values,
                      id,
                    ),
                  ),
                  trigger,
                ),
              ).ok,
          );
          if (other) {
            const models = store.getHarnessState(other.id)?.models?.list;
            const catalogModels = Object.values(other.models).at(-1) ?? [];
            const model =
              models?.find((item) => item.isDefault)?.id ??
              models?.[0]?.id ??
              catalogModels.find((item) => item.isDefault)?.id ??
              catalogModels[0]?.id;
            if (model) resolvedAgent = { agent: other.id, model, choice: "busy_fallback" };
          }
        }

        if (source === "schedule" && context.slotAt && !trigger && schedule && schedule.type !== "after") {
          const active = store
            .listRuns({ flowId })
            .find((run) =>
              ["queued", "checking", "running", "retrying", "waiting_approval"].includes(run.state),
            );
          const question = findOpenQuestion(store, flowId);
          if (active || question) {
            if (question && !active) {
              if (touchQuestionChat(store, question.chatId, at)) chatTouched = true;
            }
            const reason = active ? "still_running" : "question_open";
            const row: StartRow = {
              id: startId,
              flowId,
              at,
              source,
              outcome: "skipped",
              reason,
              ...(key ? { key } : {}),
              slotAt: context.slotAt,
              request: requestMeta,
              ...(active ? { runId: active.id } : {}),
              ...(question && !active
                ? { questionId: question.id, questionAskedAt: question.createdAt }
                : {}),
              flowHash: liveFlow.hash,
            };
            claimStart(store, row);
            store.appendAudit({
              at,
              kind: "start_requested",
              detail: {
                flowId,
                source,
                outcome: "skipped",
                reason,
                startId,
                ...(active ? { runId: active.id } : {}),
              },
            });
            return { outcome: toOutcomeFromRow(row), created: true };
          }
        }

        if (decision.kind === "confirm") {
          const proactive = source !== "chat";
          const thenMode: "start" | "offer" =
            source === "chat" || (context.questionId !== undefined && context.chainId === undefined)
              ? "start"
              : "offer";
          const open = findOpenQuestion(store, flowId);
          if (open && open.kind === "confirm" && open.flowHash === liveFlow.hash) {
            const requestingChatId =
              context.chatId ??
              (source === "after" && context.afterRunId
                ? store.getRun(context.afterRunId)?.start?.chatId
                : undefined);
            if ((source === "chat" || source === "after") && requestingChatId) {
              if (
                postAlreadyWaiting(store, {
                  chatId: requestingChatId,
                  openChatId: open.chatId,
                  flowName,
                  at,
                  newId,
                })
              ) {
                chatTouched = true;
              }
            }
            if (touchQuestionChat(store, open.chatId, at)) chatTouched = true;
            if (proactive && !open.proactive) {
              store.putQuestion({ ...open, proactive: true, updatedAt: at });
            }
            const row: StartRow = {
              id: startId,
              flowId,
              at,
              source,
              outcome: "needs_confirmation",
              ...(key !== undefined ? { key } : {}),
              chatId: open.chatId,
              messageId: open.messageId,
              questionId: open.id,
              ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
              request: requestMeta,
              flowHash: liveFlow.hash,
            };
            claimStart(store, row);
            store.appendAudit({
              at,
              kind: "start_requested",
              detail: {
                flowId,
                source,
                outcome: "needs_confirmation",
                startId,
                chatId: open.chatId,
                questionId: open.id,
                reused: true,
                hash: liveFlow.hash,
                ...(key !== undefined ? { key } : {}),
              },
            });
            return {
              outcome: {
                outcome: "needs_confirmation",
                startId,
                chatId: open.chatId,
                questionId: open.id,
                reused: true,
              },
              created: true,
            };
          }

          const answeredQuestion = open?.id === context.questionId ? open : undefined;
          if (!answeredQuestion) closeStaleOpenQuestion(flowId, at);
          else {
            const old = store.getMessage(answeredQuestion.messageId);
            if (old?.card?.state === "open")
              store.putMessage({ ...old, card: { ...old.card, state: "replaced" } });
          }
          const chat = answeredQuestion
            ? store.getChat(answeredQuestion.chatId)
            : resolveChat(source, context, flowId, flowName, at);
          if (!chat) throw new EngineError("not_found", "Chat not found.");
          const questionId = answeredQuestion?.id ?? newId("question");
          const cardId = newId("msg");
          let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
          const upstream = context.afterRunId ? store.getRun(context.afterRunId) : undefined;
          if (source === "after" && upstream && !context.chatId && !upstream.start?.chatId) {
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: ++seq,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: {
                key: "chat.afterNext",
                params: {
                  first: upstream.flowName ?? upstreamName(store, upstream.flowId),
                  flow: flowName,
                },
              },
            });
          }

          seq += 1;
          store.putMessage({
            id: cardId,
            chatId: chat.id,
            seq,
            at,
            role: "flowdriven",
            kind: "card",
            outside: questionOutsideInputs.length > 0,
            language: chat.language,
            card: {
              type: "confirm",
              state: "open",
              flowId,
              name: flowName,
              hash: liveFlow.hash,
              // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
              then: thenMode,
            } as NonNullable<MessageRow["card"]>,
          });

          if (source === "after" && context.chainId !== undefined) {
            const planMessage = store.getMessage(context.chainId);
            if (planMessage?.card?.type === "plan") {
              store.putMessage({
                ...planMessage,
                card: {
                  ...planMessage.card,
                  stoppedRunId: context.afterRunId ?? context.chainId,
                } as typeof planMessage.card,
              });
            }
            const planCard = planMessage?.card as { type?: string; items?: { name?: string }[] } | undefined;
            const notStartedNames =
              planCard?.type === "plan" && Array.isArray(planCard.items)
                ? planCard.items
                    .slice(context.chainIndex ?? 0)
                    .map((item) => item.name)
                    .filter((name): name is string => typeof name === "string" && name.length > 0)
                    .join(", ")
                : "";
            seq += 1;
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.chainStopped", params: { names: notStartedNames || flowName } },
            });
          }

          store.putChat({ ...chat, updatedAt: at });
          store.putQuestion({
            id: questionId,
            flowId,
            chatId: chat.id,
            messageId: cardId,
            kind: "confirm",
            state: "open",
            createdAt: answeredQuestion?.createdAt ?? at,
            updatedAt: at,
            source,
            proactive,
            flowHash: liveFlow.hash,
            ...(context.slotAt ? { slot: slotInfo(context.slotAt, zone) } : {}),
            given: typedGiven,
            ...(questionOutsideInputs.length ? { outsideInputs: questionOutsideInputs } : {}),
            missing: [],
            pendingStart: {
              startId,
              source,
              ...(context.agent ? { agent: { agent: context.agent.agent, model: context.agent.model } } : {}),
              request: {
                ...requestMeta,
                ...(questionOutsideInputs.length ? { outsideInputs: questionOutsideInputs } : {}),
              },
            },
          });

          const row: StartRow = {
            id: startId,
            flowId,
            at,
            source,
            outcome: "needs_confirmation",
            ...(key !== undefined ? { key } : {}),
            chatId: chat.id,
            messageId: cardId,
            questionId,
            ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
            request: requestMeta,
            flowHash: liveFlow.hash,
          };
          claimStart(store, row);
          store.appendAudit({
            at,
            kind: "start_requested",
            detail: {
              flowId,
              source,
              outcome: "needs_confirmation",
              startId,
              chatId: chat.id,
              questionId,
              reused: false,
              hash: liveFlow.hash,
              ...(key !== undefined ? { key } : {}),
            },
          });
          return {
            outcome: {
              outcome: "needs_confirmation",
              startId,
              chatId: chat.id,
              questionId,
              reused: false,
            },
            created: true,
          };
        }

        if (decision.kind === "ask") {
          const proactive = source !== "chat";
          const open = findOpenQuestion(store, flowId);
          if (open && open.kind === "inputs") {
            const requestingChatId =
              context.chatId ??
              (source === "after" && context.afterRunId
                ? store.getRun(context.afterRunId)?.start?.chatId
                : undefined);
            if ((source === "chat" || source === "after") && requestingChatId) {
              if (
                postAlreadyWaiting(store, {
                  chatId: requestingChatId,
                  openChatId: open.chatId,
                  flowName,
                  at,
                  newId,
                })
              ) {
                chatTouched = true;
              }
            }
            if (touchQuestionChat(store, open.chatId, at)) chatTouched = true;
            if (proactive && !open.proactive) {
              store.putQuestion({ ...open, proactive: true, updatedAt: at });
            }
            const row: StartRow = {
              id: startId,
              flowId,
              at,
              source,
              outcome: "asked",
              ...(key !== undefined ? { key } : {}),
              chatId: open.chatId,
              messageId: open.messageId,
              questionId: open.id,
              ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
              request: requestMeta,
              flowHash: liveFlow.hash,
            };
            claimStart(store, row);
            store.appendAudit({
              at,
              kind: "start_requested",
              detail: {
                flowId,
                source,
                outcome: "asked",
                startId,
                chatId: open.chatId,
                questionId: open.id,
                reused: true,
                hash: liveFlow.hash,
                ...(key !== undefined ? { key } : {}),
              },
            });
            return {
              outcome: {
                outcome: "asked",
                startId,
                chatId: open.chatId,
                questionId: open.id,
                reused: true,
              },
              created: true,
            };
          }

          closeStaleOpenQuestion(flowId, at);
          const chat = resolveChat(source, context, flowId, flowName, at);
          const questionId = newId("question");
          const cardId = newId("msg");
          const askFill = whenItsTime === "last" ? lastFill : baseFill;
          const askMissing = [...askFill.missing, ...askFill.invalid.map((e) => e.inputId)];
          const built = buildAsk({ id: flowId, name: flowName, inputs: decls }, askFill, {
            questionId,
            canUseLast: canUseLast(decls, remembered),
            remembered,
            given: typedGiven,
            outsideInputs: questionOutsideInputs,
          });
          const card =
            built.type === "inputs_ask" && source !== "chat"
              ? { ...built, lead: { key: "chat.needsDetails", params: { flow: flowName } } }
              : built;
          let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
          const upstream = context.afterRunId ? store.getRun(context.afterRunId) : undefined;
          if (source === "after" && upstream && !context.chainId) {
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: ++seq,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: {
                key: "chat.afterNext",
                params: {
                  first: upstream.flowName ?? upstreamName(store, upstream.flowId),
                  flow: flowName,
                },
              },
            });
          }
          if ((source === "schedule" || source === "try_next") && context.slotAt) {
            const slot = slotInfo(context.slotAt, zone);
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: ++seq,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: {
                key:
                  source === "schedule" && Date.parse(at) - Date.parse(context.slotAt) > GRACE_MS
                    ? "chat.dueAt"
                    : "chat.itsTime",
                params: { time: slot.time, flow: flowName },
              },
            });
          }
          store.putMessage({
            id: cardId,
            chatId: chat.id,
            seq: ++seq,
            at,
            role: "flowdriven",
            kind: "card",
            outside: questionOutsideInputs.length > 0,
            language: chat.language,
            card,
            ...(card.type === "form"
              ? { line: { key: "chat.chooseFileDetails" } }
              : {
                  chips: [
                    ...(card.missing.length === 1 && card.missing[0]?.choices?.length
                      ? card.missing[0].choices.map((choice) => choice.label)
                      : [card.missing.flatMap((item) => (item.example ? [item.example] : [])).join(", ")]
                    )
                      .filter((text) => text.length > 0 && text.length <= 200)
                      .map((text, index) => ({ kind: "suggestion", index, label: { text } })),
                    { kind: "act", action: "use_form", label: { key: "chat.useForm" } },
                  ],
                }),
          });
          store.putChat({ ...chat, updatedAt: at });
          store.putQuestion({
            id: questionId,
            flowId,
            chatId: chat.id,
            messageId: cardId,
            kind: "inputs",
            state: "open",
            createdAt: at,
            updatedAt: at,
            source,
            proactive,
            flowHash: liveFlow.hash,
            given: typedGiven,
            ...(questionOutsideInputs.length ? { outsideInputs: questionOutsideInputs } : {}),
            missing: askMissing,
            ...(context.slotAt ? { slot: slotInfo(context.slotAt, zone) } : {}),
            pendingStart: {
              startId,
              source,
              ...(context.agent ? { agent: { agent: context.agent.agent, model: context.agent.model } } : {}),
              request: {
                ...requestMeta,
                ...(questionOutsideInputs.length ? { outsideInputs: questionOutsideInputs } : {}),
              },
            },
          });

          const row: StartRow = {
            id: startId,
            flowId,
            at,
            source,
            outcome: "asked",
            ...(key !== undefined ? { key } : {}),
            chatId: chat.id,
            messageId: cardId,
            questionId,
            ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
            request: requestMeta,
            flowHash: liveFlow.hash,
          };
          claimStart(store, row);
          store.appendAudit({
            at,
            kind: "start_requested",
            detail: {
              flowId,
              source,
              outcome: "asked",
              startId,
              chatId: chat.id,
              questionId,
              reused: false,
              hash: liveFlow.hash,
              ...(key !== undefined ? { key } : {}),
            },
          });
          return {
            outcome: {
              outcome: "asked",
              startId,
              chatId: chat.id,
              questionId,
              reused: false,
            },
            created: true,
          };
        }

        const filled = decision.kind === "start" && decision.useRemembered ? lastFill : baseFill;
        const runInputs = toRunInputs(filled.values);
        const startOutsideInputs = [...effectiveOutsideSet].filter((id) => Object.hasOwn(filled.values, id));

        const needsChat =
          ["schedule", "after", "try_next", "proactive"].includes(source) &&
          !(source === "proactive" && context.chatId) &&
          !(
            source === "after" &&
            (context.chatId || (context.afterRunId && store.getRun(context.afterRunId)?.start?.chatId))
          ) &&
          "result" in manifest &&
          manifest.result?.kind === "chat";
        const afterChatId =
          source === "after" && !context.chainId
            ? (context.chatId ??
              (context.afterRunId ? store.getRun(context.afterRunId)?.start?.chatId : undefined))
            : undefined;
        const startChat = afterChatId
          ? store.getChat(afterChatId)
          : needsChat
            ? resolveChat(source, context, flowId, flowName, at)
            : undefined;
        const chatId = context.chatId ?? startChat?.id;
        const begun = engine.beginStart(flowId, {
          project: projectDir,
          ...(trigger ? { trigger } : {}),
          inputs: runInputs,
          outsideInputs: startOutsideInputs,
          flowName,
          agent: resolvedAgent,
          language: (chatId ? store.getChat(chatId)?.language : undefined) ?? appLanguageOf(store, languages),
          start: {
            source,
            startId,
            ...requestMeta,
            ...(chatId !== undefined ? { chatId } : {}),
            ...(context.questionId !== undefined ? { questionId: context.questionId } : {}),
            ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
          },
        });

        if (startChat) {
          let seq = store.listMessages(startChat.id).at(-1)?.seq ?? 0;
          if (!afterChatId)
            store.putMessage({
              id: newId("msg"),
              chatId: startChat.id,
              seq: ++seq,
              at,
              ...startingLineMessage({
                flowName,
                outside: startOutsideInputs.length > 0,
                language: startChat.language,
              }),
            });
          store.putMessage({
            id: newId("msg"),
            chatId: startChat.id,
            seq: ++seq,
            at,
            ...runsCardMessage({
              mode: "single",
              runs: [
                toRunSummary(
                  begun.run,
                  flowName,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  undefined,
                  runLinkage(begun.run, store),
                ),
              ],
              language: startChat.language,
            }),
          });
        }
        const row: StartRow = {
          id: startId,
          flowId,
          at,
          source,
          outcome: "started",
          ...(key !== undefined ? { key } : {}),
          runId: begun.run.id,
          ...(chatId !== undefined ? { chatId } : {}),
          ...(context.slotAt !== undefined ? { slotAt: context.slotAt } : {}),
          request: requestMeta,
          agent: resolvedAgent,
          flowHash: liveFlow.hash,
        };
        claimStart(store, row);
        store.appendAudit({
          at,
          kind: "start_requested",
          runId: begun.run.id,
          detail: {
            flowId,
            source,
            outcome: "started",
            startId,
            runId: begun.run.id,
            agent: resolvedAgent.agent,
            model: resolvedAgent.model,
            choice: resolvedAgent.choice,
            hash: liveFlow.hash,
            ...(key !== undefined ? { key } : {}),
          },
        });

        return {
          outcome: {
            outcome: "started",
            startId,
            runId: begun.run.id,
            ...(chatId !== undefined ? { chatId } : {}),
          },
          created: true,
        };
      });

      if (result.created) {
        if (flood) {
          try {
            deps.onFlood?.(flood);
          } catch {
            /* Notification is optional. */
          }
        }
        deps.markChanged?.("activity");
        if (result.outcome.outcome === "started") {
          deps.markChanged?.("runs");
          if (result.outcome.chatId) chatTouched = true;
        }
        if (result.outcome.outcome === "asked" || result.outcome.outcome === "needs_confirmation") {
          chatTouched = true;
          if (!result.outcome.reused && source !== "after") {
            const questionId = result.outcome.questionId;
            const question = store.listQuestions().find((q) => q.id === questionId);
            if (question?.proactive) deps.onQuestion?.(question);
          }
        }
        if (chatTouched) deps.markChanged?.("chats");
      }

      return result.outcome;
    },
  };
}
