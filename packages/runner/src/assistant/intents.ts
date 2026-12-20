import type { Draft, FlowChange } from "./cards.ts";

const INTENT_TEXT_MAX = 4000;
export const INTENTS = [
  "answer",
  "run",
  "run_together",
  "run_chain",
  "stop",
  "status",
  "schedule",
  "unschedule",
  "make_flow",
  "make_flow_from_skill",
  "improve_flow",
  "fill_inputs",
  "note_run",
] as const;

export type IntentName = (typeof INTENTS)[number];

export type FlowTarget = {
  flowId: string;
  values: Record<string, string>;
};

export type ScheduleDraft = {
  type: "daily" | "weekdays" | "weekly" | "after";
  time?: string;
  day?: string;
  afterFlowId?: string;
  whenItsTime?: "ask" | "last";
};

export type ParsedIntent =
  | { intent: "answer"; reply: string; language: string }
  | {
      intent: "run";
      flows: FlowTarget[];
      flowIds: string[];
      values: Record<string, Record<string, string>>;
      flowName?: string;
      reply: string;
      language: string;
    }
  | {
      intent: "run_together" | "run_chain";
      flows: FlowTarget[];
      flowIds: string[];
      values: Record<string, Record<string, string>>;
      reply: string;
      language: string;
    }
  | {
      intent: "stop";
      flows: FlowTarget[];
      flowIds: string[];
      flowName?: string;
      runIds?: string[];
      reply: string;
      language: string;
    }
  | {
      intent: "status";
      flows: FlowTarget[];
      flowIds: string[];
      flowName?: string;
      reply: string;
      language: string;
    }
  | {
      intent: "schedule";
      flows: FlowTarget[];
      flowIds: string[];
      flowName?: string;
      schedule?: ScheduleDraft;
      multipleSchedules?: boolean;
      reply: string;
      language: string;
    }
  | {
      intent: "unschedule";
      flows: FlowTarget[];
      flowIds: string[];
      flowName?: string;
      reply: string;
      language: string;
    }
  | {
      intent: "make_flow";
      description?: string;
      question?: { text: string; chips: string[] };
      draft?: Draft;
      reply: string;
      language: string;
    }
  | {
      intent: "make_flow_from_skill";
      skillId?: string;
      skillName?: string;
      description?: string;
      draft?: Draft;
      reply: string;
      language: string;
    }
  | {
      intent: "improve_flow";
      flows: FlowTarget[];
      flowIds: string[];
      flowName?: string;
      change?: FlowChange;
      cannot?: { reason: string };
      reply: string;
      language: string;
    }
  | {
      intent: "fill_inputs";
      flows?: FlowTarget[];
      flowId?: string;
      values: Record<string, string>;
      useLast?: boolean;
      cancel?: boolean;
      reply: string;
      language: string;
    }
  | {
      intent: "note_run";
      runId?: string;
      text?: string;
      reply: string;
      language: string;
    };

export type ParseFailureReason = "invalid_json" | "unknown_intent" | "shape";
export type IntentProblemField =
  | "json"
  | "root"
  | "intent"
  | "reply"
  | "language"
  | "flowId"
  | "flowIds"
  | "flows"
  | "flowName"
  | "values"
  | "useLast"
  | "cancel"
  | "runId"
  | "runIds"
  | "text"
  | "schedule"
  | "description"
  | "question"
  | "change"
  | "skillId"
  | "skillName"
  | "draft";

export type ValidateFailureReason =
  | ParseFailureReason
  | "unknown_flow"
  | "duplicate_flow"
  | "too_few_flows"
  | "too_many_flows"
  | "unknown_input"
  | "no_active_run";

export type ParseIntentResult =
  | { ok: true; intent: ParsedIntent }
  | { ok: false; reason: ParseFailureReason };

export type ParseIntentDetailResult =
  | { ok: true; intent: ParsedIntent }
  | { ok: false; reason: ParseFailureReason; field: IntentProblemField };

export type ValidateIntentResult =
  | { ok: true; intent: ParsedIntent }
  | { ok: false; reason: ValidateFailureReason };

export type IntentFlowState = {
  id: string;
  name?: string;
  inputs?: readonly string[];
  state?: "new" | "confirmed" | "changed";
  deleted?: boolean;
  deletedAt?: string;
};

export type IntentQuestionState = {
  id: string;
  flowId: string;
  state: string;
  kind?: "inputs" | "confirm";
};

export function selectInputQuestion<T extends IntentQuestionState>(
  questions: readonly T[] | undefined,
  flowId?: string,
): T | undefined {
  const open = (questions ?? []).filter((q) => q.state === "open" && q.kind !== "confirm");
  if (flowId) return open.find((q) => q.flowId === flowId);
  return open.length === 1 ? open[0] : undefined;
}

export type IntentOpenCardState = {
  type: string;
  state: string;
  flowId?: string;
};

export type NoteTargetRun = {
  runId: string;
  flowId?: string;
  flowName?: string;
  state: string;
  startedAt: string;
};

