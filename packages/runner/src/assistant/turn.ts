import {
  type AssistantChip,
  answerReplyMessage,
  noSuchFlowMessage,
  type PostedMessage,
  type StatusSnapshot,
  statusMessage,
  type TurnFailure,
  turnFailedCardMessage,
} from "./cards.ts";
import {
  INTENT_JSON_SCHEMA,
  type IntentName,
  type IntentState,
  parseIntent,
  validateIntent,
} from "./intents.ts";

export type BrainCall = {
  chatId: string;
  agent: string;
  model: string;
  tools: string[];
  schema: object;
  text: string;
  parts: { text: string; outside: boolean }[];
};
export type Brain = { chat(call: BrainCall): Promise<string> | string };

export type PreparedTurn = {
  call: BrainCall;
  messageId: string;
  personText: string;
  fromChip: boolean;
  outsideInContext: boolean;
  chatLanguage: string;
  registeredLanguages: readonly string[];
  intentState: IntentState;
  activeFlowCount: number;
  flowNames: readonly string[];
  statusSnapshot: StatusSnapshot;
  starterChips: AssistantChip[];
};

export type TurnOutcome = {
  state: "done" | "failed";
  attempts: number;
  intent?: IntentName;
  failure?: TurnFailure;
  auditFailure?: TurnFailure;
  language?: string;
  posted: PostedMessage[];
};

export type Turn = {
  chatId: string;
  start: () => PreparedTurn | undefined;
  onAttempt?: (attempt: number) => void;
  complete: (outcome: TurnOutcome) => void;
};

const NEGATION_RE = /\b(?:don't|dont|do\s+not|never|not|stop|cancel|jangan|tidak|bukan|batal)\b/i;
const RUN_PREFIX_RE = /^(?:run|jalankan|mulai)\s+(.+)$/i;

export function isClearRunRequest(text: string, flowNames: readonly string[]): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("?")) return false;
  if (NEGATION_RE.test(trimmed)) return false;
  const match = RUN_PREFIX_RE.exec(trimmed);
  if (!match) return false;
  const rest = (match[1] ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!rest) return false;
  for (const name of flowNames) {
    const normalized = name.trim().replace(/\s+/g, " ").toLowerCase();
    if (!normalized) continue;
    if (rest === normalized) return true;
    if (rest.startsWith(normalized)) {
      const boundary = rest.charAt(normalized.length);
      if (/^[\s.,!]$/.test(boundary)) return true;
    }
  }
  return false;
}

export function canDirectStart(input: {
  text: string;
  flowNames: readonly string[];
  outsideInContext: boolean;
}): boolean {
  if (input.outsideInContext) return false;
  return isClearRunRequest(input.text, input.flowNames);
}

async function runSingleTurn(
  brain: Brain | undefined,
  prep: PreparedTurn,
  onAttempt?: (attempt: number) => void,
): Promise<TurnOutcome> {
  if (!brain) {
    return {
      state: "failed",
      attempts: 1,
      failure: "agent_failed",
      auditFailure: "agent_failed",
      posted: [
        turnFailedCardMessage({
          forMessageId: prep.messageId,
          failure: "agent_failed",
          language: prep.chatLanguage,
          chips: prep.starterChips,
        }),
      ],
    };
  }

  let attempts = 1;
  let raw: string | undefined;
  try {
    raw = await brain.chat(prep.call);
  } catch {
    return {
      state: "failed",
      attempts,
      failure: "agent_failed",
      auditFailure: "agent_failed",
      posted: [
        turnFailedCardMessage({
          forMessageId: prep.messageId,
          failure: "agent_failed",
          language: prep.chatLanguage,
          chips: prep.starterChips,
        }),
      ],
    };
  }

  let parsed = parseIntent(raw);
  if (!parsed.ok) {
    attempts = 2;
    onAttempt?.(2);
    try {
      raw = await brain.chat(prep.call);
    } catch {
      return {
        state: "failed",
        attempts,
        failure: "agent_failed",
        auditFailure: "agent_failed",
        posted: [
          turnFailedCardMessage({
            forMessageId: prep.messageId,
            failure: "agent_failed",
            language: prep.chatLanguage,
            chips: prep.starterChips,
          }),
        ],
      };
    }
    parsed = parseIntent(raw);
    if (!parsed.ok) {
      return {
        state: "failed",
        attempts,
        failure: "not_understood",
        auditFailure: "not_understood",
        posted: [
          turnFailedCardMessage({
            forMessageId: prep.messageId,
            failure: "not_understood",
            language: prep.chatLanguage,
            chips: prep.starterChips,
          }),
        ],
      };
    }
  }

  const validated = validateIntent(prep.intentState, parsed.intent);
  if (!validated.ok) {
    const posted =
      validated.reason === "unknown_flow" && prep.activeFlowCount === 0
        ? [noSuchFlowMessage(prep.chatLanguage)]
        : [
            turnFailedCardMessage({
              forMessageId: prep.messageId,
              failure: "not_understood",
              language: prep.chatLanguage,
              chips: prep.starterChips,
            }),
          ];
    return {
      state: "failed",
      attempts,
      intent: parsed.intent.intent,
      failure: "not_understood",
      auditFailure: "not_understood",
      posted,
    };
  }

  const intent = validated.intent;
  const language =
    !prep.fromChip && intent.language !== "und" && prep.registeredLanguages.includes(intent.language)
      ? intent.language
      : undefined;
  const effectiveLanguage = language ?? prep.chatLanguage;

  if (intent.intent === "status") {
    return {
      state: "done",
      attempts,
      intent: intent.intent,
      ...(language ? { language } : {}),
      posted: [statusMessage(prep.statusSnapshot, effectiveLanguage)],
    };
  }

  if (intent.intent === "run") {
    canDirectStart({
      text: prep.personText,
      flowNames: prep.flowNames,
      outsideInContext: prep.outsideInContext,
    });
  }

  return {
    state: "done",
    attempts,
    intent: intent.intent,
    ...(language ? { language } : {}),
    posted: [answerReplyMessage(intent.reply, prep.outsideInContext)],
  };
}

export { INTENT_JSON_SCHEMA };

export function createTurns(brain?: Brain) {
  const queues = new Map<string, Turn[]>();
  const running = new Set<string>();
  let stopped = false;
  async function next(chatId: string): Promise<void> {
    if (stopped || running.has(chatId)) return;
    const turn = queues.get(chatId)?.shift();
    if (!turn) return;
    running.add(chatId);
    const prep = turn.start();
    if (prep) {
      const outcome = await runSingleTurn(brain, prep, (attempt) => {
        if (!stopped) turn.onAttempt?.(attempt);
      });
      if (!stopped) turn.complete(outcome);
    }
    running.delete(chatId);
    void next(chatId);
  }
  return {
    stop() {
      stopped = true;
      queues.clear();
    },
    enqueue(turn: Turn) {
      const queue = queues.get(turn.chatId) ?? [];
      queue.push(turn);
      queues.set(turn.chatId, queue);
      void next(turn.chatId);
    },
    state(chatId: string) {
      const queued = queues.get(chatId)?.length ?? 0;
      return {
        state: running.has(chatId) ? ("thinking" as const) : queued ? ("queued" as const) : ("idle" as const),
        queued,
      };
    },
  };
}
