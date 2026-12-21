import type { TypedValue } from "../inputs/types.ts";
import {
  type AssistantChip,
  answerReplyMessage,
  askRunMessage,
  chooseFlowMessage,
  noSuchFlowMessage,
  nothingRunningMessage,
  type PostedMessage,
  type StatusSnapshot,
  statusMessage,
  stopCardMessage,
  type TurnFailure,
  turnFailedCardMessage,
} from "./cards.ts";
import {
  INTENT_JSON_SCHEMA,
  type IntentName,
  type IntentProblemField,
  type IntentState,
  type ParsedIntent,
  type ParseFailureReason,
  parseIntentDetail,
  selectInputQuestion,
  selectNoteTarget,
  validateIntent,
} from "./intents.ts";

export const CHAT_TURN_TIMEOUT_MS = 120000;

export type Every = (ms: number, fn: () => void) => () => void;

export type BrainExit = "ok" | "failed" | "quota" | "auth" | "interrupted";

export type BrainLimitWindow = { utilization?: number; resetsAt?: number; status?: string };

export type BrainRateLimit = {
  status: string;
  type?: string;
  utilization?: number;
  resetsAt?: number;
  windows: { five_hour?: BrainLimitWindow; seven_day?: BrainLimitWindow };
};

export type BrainModelUsage = {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type BrainCallInfo = {
  models: BrainModelUsage[];
  turns: number;
  costUsd?: number;
  wallMs: number;
  limits: BrainRateLimit[];
};

export type BrainCall = {
  chatId: string;
  messageId?: string;
  attempt?: number;
  agent: string;
  model: string;
  tools: string[];
  schema: object;
  text: string;
  parts: { text: string; outside: boolean }[];
};

export type BrainCallWithSignal = BrainCall & {
  signal?: AbortSignal;
  onWait?: () => void;
  onAdmitted?: () => void;
  deferSlotRelease?: (release: () => void) => void;
  canCall?: () => boolean;
};

export type BrainResult = {
  exit: BrainExit;
  text: string;
  structured?: unknown;
  call?: BrainCallInfo;
  noCall?: true;
};

export type BrainResponse = string | BrainResult;

export type Brain =
  | { chat(call: BrainCallWithSignal): Promise<BrainResponse> | BrainResponse }
  | ((call: BrainCallWithSignal) => Promise<BrainResponse> | BrainResponse);

export type AttemptUsage = {
  attempt: number;
  exit: BrainExit;
  wallMs: number;
  call?: BrainCallInfo;
};

export type PreparedTurn = {
  call: BrainCall;
  seeFlow?: (
    intent: Extract<ParsedIntent, { intent: "improve_flow" }>,
  ) => { call: BrainCall; hasOutside: boolean } | undefined;
  messageId: string;
  personText: string;
  fromChip: boolean;
  outside: boolean;
  outsideInContext: boolean;
  chatLanguage: string;
  registeredLanguages: readonly string[];
  intentState: IntentState;
  skillDraft?: boolean;
  draftedFlows?: { id: string; name: string }[];
  askedMakeQuestion?: boolean;
  activeFlowCount: number;
  flowNames: readonly string[];
  statusSnapshot: () => StatusSnapshot;
  activeRuns?: () => ActiveRunRef[];
  starterChips: AssistantChip[];
  agentName?: string;
  canCall?: () => boolean;
};

export type TurnOutcome = {
  state: "done" | "failed" | "interrupted";
  attempts: number;
  intent?: IntentName;
  failure?: TurnFailure;
  auditFailure?: TurnFailure;
  until?: string;
  language?: string;
  posted: PostedMessage[];
  inputIntent?: Extract<ParsedIntent, { intent: "run" | "run_chain" | "run_together" | "fill_inputs" }>;
  scheduleIntent?: Extract<ParsedIntent, { intent: "schedule" | "unschedule" }>;
  makeIntent?: Extract<ParsedIntent, { intent: "make_flow" }>;
  skillIntent?: Extract<ParsedIntent, { intent: "make_flow_from_skill" }>;
  improveIntent?: Extract<ParsedIntent, { intent: "improve_flow" }>;
  noteRun?: { runId: string; text: string; outside: boolean };
  directStart?: boolean;
  cancelQuestion?: boolean;
};

export type TurnStartOutcome =
  | { outcome: "started"; startId: string; runId: string; chatId?: string }
  | { outcome: "asked"; startId: string; chatId: string; questionId: string; reused: boolean }
  | { outcome: "needs_confirmation"; startId: string; chatId: string; questionId: string; reused: boolean }
  | {
      outcome: "refused";
      startId: string;
      reason: "permission_off" | "daily_limit" | "flow_deleted" | "agent_cannot_be_limited";
      capabilityRefusal?: { agent: string; permissionTouchIds: string[] };
    };

export type ActiveRunRef = {
  runId: string;
  flowId: string;
  flowName: string;
};

export type TurnStopRun = (runId: string) => { changed: boolean };

export type TurnStartRequest = (
  flowId: string,
  source: "chat" | "flows" | "again" | "schedule" | "after" | "try_next" | "proactive" | "phone" | "tool",
  context: {
    chatId?: string;
    messageId?: string;
    chainId?: string;
    chainIndex?: number;
    afterRunId?: string;
    fromRunId?: string;
    slotAt?: string;
    questionId?: string;
    inputs?: Record<string, TypedValue>;
    listedInputs?: string[];
    outsideInputs?: string[];
    agent?: { agent: string; model: string; choice: "chat" | "main" | "busy_fallback" };
  },
) => TurnStartOutcome;

export type Turn = {
  chatId: string;
  start: () => PreparedTurn | undefined;
  onAttempt?: (attempt: number) => void;
  onWaiting?: () => void;
  onAdmitted?: () => void;
  onAttemptDone?: (usage: AttemptUsage) => void;
  onAbortQueued?: () => void;
  complete: (outcome: TurnOutcome) => void;
};

export type TurnValue = string | number | boolean | null | TurnValue[] | { [key: string]: TurnValue };

function isTurnRecord(turn: unknown): turn is { [key: string]: TurnValue } {
  return typeof turn === "object" && turn !== null && !Array.isArray(turn);
}

export function isRecoverableTurn(turn: unknown): boolean {
  if (!isTurnRecord(turn)) return false;
  return turn.state === "queued" || turn.state === "running";
}

export function interruptTurnRecord(
  turn: TurnValue | undefined,
  endedAt: string,
): { [key: string]: TurnValue } {
  const base = isTurnRecord(turn) ? turn : {};
  return {
    ...base,
    state: "interrupted",
    failure: "interrupted",
    endedAt,
  };
}

export function resetTurnForRetry(
  turn: TurnValue | undefined,
  input: { agent: string; model: string; queuedAt: string },
): { [key: string]: TurnValue } {
  const base = isTurnRecord(turn) ? { ...turn } : {};
  delete base.startedAt;
  delete base.endedAt;
  delete base.failure;
  delete base.intent;
  return {
    ...base,
    state: "queued",
    agent: input.agent,
    model: input.model,
    queuedAt: input.queuedAt,
    attempts: 0,
    outsideInContext: false,
  };
}

const NEGATION_RE = /\b(?:[a-z]+n't|cannot|dont|do\s+not|never|not|stop|cancel|jangan|tidak|bukan|batal)\b/i;
const RUN_PREFIX_RE = /^(?:run|jalankan|mulai)\s+(.+)$/i;

export function isClearRunRequest(text: string, flowNames: readonly string[]): boolean {
  const trimmed = text.trim().replace(/[’‘]/g, "'");
  if (!trimmed || trimmed.includes("?")) return false;
  if (NEGATION_RE.test(trimmed.replace(/[’‘]/g, "'"))) return false;
  const match = RUN_PREFIX_RE.exec(trimmed);
  if (!match) return false;
  const rest = (match[1] ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!rest) return false;
  for (const name of flowNames) {
    const normalized = name.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ").toLowerCase();
    if (!normalized) continue;
    if (rest === normalized) return true;
    if (rest.startsWith(normalized)) {
      const boundary = rest.charAt(normalized.length);
      if (/^[\s.,!]$/.test(boundary)) return true;
    }
  }
  return false;
}

const BLOCKING_CARDS = new Set([
  "plan",
  "ask_run",
  "confirm",
  "schedule",
  "unschedule",
  "stop",
  "repeat_offer",
  "run_offer",
  "decision",
  "draft",
  "change",
]);
const CARD_ANSWER_WORDS = new Set([
  "yes",
  "no",
  "ok",
  "start",
  "confirm",
  "approve",
  "ya",
  "mulai",
  "setuju",
  "tidak",
  "it",
]);
export function isCardAnswerText(text: string): boolean {
  const normalized = text
    .toLowerCase()
    .replace(/hanya\s+kali\s+ini/g, "ya")
    .replace(/[,!.?]/g, " ")
    .replace(/\bi\s+confirm\b/g, "confirm")
    .trim();
  return normalized.length > 0 && normalized.split(/\s+/).every((word) => CARD_ANSWER_WORDS.has(word));
}

export function canDirectStart(input: {
  text: string;
  flowNames: readonly string[];
  targetFlowName: string;
  outsideInContext: boolean;
}): boolean {
  if (input.outsideInContext) return false;
  const target = input.targetFlowName;
  if (!target || !isClearRunRequest(input.text, [target])) return false;
  const text = input.text.toLowerCase().replace(/[’‘]/g, "'");
  const occurrences = [target, ...input.flowNames].flatMap((name) => {
    const normalized = name.toLowerCase().replace(/[’‘]/g, "'");
    if (!normalized) return [];
    const found: { name: string; start: number; end: number }[] = [];
    let start = text.indexOf(normalized);
    while (start !== -1) {
      if (
        !/[\p{L}\p{N}]/u.test(text[start - 1] ?? "") &&
        !/[\p{L}\p{N}]/u.test(text[start + normalized.length] ?? "")
      )
        found.push({ name: normalized, start, end: start + normalized.length });
      start = text.indexOf(normalized, start + 1);
    }
    return found;
  });
  const longest = occurrences.reduce((max, item) => Math.max(max, item.end - item.start), 0);
  const matching = occurrences.filter(
    (item) => item.name === target.toLowerCase().replace(/[’‘]/g, "'") && item.end - item.start === longest,
  );
  return matching.some((match) =>
    occurrences.every((item) => item.start >= match.start && item.end <= match.end),
  );
}

export function agentNeedForState(
  state: string | undefined,
  problemCode?: string,
): "set_up" | "sign_in" | undefined {
  if (problemCode === "too_old") return "set_up";
  if (state === "ready") return undefined;
  if (state === "needs_login" || state === "waiting_login") return "sign_in";
  return "set_up";
}

function extractResetIso(call: BrainCallInfo | undefined): string | undefined {
  const rejected = call?.limits.find((limit) => limit.status === "rejected");
  const seconds =
    rejected?.resetsAt ?? rejected?.windows.five_hour?.resetsAt ?? rejected?.windows.seven_day?.resetsAt;
  if (typeof seconds === "number" && Number.isFinite(seconds)) {
    return new Date(seconds * 1000).toISOString();
  }
  return undefined;
}

type AttemptInvokeResult =
  | { kind: "stopped" }
  | { kind: "interrupted_before_call" }
  | { kind: "no_adapter" }
  | { kind: "spending_limit" }
  | { kind: "timeout" }
  | { kind: "result"; exit: BrainExit; text: string; structured?: unknown; call?: BrainCallInfo };

async function invokeBrainAttempt(
  brain: Brain | undefined,
  call: BrainCall,
  attempt: number,
  deps: {
    now: () => Date;
    every: Every;
    timeoutMs: number;
    isStopped: () => boolean;
    canCall?: () => boolean;
    registerAbort: (controller: AbortController) => () => void;
    onWaiting?: () => void;
    onAdmitted?: () => void;
    onAttempt?: (attempt: number) => void;
    onAttemptDone?: (usage: AttemptUsage) => void;
  },
): Promise<AttemptInvokeResult> {
  if (deps.isStopped()) return { kind: "stopped" };
  if (deps.canCall && !deps.canCall()) return { kind: "interrupted_before_call" };
  if (!brain) return { kind: "no_adapter" };

  deps.onAttempt?.(attempt);

  const controller = new AbortController();
  const unregister = deps.registerAbort(controller);
  let startedAt = deps.now().getTime();
  let waiting = false;
  let timedOut = false;
  let releaseSlot: (() => void) | undefined;
  const cancelWatchdog = deps.every(1000, () => {
    if (!waiting && deps.now().getTime() - startedAt >= deps.timeoutMs) {
      timedOut = true;
      controller.abort();
    }
  });

  try {
    const callWithSignal: BrainCallWithSignal = {
      ...call,
      attempt,
      signal: controller.signal,
      onWait: () => {
        waiting = true;
        deps.onWaiting?.();
      },
      onAdmitted: () => {
        if (waiting) startedAt = deps.now().getTime();
        waiting = false;
        deps.onAdmitted?.();
      },
      deferSlotRelease: (release) => {
        // Publish the usage row before a waiting call can check its budget.
        releaseSlot = release;
      },
      canCall: deps.canCall,
    };
    const raw = typeof brain === "function" ? await brain(callWithSignal) : await brain.chat(callWithSignal);
    if (deps.isStopped()) return { kind: "stopped" };
    const wallMs = Math.max(0, deps.now().getTime() - startedAt);
    if (timedOut) {
      deps.onAttemptDone?.({ attempt, exit: "failed", wallMs });
      return { kind: "timeout" };
    }
    if (controller.signal.aborted) {
      if (typeof raw !== "string" && raw.noCall) return { kind: "interrupted_before_call" };
      deps.onAttemptDone?.({ attempt, exit: "interrupted", wallMs });
      return { kind: "result", exit: "interrupted", text: "" };
    }
    if (typeof raw === "string") {
      deps.onAttemptDone?.({ attempt, exit: "ok", wallMs });
      return { kind: "result", exit: "ok", text: raw };
    }
    if (raw.noCall && deps.canCall && !deps.canCall()) return { kind: "interrupted_before_call" };
    if (raw.noCall) {
      return { kind: "no_adapter" };
    }
    deps.onAttemptDone?.({
      attempt,
      exit: raw.exit,
      wallMs: raw.call?.wallMs ?? wallMs,
      ...(raw.call ? { call: raw.call } : {}),
    });
    return {
      kind: "result",
      exit: raw.exit,
      text: raw.text,
      ...(raw.structured !== undefined ? { structured: raw.structured } : {}),
      ...(raw.call ? { call: raw.call } : {}),
    };
  } catch (error) {
    if (error instanceof Error && ["CostNotReportedError", "SpendingPausedError"].includes(error.name))
      return { kind: "spending_limit" };
    if (error instanceof Error && error.name === "AgentSignedOutError") return { kind: "no_adapter" };
    if (deps.isStopped()) return { kind: "stopped" };
    const wallMs = Math.max(0, deps.now().getTime() - startedAt);
    if (timedOut) {
      deps.onAttemptDone?.({ attempt, exit: "failed", wallMs });
      return { kind: "timeout" };
    }
    if (controller.signal.aborted) {
      deps.onAttemptDone?.({ attempt, exit: "interrupted", wallMs });
      return { kind: "result", exit: "interrupted", text: "" };
    }
    deps.onAttemptDone?.({ attempt, exit: "failed", wallMs });
    return { kind: "result", exit: "failed", text: "" };
  } finally {
    releaseSlot?.();
    cancelWatchdog();
    unregister();
  }
}

function failedOutcome(
  prep: PreparedTurn,
  input: {
    state: "failed" | "interrupted";
    attempts: number;
    failure: TurnFailure;
    until?: string;
    intent?: IntentName;
  },
): TurnOutcome {
  return {
    state: input.state,
    attempts: input.attempts,
    ...(input.intent ? { intent: input.intent } : {}),
    failure: input.failure,
    auditFailure: input.failure,
    ...(input.until ? { until: input.until } : {}),
    posted: [
      turnFailedCardMessage({
        forMessageId: prep.messageId,
        failure: input.failure,
        language: prep.chatLanguage,
        ...(prep.agentName ? { agentName: prep.agentName } : {}),
        ...(input.until ? { until: input.until } : {}),
        chips: prep.starterChips,
      }),
    ],
  };
}

function outcomeForInvokeError(
  prep: PreparedTurn,
  res: Exclude<AttemptInvokeResult, { kind: "result"; exit: "ok" }>,
  priorAttempts: number,
  currentAttempt: number,
): TurnOutcome | undefined {
  if (res.kind === "stopped") return undefined;
  if (res.kind === "interrupted_before_call") {
    return failedOutcome(prep, { state: "interrupted", attempts: priorAttempts, failure: "interrupted" });
  }
  if (res.kind === "spending_limit")
    return failedOutcome(prep, { state: "failed", attempts: priorAttempts, failure: "spending_limit" });
  if (res.kind === "no_adapter") {
    return failedOutcome(prep, { state: "failed", attempts: priorAttempts, failure: "agent_failed" });
  }
  if (res.kind === "timeout") {
    return failedOutcome(prep, { state: "failed", attempts: currentAttempt, failure: "timeout" });
  }
  if (res.exit === "quota") {
    const until = extractResetIso(res.call);
    return failedOutcome(prep, {
      state: "failed",
      attempts: currentAttempt,
      failure: "no_usage",
      ...(until ? { until } : {}),
    });
  }
  if (res.exit === "interrupted") {
    return failedOutcome(prep, {
      state: "interrupted",
      attempts: currentAttempt,
      failure: "interrupted",
    });
  }
  return failedOutcome(prep, { state: "failed", attempts: currentAttempt, failure: "agent_failed" });
}

function retryInstruction(reason: ParseFailureReason, field: IntentProblemField): string {
  if (reason === "invalid_json") {
    return "Your last answer was not valid JSON. Return valid JSON only.";
  }
  if (field === "root") {
    return "Your last answer was not a JSON object. Return valid JSON only matching the schema.";
  }
  return `Your last answer had an invalid \`${field}\` field. Return valid JSON only matching the schema.`;
}

async function runSingleTurn(
  brain: Brain | undefined,
  prep: PreparedTurn,
  deps: {
    now: () => Date;
    every: Every;
    timeoutMs: number;
    isStopped: () => boolean;
    registerAbort: (controller: AbortController) => () => void;
    onWaiting?: () => void;
    onAdmitted?: () => void;
    onAttempt?: (attempt: number) => void;
    onAttemptDone?: (usage: AttemptUsage) => void;
    startRequest?: TurnStartRequest;
    stopRun?: TurnStopRun;
    checkSpending?: (agent: string) => "ok" | "paused" | "no_cost" | Promise<"ok" | "paused" | "no_cost">;
  },
): Promise<TurnOutcome | undefined> {
  // Cancel words are accepted only as the whole typed English or Indonesian message.
  if (
    !prep.outside &&
    selectInputQuestion(prep.intentState.openQuestions) &&
    /^(?:cancel|batal)$/i.test(prep.personText.trim())
  ) {
    return { state: "done", attempts: 0, posted: [], cancelQuestion: true };
  }
  if (
    isCardAnswerText(prep.personText) &&
    prep.intentState.openCards?.some((card) => card.state === "open" && BLOCKING_CARDS.has(card.type))
  ) {
    return {
      state: "done",
      attempts: 0,
      posted: [
        {
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: prep.chatLanguage,
          line: { key: "chat.useTheButtons" },
        },
      ],
    };
  }
  const openDraft = prep.intentState.openCards?.some(
    (card) => card.state === "open" && (card.type === "draft" || card.type === "change"),
  );
  const useButtons = (attempts: number, auditFailure?: TurnFailure): TurnOutcome => ({
    state: "done",
    attempts,
    ...(auditFailure ? { auditFailure } : {}),
    posted: [
      {
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: prep.chatLanguage,
        line: { key: "chat.useTheButtons" },
      },
    ],
  });
  const spendingFailure = async (): Promise<"spending_limit" | "agent_failed" | undefined> => {
    try {
      return ["paused", "no_cost"].includes((await deps.checkSpending?.(prep.call.agent)) ?? "ok")
        ? "spending_limit"
        : undefined;
    } catch (error) {
      if (error instanceof Error && error.name === "AgentSignedOutError") return "agent_failed";
      throw error;
    }
  };
  const initialSpendingFailure = await spendingFailure();
  if (initialSpendingFailure) {
    return failedOutcome(prep, { state: "failed", attempts: 0, failure: initialSpendingFailure });
  }
  const first = await invokeBrainAttempt(brain, prep.call, 1, {
    ...deps,
    canCall: prep.canCall,
  });
  if (first.kind !== "result" || first.exit !== "ok") {
    return outcomeForInvokeError(prep, first, 0, 1);
  }

  let attempts = 1;
  let parsed = parseIntentDetail(first.structured !== undefined ? first.structured : first.text);
  if (
    prep.skillDraft &&
    parsed.ok &&
    (parsed.intent.intent !== "make_flow_from_skill" || !parsed.intent.draft)
  )
    parsed = { ok: false, reason: "shape", field: "draft" };
  const secondQuestion =
    parsed.ok && parsed.intent.intent === "make_flow" && !!parsed.intent.question && prep.askedMakeQuestion;
  const flowCall =
    parsed.ok &&
    parsed.intent.intent === "improve_flow" &&
    parsed.intent.change &&
    validateIntent(prep.intentState, parsed.intent).ok
      ? prep.seeFlow?.(parsed.intent)
      : undefined;
  if (!parsed.ok || secondQuestion || flowCall) {
    const instruction = flowCall
      ? "Use the flow details now in view to answer the person's change request."
      : secondQuestion
        ? "Make a draft now with stated assumptions; do not ask another question."
        : !parsed.ok
          ? retryInstruction(parsed.reason, parsed.field)
          : "";
    const baseCall = flowCall?.call ?? prep.call;
    if (flowCall?.hasOutside && !prep.outsideInContext) prep = { ...prep, outsideInContext: true };
    const retryCall: BrainCall = { ...baseCall, text: `${baseCall.text}\n${instruction}` };
    const retrySpendingFailure = await spendingFailure();
    if (retrySpendingFailure) {
      return failedOutcome(prep, { state: "failed", attempts: 1, failure: retrySpendingFailure });
    }
    const second = await invokeBrainAttempt(brain, retryCall, 2, {
      ...deps,
      canCall: prep.canCall,
    });
    if (second.kind !== "result" || second.exit !== "ok") {
      return outcomeForInvokeError(prep, second, 1, 2);
    }
    attempts = 2;
    parsed = parseIntentDetail(second.structured !== undefined ? second.structured : second.text);
    if (
      prep.skillDraft &&
      parsed.ok &&
      (parsed.intent.intent !== "make_flow_from_skill" || !parsed.intent.draft)
    )
      parsed = { ok: false, reason: "shape", field: "draft" };
    if (
      !parsed.ok ||
      (parsed.intent.intent === "make_flow" && !!parsed.intent.question && prep.askedMakeQuestion)
    ) {
      if (!flowCall && openDraft && !parsed.ok && parsed.reason === "unknown_intent")
        return useButtons(attempts, "not_understood");
      return failedOutcome(prep, { state: "failed", attempts, failure: "not_understood" });
    }
  }

  if (openDraft && /\b(?:save|simpan)\b/i.test(prep.personText)) return useButtons(attempts);

  // Unknown input names are inert data, not a reason to discard valid answers.
  const candidate = parsed.intent;
  if (
    (candidate.intent === "schedule" || candidate.intent === "unschedule") &&
    (candidate.flowIds.length > 1 || (candidate.intent === "schedule" && candidate.multipleSchedules))
  ) {
    return {
      state: "done",
      attempts,
      intent: candidate.intent,
      posted: [
        {
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: prep.chatLanguage,
          line: { key: "chat.oneScheduleAtATime" },
        },
      ],
    };
  }
  if (candidate.intent === "run" || candidate.intent === "run_chain" || candidate.intent === "run_together") {
    for (const target of candidate.flows) {
      const known = new Set(prep.intentState.flows.find((flow) => flow.id === target.flowId)?.inputs ?? []);
      for (const id of Object.keys(target.values)) if (!known.has(id)) delete target.values[id];
    }
  } else if (candidate.intent === "fill_inputs") {
    for (const target of candidate.flows ?? [candidate]) {
      const question = selectInputQuestion(prep.intentState.openQuestions, target.flowId);
      const known = new Set(
        prep.intentState.flows.find((flow) => flow.id === question?.flowId)?.inputs ?? [],
      );
      for (const id of Object.keys(target.values)) if (!known.has(id)) delete target.values[id];
    }
  }
  if (candidate.intent === "run" || candidate.intent === "run_chain" || candidate.intent === "run_together") {
    const refs = [
      ...candidate.flows.map((target) => target.flowId),
      ...(candidate.intent === "run" && candidate.flowName ? [candidate.flowName] : []),
    ];
    const draft = refs
      .map((rawRef) => {
        const ref = rawRef.toLowerCase();
        if (
          prep.intentState.flows.some(
            (flow) =>
              !flow.deleted &&
              !flow.deletedAt &&
              (flow.id.toLowerCase() === ref || flow.name?.toLowerCase() === ref),
          )
        )
          return undefined;
        return prep.draftedFlows?.find(
          (item) => (item.id.length > 0 && item.id.toLowerCase() === ref) || item.name.toLowerCase() === ref,
        );
      })
      .find((item) => item !== undefined);
    if (draft)
      return {
        state: "done",
        attempts,
        intent: candidate.intent,
        posted: [
          {
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: prep.chatLanguage,
            line: { key: "chat.saveFirst", params: { flow: draft.name } },
          },
        ],
      };
  }
  const validated = validateIntent(prep.intentState, candidate);
  if (!validated.ok) {
    if (candidate.intent === "fill_inputs") {
      return {
        state: "done",
        attempts,
        intent: "fill_inputs",
        posted: [
          {
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: prep.chatLanguage,
            line: { key: "chat.needsTheseDetails" },
          },
        ],
      };
    }
    if (validated.reason === "unknown_flow" && prep.activeFlowCount === 0) {
      return {
        state: "failed",
        attempts,
        intent: parsed.intent.intent,
        failure: "not_understood",
        auditFailure: "not_understood",
        posted: [noSuchFlowMessage(prep.chatLanguage)],
      };
    }
    return failedOutcome(prep, {
      state: "failed",
      attempts,
      intent: parsed.intent.intent,
      failure: "not_understood",
    });
  }

  const intent = validated.intent;
  const language =
    !prep.fromChip &&
    !prep.outside &&
    intent.language !== "und" &&
    prep.registeredLanguages.includes(intent.language)
      ? intent.language
      : undefined;
  const effectiveLanguage = language ?? prep.chatLanguage;

  if (intent.intent === "make_flow_from_skill") {
    if (prep.skillDraft && intent.draft)
      return {
        state: "done",
        attempts,
        intent: intent.intent,
        ...(language ? { language } : {}),
        posted: intent.reply ? [answerReplyMessage(intent.reply, true)] : [],
        makeIntent: {
          intent: "make_flow",
          draft: intent.draft,
          reply: intent.reply,
          language: intent.language,
        },
      };
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [],
      skillIntent: intent,
    };
  }
  if (intent.intent === "make_flow") {
    if (intent.question)
      return {
        state: "done",
        attempts,
        intent: intent.intent,
        ...(language ? { language } : {}),
        posted: intent.reply
          ? [
              {
                ...answerReplyMessage(intent.reply, prep.outsideInContext),
                chips: intent.question.chips.map((text, index) => ({
                  kind: "suggestion" as const,
                  index,
                  label: { text },
                })),
              },
            ]
          : [],
      };
    if (intent.draft)
      return {
        state: "done",
        attempts,
        intent: intent.intent,
        ...(language ? { language } : {}),
        posted: [],
        makeIntent: intent,
      };
  }

  if (intent.intent === "improve_flow") {
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      improveIntent: intent,
      posted: [],
    };
  }

  if (intent.intent === "schedule" || intent.intent === "unschedule") {
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      scheduleIntent: intent,
      posted: [],
    };
  }

  if (intent.intent === "status") {
    const snapshot = prep.statusSnapshot();
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [
        statusMessage(snapshot, effectiveLanguage),
        ...(snapshot.results
          ?.filter(
            (result) =>
              intent.flowIds.includes(result.flowId) ||
              (intent.flowName && result.flowName.toLowerCase() === intent.flowName.toLowerCase()),
          )
          .slice(0, 1)
          .map((result) => ({
            role: "flowdriven" as const,
            kind: "line" as const,
            outside: true,
            language: effectiveLanguage,
            line: { key: "chat.lastResult", params: { flow: result.flowName, text: result.text } },
          })) ?? []),
      ],
    };
  }

  if (intent.intent === "stop") {
    const active = prep.activeRuns
      ? prep.activeRuns()
      : prep.statusSnapshot().running.map((run) => ({ ...run, flowId: "" }));
    const named = intent.flowName?.trim().toLowerCase();
    const matched = intent.runIds?.length
      ? active.filter((run) => intent.runIds?.includes(run.runId))
      : intent.flowIds.length > 0
        ? active.filter((run) => intent.flowIds.includes(run.flowId))
        : named
          ? active.filter((run) => run.flowName.toLowerCase().includes(named))
          : active;
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [
        matched.length > 0
          ? stopCardMessage(matched, effectiveLanguage)
          : nothingRunningMessage(effectiveLanguage),
      ],
    };
  }

  if (
    intent.intent === "fill_inputs" ||
    intent.intent === "run_chain" ||
    intent.intent === "run_together" ||
    (intent.intent === "run" && intent.flows.length === 1)
  ) {
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [],
      inputIntent: intent,
      ...(intent.intent === "run" && intent.flows.length === 1 && intent.flows[0]
        ? {
            directStart: canDirectStart({
              text: prep.personText,
              flowNames: prep.flowNames,
              targetFlowName:
                prep.intentState.flows.find((flow) => flow.id === intent.flows[0]?.flowId)?.name ??
                intent.flows[0].flowId,
              outsideInContext: prep.outsideInContext,
            }),
          }
        : {}),
    };
  }
  if (intent.intent === "note_run") {
    const target = selectNoteTarget(prep.intentState.chatRuns);
    if (!target) {
      return failedOutcome(prep, {
        state: "failed",
        attempts,
        intent: intent.intent,
        failure: "not_understood",
      });
    }
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [
        {
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: effectiveLanguage,
          line: {
            key: "chat.noteAdded",
            params: { flow: target.flowName ?? target.flowId ?? target.runId },
          },
        },
      ],
      noteRun: {
        runId: target.runId,
        text: prep.personText,
        outside: prep.outside || prep.outsideInContext,
      },
    };
  }
  if (intent.intent === "answer" && prep.intentState.openQuestions?.some((q) => q.state === "open")) {
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [
        ...(intent.reply.trim().length > 0 ? [answerReplyMessage(intent.reply, prep.outsideInContext)] : []),
        {
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: effectiveLanguage,
          line: { key: "chat.needsTheseDetails" },
        },
      ],
    };
  }

  if (intent.intent === "run") {
    const flows = prep.intentState.flows.filter((flow) => !flow.deleted && !flow.deletedAt);
    const target = intent.flows[0];
    const named = intent.flowName?.toLowerCase();
    const matches = target
      ? flows.filter((flow) => flow.id === target.flowId)
      : flows.filter((flow) => named && (flow.name ?? flow.id).toLowerCase().includes(named));
    const selected = matches[0];
    const posted =
      selected && matches.length === 1
        ? [askRunMessage(selected.id, selected.name ?? selected.id, effectiveLanguage)]
        : [
            ...(matches.length === 0 ? [noSuchFlowMessage(effectiveLanguage)] : []),
            chooseFlowMessage(matches.length ? matches : flows, effectiveLanguage),
          ];
    return { state: "done", attempts, intent: intent.intent, ...(language ? { language } : {}), posted };
  }

  return {
    state: "done",
    attempts,
    intent: intent.intent,
    ...(language ? { language } : {}),
    posted: intent.reply ? [answerReplyMessage(intent.reply, prep.outsideInContext)] : [],
  };
}