export type IntentState = {
  flows: readonly IntentFlowState[];
  agent?: string;
  activeRunIds?: readonly string[];
  chatRuns?: readonly NoteTargetRun[];
  openQuestions?: readonly IntentQuestionState[];
  openCards?: readonly IntentOpenCardState[];
};

const RUNNING_NOTE_STATES = new Set(["running", "retrying", "checking"]);
const WAITING_NOTE_STATES = new Set(["waiting_approval"]);
const QUEUED_NOTE_STATES = new Set(["queued"]);

export function isNoteEligibleState(state: string): boolean {
  return RUNNING_NOTE_STATES.has(state) || WAITING_NOTE_STATES.has(state) || QUEUED_NOTE_STATES.has(state);
}

export function selectNoteTarget(runs: readonly NoteTargetRun[] | undefined): NoteTargetRun | undefined {
  if (!runs?.length) return undefined;
  const pickNewest = (subset: readonly NoteTargetRun[]) => {
    let best: NoteTargetRun | undefined;
    for (const run of subset) {
      if (!best || run.startedAt >= best.startedAt) best = run;
    }
    return best;
  };
  return (
    pickNewest(runs.filter((run) => RUNNING_NOTE_STATES.has(run.state))) ??
    pickNewest(runs.filter((run) => WAITING_NOTE_STATES.has(run.state))) ??
    pickNewest(runs.filter((run) => QUEUED_NOTE_STATES.has(run.state)))
  );
}

export const INTENT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "language"],
  properties: {
    intent: { type: "string", enum: [...INTENTS] },
    reply: { type: "string", maxLength: 4000 },
    language: { type: "string", pattern: "^[a-z]{2,3}(?:-[A-Z]{2})?$" },
    flowId: { type: "string", minLength: 1, maxLength: 100 },
    flowIds: { type: "array", items: { type: "string", minLength: 1, maxLength: 100 } },
    flows: {
      type: "array",
      items: {
        anyOf: [
          { type: "string", minLength: 1, maxLength: 100 },
          {
            type: "object",
            additionalProperties: false,
            required: ["flowId"],
            properties: {
              flowId: { type: "string", minLength: 1, maxLength: 100 },
              values: { type: "object", additionalProperties: { type: "string" } },
            },
          },
        ],
      },
    },
    flowName: { type: "string", minLength: 1, maxLength: 200 },
    values: { type: "object" },
    useLast: { type: "boolean" },
    cancel: { type: "boolean" },
    runId: { type: "string", minLength: 1, maxLength: 100 },
    runIds: { type: "array", items: { type: "string", minLength: 1, maxLength: 100 } },
    text: { type: "string", maxLength: 16000 },
    schedule: {
      type: "object",
      additionalProperties: false,
      required: ["type"],
      properties: {
        type: { type: "string", enum: ["daily", "weekdays", "weekly", "after"] },
        time: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
        day: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
        afterFlowId: { type: "string", minLength: 1, maxLength: 100 },
        whenItsTime: { type: "string", enum: ["ask", "last"] },
      },
    },
    schedules: { type: "array", items: { type: "object" } },
    description: { type: "string", maxLength: 4000 },
    question: {
      type: "object",
      additionalProperties: false,
      required: ["text", "chips"],
      properties: {
        text: { type: "string", maxLength: 4000 },
        chips: { type: "array", items: { type: "string" } },
      },
    },
    flow: { type: "string", minLength: 1, maxLength: 200 },
    cannot: {
      type: "object",
      additionalProperties: false,
      required: ["reason"],
      properties: { reason: { type: "string", maxLength: 4000 } },
    },
    change: {
      type: "object",
      additionalProperties: false,
      properties: {
        summary: { type: "string", minLength: 1, maxLength: 200 },
        addSteps: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["title"],
            properties: { title: { type: "string", minLength: 1, maxLength: INTENT_TEXT_MAX } },
          },
        },
        removeSteps: { type: "array", items: { type: "string", minLength: 1, maxLength: INTENT_TEXT_MAX } },
        addTouches: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "sentence", "tool"],
            properties: {
              id: { type: "string" },
              sentence: { type: "string", minLength: 1, maxLength: 200 },
              tool: { type: "string" },
              place: { type: ["string", "null"] },
              claimedList: { type: "string" },
            },
          },
        },
        replaceTouches: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "sentence", "tool"],
            properties: {
              id: { type: "string" },
              sentence: { type: "string", minLength: 1, maxLength: 200 },
              tool: { type: "string" },
              place: { type: ["string", "null"] },
            },
          },
        },
        removeTouches: { type: "array", items: { type: "string" } },
      },
    },
    skillId: { type: "string", minLength: 1, maxLength: 100 },
    skillName: { type: "string", minLength: 1, maxLength: 200 },
    skill: { type: "string", minLength: 1, maxLength: 200 },
    draft: {
      type: "object",
      required: ["name", "summary", "steps", "inputs", "result", "schedule", "touches"],
      properties: {
        name: { type: "string", minLength: 1, maxLength: 200 },
        summary: { type: "string" },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string", minLength: 1, maxLength: INTENT_TEXT_MAX },
        },
        inputs: {
          type: "array",
          maxItems: 50,
          // The same rules as an input in a flow file: one that does not follow them loses the whole draft.
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "label", "type", "required"],
            properties: {
              id: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
              label: { type: "string", minLength: 1, maxLength: 200 },
              type: {
                type: "string",
                enum: [
                  "text",
                  "longtext",
                  "number",
                  "bool",
                  "date",
                  "time",
                  "duration",
                  "choice",
                  "url",
                  "file",
                  "folder",
                  "secret_ref",
                  "list<text>",
                ],
              },
              required: { type: "boolean" },
              ask: { type: "string", minLength: 1, maxLength: 200 },
              example: { type: "string", maxLength: 200 },
              choices: {
                description:
                  "The answers to pick from: needed for the type choice, not allowed for another type.",
                type: "array",
                minItems: 1,
                maxItems: 50,
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["key", "label"],
                  properties: {
                    key: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
                    label: { type: "string", minLength: 1, maxLength: 200 },
                  },
                },
              },
            },
          },
        },
        result: { type: "object", required: ["kind"], properties: { kind: { enum: ["chat", "report"] } } },
        schedule: {
          type: "object",
          required: ["type"],
          properties: {
            type: { enum: ["manual", "daily", "weekdays", "weekly", "after"] },
            time: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
            day: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] },
            afterFlowId: { type: "string" },
            whenItsTime: { enum: ["ask", "last"] },
          },
        },
        touches: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            required: ["id", "sentence", "tool"],
            properties: {
              id: { type: "string", pattern: "^(?!never-)[a-z][a-z0-9-]*$" },
              sentence: { type: "string", minLength: 1, maxLength: 200 },
              tool: { type: "string" },
              place: { type: ["string", "null"] },
              claimedList: { type: "string" },
            },
          },
        },
        assumptions: {
          type: "array",
          maxItems: 50,
          items: { type: "string", minLength: 1, maxLength: INTENT_TEXT_MAX },
        },
      },
    },
  },
} as const;

