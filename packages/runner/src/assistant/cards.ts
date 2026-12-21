import type { TypedValue } from "../inputs/types.ts";
import { stepName } from "./draft-files.ts";

export type AssistantLine = {
  key: string;
  params?: Record<string, string | number>;
};

export type AssistantChip =
  | { kind: "suggestion"; index: number; label: AssistantLine | { text: string } }
  | { kind: "act"; label: AssistantLine; action: string }
  | { kind: "open"; label: AssistantLine; chatId: string };

export type TurnFailure =
  | "not_understood"
  | "no_usage"
  | "spending_limit"
  | "agent_failed"
  | "timeout"
  | "interrupted";

export type AgentNeed = "permission" | "set_up" | "sign_in";

export type AssistantCard =
  | {
      type: "schedule" | "unschedule";
      state: "open";
      flowId: string;
      name: string;
      schedule: { type: string };
      confirmedHash: string;
      replaces?: { type: string };
    }
  | {
      type: "ask_run";
      state: "open";
      flowId: string;
      name: string;
      values: { label: string; text: string }[];
    }
  | { type: "choose"; state: "open"; purpose: "flow"; options: { value: string; label: string }[] }
  | {
      type: "agent_needed";
      state: "open";
      need: AgentNeed;
      agentId?: string;
      agentName?: string;
    }
  | {
      type: "turn_failed";
      state: "open";
      forMessageId: string;
      failure: TurnFailure;
      agentName?: string;
      until?: string;
    }
  | {
      type: "status";
      state: "open";
      needsYou: {
        kind: "decision" | "question";
        title: string;
        runId?: string;
        chatId?: string;
      }[];
      running: { runId: string; flowName: string }[];
      latest?: { flowName: string; state: string; at: string };
      problems: { runId: string; flowName: string }[];
    }
  | {
      type: "runs";
      state: "open";
      mode: "single" | "chain" | "together";
      runs: Record<string, unknown>[];
      notStarted: string[];
    }
  | {
      type: "plan";
      state: "open";
      mode: "chain" | "together";
      items: {
        flowId: string;
        name: string;
        flowState: "new" | "confirmed" | "changed";
        values: { label: string; text: string }[];
      }[];
      agent: string;
      model: string;
    }
  | {
      type: "stop";
      state: "open";
      runs: { runId: string; flowName: string }[];
    };

export type StatusSnapshot = {
  needsYou: {
    kind: "decision" | "question";
    title: string;
    outside?: boolean;
    runId?: string;
    chatId?: string;
  }[];
  running: { runId: string; flowName: string }[];
  latest?: { flowName: string; state: string; at: string };
  problems: { runId: string; flowName: string }[];
  results?: { flowId: string; flowName: string; text: string }[];
};

export type PostedMessage = {
  role: "agent" | "flowdriven";
  kind: "reply" | "line" | "card";
  outside: boolean;
  text?: string;
  line?: AssistantLine;
  values?: { inputId: string; label: string; value: TypedValue }[];
  card?: AssistantCard;
  chips?: AssistantChip[];
  language?: string;
};

export function answerReplyMessage(text: string, outside: boolean): PostedMessage {
  return {
    role: "agent",
    kind: "reply",
    outside,
    text,
  };
}

export function nothingWaitingMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: false,
    line: { key: "chat.nothingWaiting" },
    language,
  };
}

export function nothingRunningMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: false,
    line: { key: "chat.nothingRunning" },
    language,
  };
}

export function stopCardMessage(
  runs: { runId: string; flowName: string }[],
  language: string,
): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language,
    card: {
      type: "stop",
      state: "open",
      runs: runs.slice(0, 50).map(({ runId, flowName }) => ({ runId, flowName })),
    },
  };
}