export { INTENT_JSON_SCHEMA };

export function createTurns(
  options: {
    brain?: Brain;
    now?: () => Date;
    every?: Every;
    timeoutMs?: number;
    startRequest?: TurnStartRequest;
    stopRun?: TurnStopRun;
    checkSpending?: (agent: string) => "ok" | "paused" | "no_cost" | Promise<"ok" | "paused" | "no_cost">;
  } = {},
) {
  const queues = new Map<string, Turn[]>();
  const running = new Set<string>();
  const waiting = new Set<string>();
  const activeAborts = new Set<AbortController>();
  const chatAborts = new Map<string, AbortController>();
  let stopped = false;
  const now = options.now ?? (() => new Date());
  const every: Every =
    options.every ??
    ((ms, fn) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return () => clearInterval(timer);
    });
  const timeoutMs = options.timeoutMs ?? CHAT_TURN_TIMEOUT_MS;

  async function next(chatId: string): Promise<void> {
    if (stopped || running.has(chatId)) return;
    const turn = queues.get(chatId)?.shift();
    if (!turn) return;
    running.add(chatId);
    let prep: PreparedTurn | undefined;
    let attempts = 0;
    try {
      prep = turn.start();
      if (prep) {
        const outcome = await runSingleTurn(options.brain, prep, {
          now,
          every,
          timeoutMs,
          isStopped: () => stopped,
          registerAbort: (controller) => {
            activeAborts.add(controller);
            chatAborts.set(chatId, controller);
            return () => {
              activeAborts.delete(controller);
              chatAborts.delete(chatId);
            };
          },
          onWaiting: () => {
            waiting.add(chatId);
            turn.onWaiting?.();
          },
          onAdmitted: () => {
            waiting.delete(chatId);
            turn.onAdmitted?.();
          },
          onAttempt: (attempt) => {
            attempts = attempt;
            if (!stopped) turn.onAttempt?.(attempt);
          },
          onAttemptDone: (usage) => {
            if (!stopped) turn.onAttemptDone?.(usage);
          },
          startRequest: options.startRequest,
          stopRun: options.stopRun,
          checkSpending: options.checkSpending,
        });
        if (!stopped && outcome) turn.complete(outcome);
      }
    } catch {
      if (!stopped) {
        try {
          turn.complete(
            prep
              ? failedOutcome(prep, { state: "failed", attempts, failure: "agent_failed" })
              : {
                  state: "failed",
                  attempts,
                  failure: "agent_failed",
                  auditFailure: "agent_failed",
                  posted: [],
                },
          );
        } catch {}
      }
    } finally {
      running.delete(chatId);
      waiting.delete(chatId);
      void next(chatId);
    }
  }

  return {
    stop() {
      stopped = true;
      queues.clear();
      for (const controller of activeAborts) controller.abort();
      activeAborts.clear();
    },
    abortAll() {
      const queued: Turn[] = [];
      for (const list of queues.values()) queued.push(...list);
      queues.clear();
      for (const turn of queued) {
        try {
          turn.onAbortQueued?.();
        } catch {}
      }
      for (const controller of [...activeAborts]) controller.abort();
    },
    cancel(chatId: string) {
      queues.delete(chatId);
      chatAborts.get(chatId)?.abort();
    },
    enqueue(turn: Turn) {
      if (stopped) return;
      const queue = queues.get(turn.chatId) ?? [];
      queue.push(turn);
      queues.set(turn.chatId, queue);
      void next(turn.chatId);
    },
    state(chatId: string) {
      const queued = queues.get(chatId)?.length ?? 0;
      return {
        state: waiting.has(chatId)
          ? ("queued" as const)
          : running.has(chatId)
            ? ("thinking" as const)
            : queued
              ? ("queued" as const)
              : ("idle" as const),
        queued: queued + Number(waiting.has(chatId)),
      };
    },
  };
}