export function intentJsonSchema(toolNames: readonly string[]) {
  const tool = { type: "string" as const, enum: [...new Set([...toolNames, "other"])] };
  const schema = structuredClone(INTENT_JSON_SCHEMA);
  return {
    ...schema,
    properties: {
      ...schema.properties,
      draft: {
        ...schema.properties.draft,
        properties: {
          ...schema.properties.draft.properties,
          touches: {
            ...schema.properties.draft.properties.touches,
            items: {
              ...schema.properties.draft.properties.touches.items,
              properties: { ...schema.properties.draft.properties.touches.items.properties, tool },
            },
          },
        },
      },
      change: {
        ...schema.properties.change,
        properties: {
          ...schema.properties.change.properties,
          addTouches: {
            ...schema.properties.change.properties.addTouches,
            items: {
              ...schema.properties.change.properties.addTouches.items,
              properties: { ...schema.properties.change.properties.addTouches.items.properties, tool },
            },
          },
          replaceTouches: {
            ...schema.properties.change.properties.replaceTouches,
            items: {
              ...schema.properties.change.properties.replaceTouches.items,
              properties: { ...schema.properties.change.properties.replaceTouches.items.properties, tool },
            },
          },
        },
      },
    },
  };
}

export function readTool(name: string, toolNames: readonly string[]): string {
  if (toolNames.includes(name)) return name;
  const fold = (value: string) => value.toLowerCase().replace(/[ ._-]/g, "");
  const matches = toolNames.filter((tool) => fold(tool) === fold(name));
  return matches.length === 1 ? (matches[0] ?? name) : name;
}

const INTENT_SET = new Set<string>(INTENTS);
const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;
const SCHEDULE_TYPES = new Set(["daily", "weekdays", "weekly", "after"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDraft(value: unknown): value is Draft {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.name, 200) ||
    typeof value.summary !== "string" ||
    !Array.isArray(value.steps) ||
    !value.steps.length ||
    value.steps.length > 50 ||
    !value.steps.every((step: unknown) => isNonEmptyString(step, INTENT_TEXT_MAX)) ||
    !Array.isArray(value.inputs) ||
    value.inputs.length > 50 ||
    !isRecord(value.result) ||
    !["chat", "report"].includes(String(value.result.kind)) ||
    !isRecord(value.schedule) ||
    typeof value.schedule.type !== "string" ||
    !Array.isArray(value.touches) ||
    value.touches.length > 50 ||
    (value.assumptions !== undefined &&
      (!Array.isArray(value.assumptions) ||
        value.assumptions.length > 50 ||
        !value.assumptions.every((item: unknown) => isNonEmptyString(item, INTENT_TEXT_MAX))))
  )
    return false;
  if (
    !value.inputs.every(
      (input: unknown) =>
        !isRecord(input) ||
        ["label", "ask", "example"].every(
          (key) => input[key] === undefined || (typeof input[key] === "string" && input[key].length <= 200),
        ),
    )
  )
    return false;
  const ids = new Set<string>();
  return value.touches.every((touch: unknown) => {
    if (
      !isRecord(touch) ||
      typeof touch.id !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(touch.id) ||
      touch.id.startsWith("never-") ||
      ids.has(touch.id) ||
      !isNonEmptyString(touch.sentence, 200) ||
      typeof touch.tool !== "string" ||
      (touch.place != null && typeof touch.place !== "string")
    )
      return false;
    ids.add(touch.id);
    return true;
  });
}