export function statusMessage(snapshot: StatusSnapshot, language: string): PostedMessage {
  if (
    snapshot.needsYou.length === 0 &&
    snapshot.running.length === 0 &&
    snapshot.problems.length === 0 &&
    !snapshot.latest
  ) {
    return nothingWaitingMessage(language);
  }
  return {
    role: "flowdriven",
    kind: "card",
    outside: snapshot.needsYou.some((item) => item.kind === "decision" && item.outside === true),
    language,
    card: {
      type: "status",
      state: "open",
      needsYou: snapshot.needsYou.slice(0, 50).map(({ outside: _outside, ...item }) => item),
      running: snapshot.running.slice(0, 50),
      ...(snapshot.latest ? { latest: snapshot.latest } : {}),
      problems: snapshot.problems.slice(0, 50),
    },
  };
}

export function noSuchFlowMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: false,
    language,
    line: { key: "chat.noSuchFlow" },
    chips: [{ kind: "suggestion", index: 0, label: { key: "chat.makeNewFlow" } }],
  };
}

export function turnFailedCardMessage(input: {
  forMessageId: string;
  failure: TurnFailure;
  language: string;
  agentName?: string;
  until?: string;
  chips?: AssistantChip[];
}): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: input.language,
    card: {
      type: "turn_failed",
      state: "open",
      forMessageId: input.forMessageId,
      failure: input.failure,
      ...(input.agentName !== undefined ? { agentName: input.agentName } : {}),
      ...(input.until !== undefined ? { until: input.until } : {}),
    },
    ...(input.chips && input.chips.length > 0 ? { chips: input.chips } : {}),
  };
}

export function agentNeededCardMessage(input: {
  need: "set_up" | "sign_in";
  agentId: string;
  agentName: string;
  language: string;
}): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: input.language,
    card: {
      type: "agent_needed",
      state: "open",
      need: input.need,
      agentId: input.agentId,
      agentName: input.agentName,
    },
  };
}

export function permissionNeededCardMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language,
    line: { key: "chat.permissionOff" },
    card: {
      type: "agent_needed",
      state: "open",
      need: "permission",
    },
  };
}

export function askRunMessage(flowId: string, name: string, language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language,
    card: { type: "ask_run", state: "open", flowId, name, values: [] },
  };
}

export function chooseFlowMessage(flows: { id: string; name?: string }[], language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language,
    card: {
      type: "choose",
      state: "open",
      purpose: "flow",
      options: flows.slice(0, 50).map((flow) => ({ value: flow.id, label: flow.name ?? flow.id })),
    },
  };
}

export function startingLineMessage(input: {
  flowName: string;
  values?: { inputId: string; label: string; value: TypedValue }[];
  outside: boolean;
  language: string;
}): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: input.outside,
    language: input.language,
    line: { key: "chat.starting", params: { flow: input.flowName } },
    ...(input.values && input.values.length > 0 ? { values: input.values } : {}),
  };
}

export function runsCardMessage(input: {
  mode: "single" | "chain" | "together";
  runs: Record<string, unknown>[];
  notStarted?: string[];
  language: string;
}): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: input.language,
    card: {
      type: "runs",
      state: "open",
      mode: input.mode,
      runs: input.runs,
      notStarted: input.notStarted ?? [],
    },
  };
}

export function planCardMessage(input: {
  mode: "chain" | "together";
  items: {
    flowId: string;
    name: string;
    flowState: "new" | "confirmed" | "changed";
    values: { label: string; text: string }[];
  }[];
  agent: string;
  model: string;
  outside: boolean;
  language: string;
}): PostedMessage {
  return {
    role: "flowdriven",
    kind: "card",
    outside: input.outside,
    language: input.language,
    card: {
      type: "plan",
      state: "open",
      mode: input.mode,
      items: input.items,
      agent: input.agent,
      model: input.model,
    },
  };
}

export function startedLineMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: false,
    language,
    line: { key: "chat.started" },
  };
}

export function tellMeWhatToChangeMessage(language: string): PostedMessage {
  return {
    role: "flowdriven",
    kind: "line",
    outside: false,
    language,
    line: { key: "chat.tellMeWhatToChange" },
  };
}