function isFlowChange(value: unknown): value is FlowChange {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) =>
        !["summary", "addSteps", "removeSteps", "addTouches", "replaceTouches", "removeTouches"].includes(
          key,
        ),
    )
  )
    return false;
  if (value.summary !== undefined && !isNonEmptyString(value.summary, 200)) return false;
  for (const key of ["removeSteps", "removeTouches"] as const)
    if (
      value[key] !== undefined &&
      (!Array.isArray(value[key]) ||
        !value[key].every((v: unknown) => isNonEmptyString(v, key === "removeSteps" ? INTENT_TEXT_MAX : 200)))
    )
      return false;
  if (
    value.addSteps !== undefined &&
    (!Array.isArray(value.addSteps) ||
      !value.addSteps.every(
        (v: unknown) =>
          isRecord(v) &&
          Object.keys(v).every((key) => key === "title") &&
          isNonEmptyString(v.title, INTENT_TEXT_MAX),
      ))
  )
    return false;
  for (const key of ["addTouches", "replaceTouches"] as const)
    if (
      value[key] !== undefined &&
      (!Array.isArray(value[key]) ||
        !value[key].every(
          (v: unknown) =>
            isRecord(v) &&
            Object.keys(v).every((field) =>
              ["id", "sentence", "tool", "place", ...(key === "addTouches" ? ["claimedList"] : [])].includes(
                field,
              ),
            ) &&
            isNonEmptyString(v.id, 64) &&
            /^[a-z][a-z0-9-]*$/.test(v.id) &&
            !v.id.startsWith("never-") &&
            isNonEmptyString(v.sentence, 200) &&
            isNonEmptyString(v.tool) &&
            (v.place == null || typeof v.place === "string") &&
            (v.claimedList === undefined || typeof v.claimedList === "string"),
        ))
    )
      return false;
  return true;
}

function isNonEmptyString(value: unknown, max = 200): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max;
}

function coerceInputScalar(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

function coerceInputValue(value: unknown): string | undefined {
  const scalar = coerceInputScalar(value);
  if (scalar !== undefined) return scalar;
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    const itemScalar = coerceInputScalar(item);
    if (itemScalar === undefined) return undefined;
    items.push(itemScalar);
  }
  return items.join(", ");
}

function parseFlatStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    const coerced = coerceInputValue(v);
    if (coerced === undefined) return undefined;
    out[k] = coerced;
  }
  return out;
}

function parseValuesMap(
  rawValues: unknown,
  flowIds: readonly string[],
): Record<string, Record<string, string>> | undefined {
  if (rawValues === undefined) return {};
  if (!isRecord(rawValues)) return undefined;
  const entries = Object.entries(rawValues);
  if (entries.length === 0) return {};
  const allCoercible = entries.every(([, v]) => coerceInputValue(v) !== undefined);
  if (allCoercible) {
    if (flowIds.length !== 1) return undefined;
    const flat = parseFlatStringRecord(rawValues);
    if (!flat) return undefined;
    const targetId = flowIds[0];
    return targetId ? { [targetId]: flat } : undefined;
  }
  const keyed: Record<string, Record<string, string>> = {};
  for (const [flowId, item] of entries) {
    const flat = parseFlatStringRecord(item);
    if (!flat) return undefined;
    keyed[flowId] = flat;
  }
  return keyed;
}

type FlowTargetsResult =
  | { ok: true; targets: FlowTarget[]; valuesByFlow: Record<string, Record<string, string>> }
  | { ok: false; field: "flowIds" | "flows" | "flowId" | "values" };

function parseFlowTargets(raw: Record<string, unknown>, allowValues: boolean): FlowTargetsResult {
  const targets: FlowTarget[] = [];
  if (raw.flowIds !== undefined) {
    if (!Array.isArray(raw.flowIds)) return { ok: false, field: "flowIds" };
    for (const id of raw.flowIds) {
      if (!isNonEmptyString(id, 100)) return { ok: false, field: "flowIds" };
      targets.push({ flowId: id, values: {} });
    }
  } else if (raw.flows !== undefined) {
    if (!Array.isArray(raw.flows)) return { ok: false, field: "flows" };
    for (const entry of raw.flows) {
      if (isNonEmptyString(entry, 100)) {
        targets.push({ flowId: entry, values: {} });
      } else if (isRecord(entry) && isNonEmptyString(entry.flowId, 100)) {
        const itemValues = entry.values === undefined ? {} : parseFlatStringRecord(entry.values);
        if (!itemValues) return { ok: false, field: "values" };
        targets.push({ flowId: entry.flowId, values: itemValues });
      } else {
        return { ok: false, field: "flows" };
      }
    }
  } else if (raw.flowId !== undefined) {
    if (!isNonEmptyString(raw.flowId, 100)) return { ok: false, field: "flowId" };
    targets.push({ flowId: raw.flowId, values: {} });
  }

  const valuesByFlow: Record<string, Record<string, string>> = {};
  if (allowValues && raw.values !== undefined) {
    const parsedValues = parseValuesMap(
      raw.values,
      targets.map((t) => t.flowId),
    );
    if (!parsedValues) return { ok: false, field: "values" };
    for (const [id, vals] of Object.entries(parsedValues)) {
      valuesByFlow[id] = vals;
    }
  } else if (!allowValues && raw.values !== undefined) {
    return { ok: false, field: "values" };
  }

  if (Object.keys(valuesByFlow).some((id) => !targets.some((target) => target.flowId === id)))
    return { ok: false, field: "values" };

  const normalized = targets.map((t) => {
    const merged = { ...t.values, ...(valuesByFlow[t.flowId] ?? {}) };
    if (Object.keys(merged).length > 0 || valuesByFlow[t.flowId]) {
      valuesByFlow[t.flowId] = merged;
    }
    return { flowId: t.flowId, values: merged };
  });

  return { ok: true, targets: normalized, valuesByFlow };
}

const WEEKDAYS: Record<string, string> = Object.fromEntries(
  [
    ["mon", "monday", "senin", "sen"],
    ["tue", "tuesday", "selasa", "sel"],
    ["wed", "wednesday", "rabu", "rab"],
    ["thu", "thursday", "kamis", "kam"],
    ["fri", "friday", "jumat", "jum'at", "jum"],
    ["sat", "saturday", "sabtu", "sab"],
    ["sun", "sunday", "minggu", "min", "ahad"],
  ].flatMap(([code, ...names]) => [code, ...names].map((name) => [name, code])),
);

function readTime(value: string): string | undefined {
  const match = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?$/i.exec(value.trim());
  if (!match) return undefined;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? "0");
  const period = match[3]?.toLowerCase();
  if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  if (period) hour = (hour % 12) + (period === "pm" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function readSchedule(raw: Record<string, unknown>): Record<string, unknown> | undefined {
  const day =
    raw.day === undefined
      ? undefined
      : typeof raw.day === "string"
        ? Object.hasOwn(WEEKDAYS, raw.day.trim().toLowerCase())
          ? WEEKDAYS[raw.day.trim().toLowerCase()]
          : undefined
        : undefined;
  const time =
    raw.time === undefined ? undefined : typeof raw.time === "string" ? readTime(raw.time) : undefined;
  if ((raw.day !== undefined && !day) || (raw.time !== undefined && !time)) return undefined;
  return { ...raw, ...(day ? { day } : {}), ...(time ? { time } : {}) };
}

function normalizedDraft(draft: Draft): Draft {
  return { ...draft, schedule: readSchedule(draft.schedule) ?? { type: "manual" } } as Draft;
}

function parseScheduleDraft(raw: unknown): ScheduleDraft | undefined {
  if (!isRecord(raw) || typeof raw.type !== "string" || !SCHEDULE_TYPES.has(raw.type)) {
    return undefined;
  }
  const normalized = readSchedule(raw);
  if (!normalized) return undefined;
  const type = normalized.type as ScheduleDraft["type"];
  if (normalized.time !== undefined && typeof normalized.time !== "string") return undefined;
  if (normalized.day !== undefined && typeof normalized.day !== "string") return undefined;
  if (normalized.afterFlowId !== undefined && !isNonEmptyString(normalized.afterFlowId, 100))
    return undefined;
  if (
    normalized.whenItsTime !== undefined &&
    normalized.whenItsTime !== "ask" &&
    normalized.whenItsTime !== "last"
  ) {
    return undefined;
  }
  return {
    type,
    ...(normalized.time !== undefined ? { time: normalized.time } : {}),
    ...(normalized.day !== undefined ? { day: normalized.day } : {}),
    ...(normalized.afterFlowId !== undefined ? { afterFlowId: normalized.afterFlowId } : {}),
    ...(normalized.whenItsTime !== undefined ? { whenItsTime: normalized.whenItsTime } : {}),
  };
}

function parseStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (!isNonEmptyString(item, 100)) return undefined;
    out.push(item);
  }
  return out;
}