export function scheduleCard<Schedule>(input: {
  flowId: string;
  name: string;
  schedule: Schedule;
  confirmedHash: string;
  replaces?: Schedule;
}) {
  return { type: "schedule" as const, state: "open" as const, ...input };
}

export function runOfferCard<Schedule, Suggested>(input: {
  flowId: string;
  name: string;
  schedule: Schedule;
  suggested?: Suggested;
}) {
  return { type: "run_offer" as const, state: "open" as const, ...input };
}

export type DraftEffect =
  | "read"
  | "local_write"
  | "run_command"
  | "change"
  | "send"
  | "post"
  | "pay"
  | "delete"
  | "merge";
export type DraftCatalog = readonly { tool: string; effect: DraftEffect; place?: { kind: string } }[];
export type DraftTouch = {
  id: string;
  sentence: string;
  tool: string;
  place?: string | null;
  claimedList?: string;
};
export type Draft = {
  name: string;
  summary: string;
  steps: string[];
  inputs: unknown[];
  result: { kind: string };
  schedule: { type: string; [key: string]: unknown };
  touches: DraftTouch[];
  assumptions?: string[];
};

export function placeDrafted(
  touches: readonly DraftTouch[],
  options: { catalog: DraftCatalog; fixedPlaces: readonly string[] },
) {
  const onItsOwn: string[] = [];
  const asksFirst: string[] = [];
  for (const touch of touches) {
    const entry = options.catalog.find((item) => item.tool === touch.tool);
    const effect = entry?.effect ?? "change";
    const place = touch.place;
    const prefix = place?.split(":", 1)[0];
    const kind = effect === "run_command" ? "command" : entry?.place?.kind;
    const matches =
      kind === "command"
        ? prefix === "command"
        : kind === "folder"
          ? prefix === "folder"
          : kind === "account"
            ? !!prefix && prefix !== "folder" && prefix !== "command"
            : false;
    const alone =
      effect === "read" ||
      ((effect === "change" || effect === "local_write" || effect === "run_command") &&
        !!place &&
        options.fixedPlaces.includes(place) &&
        matches &&
        !!entry);
    (alone ? onItsOwn : asksFirst).push(touch.id);
  }
  return { onItsOwn, asksFirst };
}

export function buildDraftCard(
  draft: Draft,
  options: { catalog: DraftCatalog; fixedPlaces: readonly string[]; flowNames: readonly string[] },
) {
  const lists = placeDrafted(draft.touches, options);
  const effects = new Set(
    draft.touches.map(
      (touch) => options.catalog.find((entry) => entry.tool === touch.tool)?.effect ?? "change",
    ),
  );
  let name = draft.name;
  for (
    let suffix = 2;
    options.flowNames.some((existing) => existing.toLowerCase() === name.toLowerCase());
    suffix++
  )
    name = `${draft.name} ${suffix}`;
  return {
    ...draft,
    name,
    nameAdjusted: name !== draft.name,
    lists: {
      ...lists,
      never: (["send", "post", "pay", "delete", "merge"] as const)
        .filter((effect) => !effects.has(effect))
        .map((effect) => `never-${effect}`),
    },
  };
}

export type FlowChange = {
  summary?: string;
  addSteps?: { title: string }[];
  removeSteps?: string[];
  addTouches?: DraftTouch[];
  replaceTouches?: DraftTouch[];
  removeTouches?: string[];
};

type ChangeTouch = {
  id: string;
  sentence: string;
  effect: string;
  place?: { kind: string; value: string; label?: string };
  covers: string[];
  rule?: string;
};
type ChangeBase = {
  steps: { title?: string; instructions?: string }[];
  touches: ChangeTouch[];
  rules: { touchId: string; effect: string; place: { kind: string; value: string }; state: string }[];
};