export function parseIntentDetail(raw: unknown): ParseIntentDetailResult {
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, reason: "invalid_json", field: "json" };
    }
  }
  if (!isRecord(data)) return { ok: false, reason: "shape", field: "root" };
  if (typeof data.intent !== "string") return { ok: false, reason: "shape", field: "intent" };
  if (!INTENT_SET.has(data.intent)) return { ok: false, reason: "unknown_intent", field: "intent" };
  if (
    (typeof data.reply !== "string" && !(data.intent !== "answer" && !Object.hasOwn(data, "reply"))) ||
    (data.intent === "answer" && data.reply === "") ||
    (typeof data.reply === "string" && data.reply.length > 4000)
  ) {
    return { ok: false, reason: "shape", field: "reply" };
  }
  const language = data.language === undefined ? "und" : data.language;
  if (typeof language !== "string" || !LANGUAGE_RE.test(language)) {
    return { ok: false, reason: "shape", field: "language" };
  }
  for (const key of ["description"] as const) {
    if (data[key] !== undefined && (typeof data[key] !== "string" || data[key].length > 4000))
      return { ok: false, reason: "shape", field: key };
  }
  const intent = data.intent as IntentName;
  const reply = typeof data.reply === "string" ? data.reply : "";

  if (intent === "answer") {
    return { ok: true, intent: { intent: "answer", reply, language } };
  }

  if (intent === "run" || intent === "run_together" || intent === "run_chain") {
    const parsedFlows = parseFlowTargets(data, true);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    if (intent === "run") {
      if (data.flowName !== undefined && !isNonEmptyString(data.flowName, 200)) {
        return { ok: false, reason: "shape", field: "flowName" };
      }
      return {
        ok: true,
        intent: {
          intent: "run",
          flows: parsedFlows.targets,
          flowIds: parsedFlows.targets.map((t) => t.flowId),
          values: parsedFlows.valuesByFlow,
          ...(data.flowName !== undefined ? { flowName: data.flowName } : {}),
          reply,
          language,
        },
      };
    }
    return {
      ok: true,
      intent: {
        intent,
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        values: parsedFlows.valuesByFlow,
        reply,
        language,
      },
    };
  }

  if (intent === "stop") {
    const parsedFlows = parseFlowTargets(data, false);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    if (data.flowName !== undefined && !isNonEmptyString(data.flowName, 200)) {
      return { ok: false, reason: "shape", field: "flowName" };
    }
    const runIds = data.runIds === undefined ? undefined : parseStringArray(data.runIds);
    if (data.runIds !== undefined && !runIds) return { ok: false, reason: "shape", field: "runIds" };
    return {
      ok: true,
      intent: {
        intent: "stop",
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        ...(data.flowName !== undefined ? { flowName: data.flowName } : {}),
        ...(runIds !== undefined ? { runIds } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "status") {
    const parsedFlows = parseFlowTargets(data, false);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    if (data.flowName !== undefined && !isNonEmptyString(data.flowName, 200)) {
      return { ok: false, reason: "shape", field: "flowName" };
    }
    return {
      ok: true,
      intent: {
        intent: "status",
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        ...(data.flowName !== undefined ? { flowName: data.flowName } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "schedule") {
    const parsedFlows = parseFlowTargets(data, false);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    if (data.flowName !== undefined && !isNonEmptyString(data.flowName, 200)) {
      return { ok: false, reason: "shape", field: "flowName" };
    }
    const schedule = data.schedule === undefined ? undefined : parseScheduleDraft(data.schedule);
    if (data.schedule !== undefined && !schedule && (!isRecord(data.schedule) || readSchedule(data.schedule)))
      return { ok: false, reason: "shape", field: "schedule" };
    return {
      ok: true,
      intent: {
        intent: "schedule",
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        ...(data.flowName !== undefined ? { flowName: data.flowName } : {}),
        ...(schedule !== undefined ? { schedule } : {}),
        ...(Array.isArray(data.schedules) && data.schedules.length > 1 ? { multipleSchedules: true } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "unschedule") {
    const parsedFlows = parseFlowTargets(data, false);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    if (data.flowName !== undefined && !isNonEmptyString(data.flowName, 200)) {
      return { ok: false, reason: "shape", field: "flowName" };
    }
    return {
      ok: true,
      intent: {
        intent: "unschedule",
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        ...(data.flowName !== undefined ? { flowName: data.flowName } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "make_flow") {
    if (data.description !== undefined && typeof data.description !== "string") {
      return { ok: false, reason: "shape", field: "description" };
    }
    if (
      data.question !== undefined &&
      (!isRecord(data.question) ||
        typeof data.question.text !== "string" ||
        !Array.isArray(data.question.chips) ||
        !data.question.chips.every((chip: unknown) => typeof chip === "string"))
    )
      return { ok: false, reason: "shape", field: "question" };
    if (data.draft !== undefined && !isDraft(data.draft))
      return { ok: false, reason: "shape", field: "draft" };
    return {
      ok: true,
      intent: {
        intent: "make_flow",
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.question !== undefined
          ? { question: data.question as { text: string; chips: string[] } }
          : {}),
        ...(data.draft !== undefined ? { draft: normalizedDraft(data.draft as Draft) } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "make_flow_from_skill") {
    if (data.skillId !== undefined && !isNonEmptyString(data.skillId, 100)) {
      return { ok: false, reason: "shape", field: "skillId" };
    }
    if (data.skill !== undefined && !isNonEmptyString(data.skill, 200))
      return { ok: false, reason: "shape", field: "skillName" };
    if (data.skillName !== undefined && !isNonEmptyString(data.skillName, 200)) {
      return { ok: false, reason: "shape", field: "skillName" };
    }
    if (data.description !== undefined && typeof data.description !== "string") {
      return { ok: false, reason: "shape", field: "description" };
    }
    if (data.draft !== undefined && !isDraft(data.draft))
      return { ok: false, reason: "shape", field: "draft" };
    return {
      ok: true,
      intent: {
        intent: "make_flow_from_skill",
        ...(data.skillId !== undefined ? { skillId: data.skillId } : {}),
        ...(data.skillName !== undefined
          ? { skillName: data.skillName }
          : data.skill !== undefined
            ? { skillName: data.skill as string }
            : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.draft !== undefined ? { draft: normalizedDraft(data.draft as Draft) } : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "improve_flow") {
    const parsedFlows = parseFlowTargets(data, false);
    if (!parsedFlows.ok) return { ok: false, reason: "shape", field: parsedFlows.field };
    const name = data.flow ?? data.flowName;
    if (name !== undefined && !isNonEmptyString(name, 200))
      return { ok: false, reason: "shape", field: "flowName" };
    if (data.change !== undefined && !isFlowChange(data.change))
      return { ok: false, reason: "shape", field: "change" };
    if (
      data.cannot !== undefined &&
      (!isRecord(data.cannot) || !isNonEmptyString(data.cannot.reason, 4000) || data.change !== undefined)
    )
      return { ok: false, reason: "shape", field: "change" };
    return {
      ok: true,
      intent: {
        intent,
        flows: parsedFlows.targets,
        flowIds: parsedFlows.targets.map((t) => t.flowId),
        ...(name !== undefined ? { flowName: name } : {}),
        ...(data.change !== undefined ? { change: data.change as FlowChange } : {}),
        ...(isRecord(data.cannot) && typeof data.cannot.reason === "string"
          ? { cannot: { reason: data.cannot.reason } }
          : {}),
        reply,
        language,
      },
    };
  }

  if (intent === "note_run") {
    if (data.runId !== undefined && !isNonEmptyString(data.runId, 100)) {
      return { ok: false, reason: "shape", field: "runId" };
    }
    if (data.text !== undefined && (typeof data.text !== "string" || data.text.length > 16000)) {
      return { ok: false, reason: "shape", field: "text" };
    }
    return {
      ok: true,
      intent: {
        intent: "note_run",
        ...(data.runId !== undefined ? { runId: data.runId } : {}),
        ...(data.text !== undefined ? { text: data.text } : {}),
        reply,
        language,
      },
    };
  }

  // fill_inputs
  if (data.flows !== undefined) {
    const parsed = parseFlowTargets(data, true);
    if (!parsed.ok || parsed.targets.length < 2) return { ok: false, reason: "shape", field: "flows" };
    return {
      ok: true,
      intent: { intent: "fill_inputs", flows: parsed.targets, values: {}, reply, language },
    };
  }
  let flowId: string | undefined;
  if (data.flowId !== undefined) {
    if (!isNonEmptyString(data.flowId, 100)) return { ok: false, reason: "shape", field: "flowId" };
    flowId = data.flowId;
  } else if (data.flowIds !== undefined) {
    const ids = parseStringArray(data.flowIds);
    if (!ids || ids.length > 1) return { ok: false, reason: "shape", field: "flowIds" };
    flowId = ids[0];
  }
  const values = data.values === undefined ? {} : parseFlatStringRecord(data.values);
  if (!values) return { ok: false, reason: "shape", field: "values" };
  if (data.useLast !== undefined && typeof data.useLast !== "boolean") {
    return { ok: false, reason: "shape", field: "useLast" };
  }
  if (data.cancel !== undefined && typeof data.cancel !== "boolean") {
    return { ok: false, reason: "shape", field: "cancel" };
  }
  return {
    ok: true,
    intent: {
      intent: "fill_inputs",
      ...(flowId !== undefined ? { flowId } : {}),
      values,
      ...(data.useLast !== undefined ? { useLast: data.useLast } : {}),
      ...(data.cancel !== undefined ? { cancel: data.cancel } : {}),
      reply,
      language,
    },
  };
}

export function parseIntent(raw: unknown): ParseIntentResult {
  const res = parseIntentDetail(raw);
  return res.ok ? res : { ok: false, reason: res.reason };
}

function checkFlowInputs(
  flow: IntentFlowState,
  values: Record<string, string>,
): ValidateFailureReason | undefined {
  const keys = Object.keys(values);
  if (keys.length === 0) return undefined;
  const known = new Set(flow.inputs ?? []);
  for (const key of keys) {
    if (!known.has(key)) return "unknown_input";
  }
  return undefined;
}

export function validateIntent(state: IntentState, input: unknown): ValidateIntentResult {
  const parsed = parseIntent(input);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const intent = parsed.intent;

  const activeFlows = new Map<string, IntentFlowState>();
  for (const flow of state.flows) {
    if (flow.deleted || flow.deletedAt) continue;
    activeFlows.set(flow.id, flow);
  }

  if (
    intent.intent === "answer" ||
    intent.intent === "make_flow" ||
    intent.intent === "make_flow_from_skill"
  ) {
    return { ok: true, intent };
  }

  if (intent.intent === "status" || intent.intent === "stop") {
    const seen = new Set<string>();
    for (const flowId of intent.flowIds) {
      if (seen.has(flowId)) return { ok: false, reason: "duplicate_flow" };
      seen.add(flowId);
      if (!activeFlows.has(flowId)) return { ok: false, reason: "unknown_flow" };
    }
    if (intent.intent === "stop" && intent.runIds?.some((id) => !state.activeRunIds?.includes(id)))
      return { ok: false, reason: "shape" };
    return { ok: true, intent };
  }

  if (intent.intent === "run") {
    if (intent.flows.length > 1 || (intent.flows.length === 0 && !intent.flowName)) {
      return { ok: false, reason: "shape" };
    }
    const target = intent.flows[0];
    if (target) {
      const flow = activeFlows.get(target.flowId);
      if (!flow) return { ok: false, reason: "unknown_flow" };
      const inputError = checkFlowInputs(flow, target.values);
      if (inputError) return { ok: false, reason: inputError };
    }
    return { ok: true, intent };
  }

  if (intent.intent === "run_together" || intent.intent === "run_chain") {
    if (intent.flows.length < 2) return { ok: false, reason: "too_few_flows" };
    if (intent.flows.length > 5) return { ok: false, reason: "too_many_flows" };
    const seen = new Set<string>();
    for (const target of intent.flows) {
      if (seen.has(target.flowId)) return { ok: false, reason: "duplicate_flow" };
      seen.add(target.flowId);
      const flow = activeFlows.get(target.flowId);
      if (!flow) return { ok: false, reason: "unknown_flow" };
      const inputError = checkFlowInputs(flow, target.values);
      if (inputError) return { ok: false, reason: inputError };
    }
    return { ok: true, intent };
  }

  if (intent.intent === "schedule" || intent.intent === "unschedule" || intent.intent === "improve_flow") {
    if (intent.flows.length > 1 || (intent.flows.length === 0 && !intent.flowName)) {
      return { ok: false, reason: "shape" };
    }
    const target = intent.flows[0];
    if (target && !activeFlows.has(target.flowId)) {
      return { ok: false, reason: "unknown_flow" };
    }
    if (intent.intent === "schedule" && intent.schedule?.type === "after" && intent.schedule.afterFlowId) {
      if (!activeFlows.has(intent.schedule.afterFlowId)) return { ok: false, reason: "unknown_flow" };
      if (target && intent.schedule.afterFlowId === target.flowId) return { ok: false, reason: "shape" };
    }
    return { ok: true, intent };
  }

  if (intent.intent === "note_run") {
    const target = selectNoteTarget(state.chatRuns);
    if (!target) return { ok: false, reason: "no_active_run" };
    if (
      intent.runId !== undefined &&
      !state.chatRuns?.some((r) => r.runId === intent.runId && isNoteEligibleState(r.state))
    ) {
      return { ok: false, reason: "shape" };
    }
    return { ok: true, intent: { ...intent, runId: target.runId } };
  }

  if (intent.intent !== "fill_inputs") return { ok: false, reason: "shape" };
  if (intent.flows) {
    const seen = new Set<string>();
    for (const target of intent.flows) {
      if (seen.has(target.flowId)) return { ok: false, reason: "duplicate_flow" };
      seen.add(target.flowId);
      const question = selectInputQuestion(state.openQuestions, target.flowId);
      const flow = activeFlows.get(target.flowId);
      if (!question || !flow) return { ok: false, reason: "shape" };
      const error = checkFlowInputs(flow, target.values);
      if (error) return { ok: false, reason: error };
    }
    return { ok: true, intent };
  }
  const openQuestion = selectInputQuestion(state.openQuestions, intent.flowId);
  if (!openQuestion) return { ok: false, reason: "shape" };
  const targetFlowId = openQuestion.flowId;
  const flow = activeFlows.get(targetFlowId);
  if (!flow) return { ok: false, reason: "unknown_flow" };
  const inputError = checkFlowInputs(flow, intent.values);
  if (inputError) return { ok: false, reason: inputError };
  return { ok: true, intent: { ...intent, flowId: targetFlowId } };
}