export function buildChangeCard(
  base: ChangeBase,
  change: FlowChange,
  options: { catalog: DraftCatalog; fixedPlaces: readonly string[] },
) {
  const changes: { sign: "+" | "-" | "~"; stepTitle?: string; touchId?: string }[] = [];
  if (change.summary) changes.push({ sign: "~", stepTitle: change.summary });
  // A name removes every step that has it, and each of them gets its own line.
  for (const name of new Set(change.removeSteps))
    for (const step of base.steps) if (stepName(step) === name) changes.push({ sign: "-", stepTitle: name });
  for (const step of change.addSteps ?? []) changes.push({ sign: "+", stepTitle: step.title });
  for (const id of change.removeTouches ?? []) changes.push({ sign: "-", touchId: id });
  for (const touch of change.replaceTouches ?? []) changes.push({ sign: "~", touchId: touch.id });
  for (const touch of change.addTouches ?? []) changes.push({ sign: "+", touchId: touch.id });
  const removed = new Set(change.removeTouches ?? []);
  const replaced = new Set((change.replaceTouches ?? []).map((touch) => touch.id));
  const unchanged = base.touches.filter((touch) => !removed.has(touch.id) && !replaced.has(touch.id));
  const incoming = [...(change.replaceTouches ?? []), ...(change.addTouches ?? [])];
  const onItsOwn: string[] = [];
  const asksFirst: string[] = [];
  const declaredNever: string[] = [];
  for (const touch of unchanged) {
    if (touch.rule === "not_allowed") {
      declaredNever.push(touch.id);
      continue;
    }
    const allowed =
      touch.effect === "read" ||
      (touch.effect !== "send" &&
        touch.effect !== "post" &&
        touch.effect !== "pay" &&
        touch.effect !== "delete" &&
        touch.effect !== "merge" &&
        base.rules.some(
          (rule) =>
            rule.state === "active" &&
            rule.touchId === touch.id &&
            rule.effect === touch.effect &&
            rule.place.kind === touch.place?.kind &&
            rule.place.value === touch.place.value,
        ));
    (allowed ? onItsOwn : asksFirst).push(touch.id);
  }
  for (const touch of incoming) {
    const entry = options.catalog.find((item) => item.tool === touch.tool);
    const effect = entry?.effect ?? "change";
    const kind = entry?.place?.kind ?? (effect === "run_command" ? "command" : undefined);
    let value = touch.place?.toLowerCase();
    if (value && (kind === "account" || kind === "folder")) {
      value = value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      if (!/^[a-z]/.test(value)) value = `place-${value}`;
    }
    const previous = base.touches.find((item) => item.id === touch.id);
    const same =
      previous &&
      previous.effect === effect &&
      previous.place?.kind === kind &&
      (kind === "folder"
        ? typeof touch.place === "string" && previous.place?.label === touch.place.replace(/^folder:/, "")
        : previous.place?.value === value);
    if (same && previous.rule === "not_allowed") {
      declaredNever.push(touch.id);
    } else if (same) {
      const allowed =
        effect === "read" ||
        (["local_write", "run_command", "change"].includes(effect) &&
          base.rules.some(
            (rule) =>
              rule.state === "active" &&
              rule.touchId === touch.id &&
              rule.effect === effect &&
              rule.place.kind === previous.place?.kind &&
              rule.place.value === previous.place.value,
          ));
      (allowed ? onItsOwn : asksFirst).push(touch.id);
    } else {
      const placed = placeDrafted([touch], options);
      onItsOwn.push(...placed.onItsOwn);
      asksFirst.push(...placed.asksFirst);
    }
  }
  const effects = new Set([
    ...unchanged.map((touch) => touch.effect),
    ...incoming.map(
      (touch) => options.catalog.find((entry) => entry.tool === touch.tool)?.effect ?? "change",
    ),
  ]);
  return {
    lists: {
      onItsOwn,
      asksFirst,
      never: [
        ...declaredNever,
        ...(["send", "post", "pay", "delete", "merge"] as const)
          .filter((effect) => !effects.has(effect))
          .map((effect) => `never-${effect}`),
      ],
    },
    newTouchIds: (change.addTouches ?? [])
      .filter((touch) => !base.touches.some((item) => item.id === touch.id))
      .map((touch) => touch.id),
    changes,
  };
}
