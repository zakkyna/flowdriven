import {
  CardAction,
  ChatAct,
  CONTRACT_VERSION,
  FlowsConfirmInput,
  isResumable,
  type Line,
  type LiveOperationName,
  type OperationInput,
  type OperationName,
  type OperationOutput,
  operations,
  type RunnerClient,
  RunnerError,
  type RunnerEvent,
  type RunnerTopic,
  RunSummary,
  type TriggerStatus,
} from "@flowdriven/contracts";
import { buildState, FIXTURE_NOW, type FixtureStateV2, type Scenario } from "./state";

const SEARCH_SNIPPET_MAX = 160;

function buildSearchSnippet(text: string, query: string, maxLen = SEARCH_SNIPPET_MAX): string {
  if (text.length <= maxLen) return text;
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return text.slice(0, maxLen);
  const center = index + Math.floor(query.length / 2);
  let start = Math.max(0, center - Math.floor(maxLen / 2));
  if (query.length >= maxLen) start = Math.min(start, index);
  if (start + maxLen > text.length) start = Math.max(0, text.length - maxLen);
  return text.slice(start, start + maxLen);
}

function formatSearchResultValue(entry: {
  type: string;
  value: string | number | boolean | string[];
}): string | undefined {
  if (entry.type === "secret_ref") return undefined;
  if (Array.isArray(entry.value)) return entry.value.join(", ");
  return String(entry.value);
}

function messageSearchText(m: FixtureStateV2["chats"][number]["messages"][number]): string | undefined {
  if (m.kind === "text" || m.kind === "reply") return m.text;
  if (m.kind === "result" && m.result) {
    const values = m.result.values;
    const filled = m.result.lines.map((line) =>
      line.replace(/\{([^{}]+)\}/g, (match, key: string) => {
        if (!Object.hasOwn(values, key)) return match;
        const entry = values[key];
        return entry ? (formatSearchResultValue(entry) ?? match) : match;
      }),
    );
    return filled.join("\n");
  }
  return undefined;
}

export interface FixtureRunnerClient extends RunnerClient {
  readonly state: FixtureStateV2;
  readonly calls: { operation: OperationName; input: unknown }[];
  emit(event: RunnerEvent): void;
}
type Handlers = { [N in LiveOperationName]?: (input: OperationInput<N>) => OperationOutput<N> };
export function createFixtureRunnerClient(
  options: {
    scenario?: Scenario;
    now?: () => Date;
    languages?: readonly string[];
    lineWords?: (line: Line, language: string) => string;
    permission?: "on" | "off" | "unset";
    failSettingsUpdate?: boolean;
    contractVersion?: number;
    infoError?: import("@flowdriven/contracts").ErrorReason;
    settings?: Partial<FixtureStateV2["settings"]>;
    agents?: FixtureStateV2["agents"];
  } = {},
): FixtureRunnerClient {
  const state = buildState(options.scenario);
  if (options.settings) Object.assign(state.settings, options.settings);
  if (options.agents) state.agents = structuredClone(options.agents);
  if (options.permission !== undefined) state.settings.agentPermission = options.permission;
  const allowedLanguages = options.languages ?? ["en", "id"];
  const calls: FixtureRunnerClient["calls"] = [];
  const revokedRules: typeof state.rules = [];
  const listeners = new Set<(event: RunnerEvent) => void>();
  const now = () => (options.now?.() ?? new Date(FIXTURE_NOW)).toISOString();
  const find = <T>(items: T[], predicate: (item: T) => boolean): T => {
    const item = items.find(predicate);
    if (!item) throw new RunnerError("not_found", "Item not found.");
    return item;
  };
  const flow = (id: string) => find(state.flows, (item) => item.summary.id === id);
  const run = (id: string) => find(state.runs, (item) => item.id === id);
  const audit = (
    kind: string,
    detail: Record<string, string | number | boolean | null | string[]>,
    runId?: string,
  ) => {
    state.audit.push({ id: state.audit.length + 1, at: now(), kind, detail, ...(runId ? { runId } : {}) });
  };
  const statuses = (id: string): TriggerStatus[] => {
    const item = flow(id);
    return (item.manifest.triggers ?? []).flatMap((trigger, index): TriggerStatus[] => {
      if (trigger.kind === "manual") return [];
      const supported = ["schedule", "file_change", "flow_done"].includes(trigger.kind);
      const saved = state.triggerSwitches[`${id}#${index}`];
      const status = !supported
        ? "unavailable"
        : !saved
          ? "off"
          : saved.hash === item.hash
            ? "on"
            : "needs_ok";
      return [
        {
          flowId: id,
          index,
          kind: trigger.kind,
          summary: trigger.summary,
          state: status,
          canEnable: supported,
          ...(status === "unavailable" ? { reason: "Not available yet." } : {}),
          ...(status === "needs_ok"
            ? { reason: "This flow changed. Turn the trigger on again to approve this version." }
            : {}),
          ...(status === "on" && trigger.kind === "schedule"
            ? { nextAt: new Date(Date.parse(now()) + 3600000).toISOString() }
            : {}),
          firesToday: 0,
          droppedToday: 0,
          dailyCap: 24,
        },
      ];
    });
  };
  const mainAgent = () => {
    const main = state.settings.mainAgent;
    if (!main) throw new RunnerError("not_allowed", "No main agent.", { reason: "agent_not_ready" });
    return main;
  };
  const handlers: Handlers = {
    "agents.list": () => state.agents,
    "agents.rescan": () => ({ agents: state.agents, found: [] }),
    "agents.setUp": ({ agentId }) => {
      const agent = find(state.agents, (a) => a.id === agentId);
      state.settings.agentPermission = "on";
      if (options.scenario === "first_launch" && agent.state === "not_installed") {
        agent.state = "installing";
        agent.setUp = { phase: "installing", since: now() };
        setTimeout(() => {
          agent.state = "waiting_login";
          agent.setUp = { phase: "waiting_login", since: now() };
          for (const listener of listeners) listener({ type: "changed", topics: ["agents"] });
          setTimeout(() => {
            agent.state = "ready";
            delete agent.setUp;
            for (const listener of listeners) listener({ type: "changed", topics: ["agents"] });
          }, 5);
        }, 5);
      }
      return agent;
    },
    "agents.signIn": ({ agentId }) => {
      const agent = find(state.agents, (a) => a.id === agentId);
      if (agent.state === "not_installed")
        throw new RunnerError("not_allowed", "Agent not installed.", { reason: "agent_not_installed" });
      if (agent.state !== "ready") agent.state = "waiting_login";
      return agent;
    },
    "agents.models": ({ agentId }) => {
      const agent = find(state.agents, (a) => a.id === agentId);
      if (agent.state !== "ready")
        throw new RunnerError("not_allowed", "Agent not ready.", { reason: "agent_not_ready" });
      return agent.models ?? [];
    },
    "chats.list": () => state.chats.map((c) => c.chat).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    "chats.get": ({ chatId, before, limit }) => {
      const chat = find(state.chats, (c) => c.chat.id === chatId);
      const messages = chat.messages
        .filter((m) => before === undefined || m.seq < before)
        .map((m) => {
          if (m.card?.type === "decision") {
            const decisionId = m.card.decision.id;
            const decision = state.decisions.find((d) => d.id === decisionId);
            return decision ? { ...m, card: { ...m.card, decision } } : m;
          }
          if (m.card?.type === "runs") {
            const runs = m.card.runs.map((item) => {
              const live = state.runs.find((r) => r.id === item.id);
              return live ? RunSummary.strip().parse(live) : item;
            });
            return { ...m, card: { ...m.card, runs } };
          }
          return m;
        });
      return { ...chat, messages: messages.slice(-(limit ?? 200)), more: messages.length > (limit ?? 200) };
    },
    "chats.create": ({ subject }) => {
      if (subject?.kind === "improve") flow(subject.flowId);
      let chat = state.chats.find((c) => c.messages.length === 0);
      const reused = !!chat;
      if (!chat) {
        const count = ++state.counters.chat;
        const chatId = options.scenario === "first_launch" && count === 1 ? "c1" : `chat-fixture-${count}`;
        chat = {
          chat: {
            id: chatId,
            title: "New chat",
            updatedAt: now(),
            from: "person",
            agent: mainAgent().agent,
            model: mainAgent().model,
            language: state.settings.language,
            waiting: false,
            ...(subject ? { subject } : {}),
          },
          messages: [],
          starters: [
            { index: 0, code: "make_flow", label: { key: "common.makeNewFlow" } },
            { index: 1, code: "status", label: { key: "chat.needsMe" } },
          ],
          more: false,
          turn: { state: "idle", queued: 0 },
          composerText: "",
        };
        state.chats.push(chat);
      }
      chat.chat.updatedAt = now();
      if (subject?.kind === "make") {
        chat.chat.subject = subject;
        chat.messages.push({
          id: `message-fixture-${++state.counters.message}`,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "line",
          line: { key: "chat.tellMe" },
          language: chat.chat.language,
          outside: false,
          chips: [{ kind: "suggestion", index: 0, label: { key: "chat.exampleMake" } }],
        });
      }
      if (subject?.kind === "improve") {
        const selected = flow(subject.flowId);
        chat.chat.subject = subject;
        chat.messages.push({
          id: `message-fixture-${++state.counters.message}`,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "line",
          line: { key: "chat.whatToChange", params: { flow: selected.summary.name } },
          language: chat.chat.language,
          outside: false,
          chips: [
            { kind: "suggestion", index: 0, label: { key: "chat.improveSummary" } },
            ...(selected.summary.schedule.type === "weekdays" && selected.summary.schedule.time === "17:00"
              ? []
              : [{ kind: "suggestion" as const, index: 1, label: { key: "chat.improveWeekday" } }]),
          ],
        });
      }
      return { chatId: chat.chat.id, reused };
    },
    "chats.send": (input) => {
      const chat = find(state.chats, (c) => c.chat.id === input.chatId);
      if (state.settings.agentPermission !== "on")
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      const line =
        "starter" in input ? chat.starters?.find((s) => s.index === input.starter)?.label : undefined;
      const text = "text" in input ? input.text : line && options.lineWords?.(line, chat.chat.language);
      if (!line && !text) throw new RunnerError("invalid_input", "Unknown starter.");
      const messageId = `message-fixture-${++state.counters.message}`;
      if (!chat.messages.some((m) => m.role === "person") && text) chat.chat.title = text.slice(0, 40);
      chat.messages.push({
        id: messageId,
        seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
        at: now(),
        role: "person",
        ...(line
          ? { kind: "line" as const, line, language: chat.chat.language }
          : { kind: "text" as const, text: text ?? "" }),
        outside: "pasted" in input && !!input.pasted,
      });
      chat.chat.updatedAt = now();
      chat.composerText = "";
      const form = chat.messages.some((m) => m.card?.type === "form" && m.card.state === "open");
      const agent = state.agents.find((a) => a.id === chat.chat.agent);
      const turn = form ? "form_open" : agent?.state !== "ready" ? "not_ready" : "queued";
      if (turn === "queued") {
        chat.turn.state = "queued";
        chat.turn.queued++;
      }
      return { messageId, turn };
    },
    "chats.setAgent": ({ chatId, agent: agentId, model }) => {
      const chat = find(state.chats, (c) => c.chat.id === chatId);
      const agent = find(state.agents, (a) => a.id === agentId);
      if (agent.state !== "ready")
        throw new RunnerError("not_allowed", "Agent not ready.", { reason: "agent_not_ready" });
      if (!agent.models?.some((m) => m.id === model))
        throw new RunnerError("invalid_input", "Unknown model.", { reason: "model_unknown" });
      chat.chat.agent = agentId;
      chat.chat.model = model;
      chat.messages.push({
        id: `message-fixture-${++state.counters.message}`,
        seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
        at: now(),
        role: "flowdriven",
        kind: "note",
        line: { key: "chat.agentChanged", params: { agent: agentId, model } },
        language: state.settings.language,
        outside: false,
      });
      audit("chat_agent_changed", { chatId, agent: agentId, model });
      return chat.chat;
    },
    "chats.setComposer": ({ chatId, text }) => {
      find(state.chats, (c) => c.chat.id === chatId).composerText = text;
      return {};
    },
    "chats.delete": ({ chatId }) => {
      const chat = find(state.chats, (c) => c.chat.id === chatId);
      state.chats.splice(state.chats.indexOf(chat), 1);
      audit("chat_deleted", { chatId });
      return { deleted: true };
    },
    "chats.act": (input) => {
      const chat = find(state.chats, (c) => c.chat.id === input.chatId);
      const message = find(chat.messages, (m) => m.id === input.messageId);
      const card = message.card;
      const postSuggestion = () => {
        const chipIndex =
          input.action === "suggestion" &&
          typeof input.values === "object" &&
          input.values !== null &&
          "chip" in input.values
            ? input.values.chip
            : undefined;
        const chip = message.chips?.find((c) => c.kind === "suggestion" && c.index === chipIndex);
        if (!chip || chip.kind !== "suggestion") throw new RunnerError("not_found", "Card not found.");
        if ("text" in chip.label) {
          const sent = handlers["chats.send"]?.({ chatId: input.chatId, text: chip.label.text });
          if (!sent) throw new RunnerError("not_found", "Chat not found.");
          return { posted: [sent.messageId] };
        }
        if (state.settings.agentPermission !== "on")
          throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
        const messageId = `message-fixture-${++state.counters.message}`;
        const words = options.lineWords?.(chip.label, chat.chat.language);
        if (!chat.messages.some((m) => m.role === "person") && words) chat.chat.title = words.slice(0, 40);
        chat.messages.push({
          id: messageId,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "person",
          kind: "line",
          line: chip.label,
          language: chat.chat.language,
          outside: false,
        });
        chat.chat.updatedAt = now();
        chat.composerText = "";
        return { posted: [messageId] };
      };
      if (!card) return postSuggestion();
      const actions: Record<string, string[]> = {
        plan: ["start", "change_plan"],
        ask_run: ["run", "not_now"],
        confirm: ["confirm_flow"],
        inputs_ask: ["use_form", "use_last_answers", "cancel_question"],
        form: ["submit_form", "cancel_question"],
        draft: ["save_flow", "change_draft"],
        change: ["save_change", "cancel_change"],
        schedule: ["set_schedule", "skip_schedule"],
        unschedule: ["turn_off_schedule", "keep_schedule"],
        stop: ["stop_runs", "keep_running"],
        repeat_offer: ["every_time", "only_this_time"],
        run_offer: ["run_now", "not_now", "propose_schedule"],
        choose: ["choose"],
        turn_failed: ["retry_turn"],
      };
      if (
        !actions[card.type]?.includes(input.action) &&
        !(input.action === "suggestion" && message.chips?.some((c) => c.kind === "suggestion"))
      )
        throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
      if (card.state === "flow_deleted")
        throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
      if (card.state === "stale") throw new RunnerError("conflict", "Card stale.", { reason: "card_stale" });
      if (card.state === "replaced")
        throw new RunnerError("conflict", "Card replaced.", { reason: "card_replaced" });
      if (card.state !== "open")
        throw new RunnerError("conflict", "Card answered.", { reason: "card_answered" });
      if (
        ["start", "run", "run_now", "submit_form", "use_last_answers"].includes(input.action) &&
        state.settings.agentPermission !== "on"
      )
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      if (input.action === "suggestion") return postSuggestion();
      if (input.action === "use_form" && card.type === "inputs_ask") {
        const f = flow(card.flowId);
        const known = new Map(card.known.map((item) => [item.label, item.text]));
        const fields = f.inputs.map((item) => ({
          inputId: item.id,
          label: item.label,
          type: item.type,
          required: item.required,
          ...(item.ask ? { ask: item.ask } : {}),
          ...(item.example ? { example: item.example } : {}),
          ...(item.choices ? { choices: item.choices } : {}),
          ...((known.get(item.label) ??
            item.remembered ??
            (item.default?.kind === "value"
              ? item.default.value
              : item.default?.kind === "today"
                ? now().slice(0, 10)
                : undefined)) !== undefined
            ? {
                value:
                  known.get(item.label) ??
                  item.remembered ??
                  (item.default?.kind === "value" ? item.default.value : now().slice(0, 10)),
              }
            : {}),
        }));
        card.state = "answered";
        card.answer = { action: "use_form", at: now() };
        const form: import("@flowdriven/contracts").CardView = {
          type: "form",
          state: "open",
          flowId: card.flowId,
          name: card.name,
          questionId: card.questionId,
          fields,
        };
        const id = `message-fixture-${++state.counters.message}`;
        chat.messages.push({
          id,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: form,
        });
        return { card, posted: [id] };
      }
      if (input.action === "submit_form" && card.type === "form") {
        const submitted = ChatAct.parse({ action: "submit_form", values: input.values });
        if (submitted.action !== "submit_form") throw new Error("Invalid form action");
        const fields = card.fields.flatMap((field) =>
          field.required && !submitted.values.fields[field.inputId]?.trim()
            ? [{ inputId: field.inputId, problem: "empty" as const }]
            : [],
        );
        if (fields.length) return { card, posted: [], fields };
        card.fields = card.fields.map((field) => ({
          ...field,
          value: submitted.values.fields[field.inputId] ?? "",
        }));
        card.state = "answered";
        card.answer = { action: "submit_form", at: now() };
        const f = state.flows.find((item) => item.summary.id === card.flowId);
        if (f) {
          const runId = `run-fixture-${++state.counters.run}`;
          const summary = RunSummary.parse({
            id: runId,
            flowId: card.flowId,
            flowName: card.name,
            flowVersion: f.version,
            flowHash: f.hash,
            source: "chat",
            agent: mainAgent().agent,
            model: mainAgent().model,
            chatId: chat.chat.id,
            versionChanged: false,
            oneTime: false,
            project: "",
            state: "queued",
            startedAt: now(),
          });
          state.runs.push({
            ...summary,
            inputs: [],
            steps: [],
            notes: [],
            skippedStarts: [],
            attemptLog: [],
            approvalIds: [],
            outputs: [],
            usage: [],
            estimatedCostUsd: 0,
            decisionLines: [],
            costLine: { kind: "plan" },
            canRunAgain: true,
            canTryAgain: false,
          });
          const id = `message-fixture-${++state.counters.message}`;
          chat.messages.push({
            id,
            seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
            at: now(),
            role: "flowdriven",
            kind: "card",
            outside: false,
            card: { type: "runs", state: "open", mode: "single", runs: [summary], notStarted: [] },
          });
          return { card, posted: [id] };
        }
        return { card, posted: [] };
      }
      if (input.action === "save_flow" && card.type === "draft") {
        if (card.draft.state === "replaced") {
          throw new RunnerError("conflict", "Draft replaced.", { reason: "card_replaced" });
        }
        const flowId = card.draft.flowId ?? `example.${card.draft.id}`;
        card.draft.state = "saved";
        card.draft.flowId = flowId;
        card.state = "answered";
        card.answer = { action: "save_flow", at: now() };
        const offerMessageId = `message-fixture-${++state.counters.message}`;
        chat.messages.push({
          id: offerMessageId,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "card",
          outside: false,
          language: chat.chat.language,
          line:
            card.draft.schedule.type !== "manual"
              ? { key: "chat.flowSaved" }
              : { key: "chat.flowReady", params: { flow: card.draft.name } },
          card: {
            type: "run_offer",
            state: "open",
            flowId,
            name: card.draft.name,
            schedule: card.draft.schedule,
          },
        });
        return { card, posted: [offerMessageId] };
      }
      if (input.action === "save_change" && card.type === "change") {
        const f = flow(card.draft.flowId ?? "");
        f.hash = `sha256:${(Number.parseInt(f.hash.slice(-8), 16) + 1).toString(16).padStart(64, "0")}`;
        f.confirmed = { hash: f.hash, at: now() };
        f.summary.state = "confirmed";
        for (const [index, step] of card.draft.steps.entries()) {
          if (!f.steps.some((existing) => existing.title === step.title))
            f.steps.push({
              id: `change-${index}`,
              title: step.title,
              kind: "worker",
              asksFirst: step.asksFirst,
              judgedOnly: true,
            });
        }
        for (const touch of card.draft.lists.asksFirst) {
          if (!f.touches.some((existing) => existing.id === touch.id)) f.touches.push(touch);
          if (!f.lists.asksFirst.includes(touch.id)) f.lists.asksFirst.push(touch.id);
        }
        card.draft.state = "saved";
        card.state = "answered";
        card.answer = { action: "save_change", at: now() };
        const id = `message-fixture-${++state.counters.message}`;
        chat.messages.push({
          id,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: chat.chat.language,
          line: { key: "chat.changeSaved" },
        });
        return { card, posted: [id] };
      }
      const starts: import("@flowdriven/contracts").StartOutcome[] = [];
      if (input.action === "confirm_flow" && card.type === "confirm")
        handlers["flows.confirm"]?.(
          FlowsConfirmInput.parse({
            flowId: card.flowId,
            ...(typeof input.values === "object" && input.values !== null ? input.values : {}),
          }),
        );
      if ((input.action === "run" || input.action === "run_now") && "flowId" in card) {
        const result = handlers["flows.start"]?.({ flowId: card.flowId, source: "flows" });
        if (result) starts.push(result);
      }
      if (input.action === "start" && card.type === "plan")
        for (const item of card.items) {
          const result = handlers["flows.start"]?.({ flowId: item.flowId, source: "flows" });
          if (result) starts.push(result);
        }
      if (input.action === "stop_runs" && card.type === "stop")
        for (const item of card.runs) handlers["runs.stop"]?.({ runId: item.runId });
      if (input.action === "set_schedule" && card.type === "schedule") {
        const f = flow(card.flowId);
        const s = card.schedule;
        const schedule =
          s.type === "after" && s.afterFlow
            ? { type: "after" as const, afterFlowId: s.afterFlow.id, whenItsTime: s.whenItsTime }
            : s.type === "weekly" && s.time && s.day
              ? { type: "weekly" as const, time: s.time, day: s.day, whenItsTime: s.whenItsTime }
              : (s.type === "daily" || s.type === "weekdays") && s.time
                ? { type: s.type, time: s.time, whenItsTime: s.whenItsTime }
                : { type: "manual" as const };
        handlers["flows.setSchedule"]?.({ flowId: card.flowId, hash: f.hash, schedule });
      }
      if (card.type === "choose" && input.action === "choose") {
        const option =
          input.values && typeof input.values === "object" && "option" in input.values
            ? input.values.option
            : undefined;
        if (!card.options.some((item) => item.value === option))
          throw new RunnerError("invalid_input", "Unknown option.", { reason: "unknown_action" });
        card.options = card.options.filter((item) => item.value === option);
      }
      card.state = "answered";
      card.answer = { action: CardAction.parse(input.action), at: now() };
      return { card, posted: [], ...(starts.length ? { starts } : {}) };
    },
    "flows.start": ({ flowId, source, ...rest }) => {
      const f = flow(flowId);
      const startId = `start-fixture-${++state.counters.start}`;
      if (source === "again" && "fromRunId" in rest) run(rest.fromRunId);
      if (state.settings.agentPermission !== "on")
        return { outcome: "refused", startId, reason: "permission_off" };
      if (
        f.summary.state !== "confirmed" ||
        f.inputs.some((i) => i.required && !i.default && !i.remembered)
      ) {
        let chat = state.chats.find((c) => c.chat.from === "flowdriven");
        if (!chat) {
          const id = `chat-fixture-${++state.counters.chat}`;
          chat = {
            chat: {
              id,
              title: f.summary.name,
              updatedAt: now(),
              from: "flowdriven",
              agent: mainAgent().agent,
              model: mainAgent().model,
              language: state.settings.language,
              waiting: true,
            },
            messages: [],
            more: false,
            turn: { state: "idle", queued: 0 },
            composerText: "",
          };
          state.chats.push(chat);
        }
        const existing = state.chats
          .flatMap((c) => c.messages.map((message) => ({ c, message })))
          .find(
            ({ message }) =>
              message.card &&
              (message.card.type === "inputs_ask" || message.card.type === "confirm") &&
              message.card.flowId === flowId &&
              message.card.state === "open",
          );
        if (existing)
          return {
            outcome: existing.message.card?.type === "confirm" ? "needs_confirmation" : "asked",
            startId,
            chatId: existing.c.chat.id,
            questionId: existing.message.id,
            reused: true,
          };
        const questionId = `question-fixture-${++state.counters.question}`;
        const card: import("@flowdriven/contracts").CardView =
          f.summary.state === "confirmed"
            ? {
                type: "inputs_ask",
                state: "open",
                flowId,
                name: f.summary.name,
                questionId,
                missing: f.inputs
                  .filter((i) => i.required && !i.default && !i.remembered)
                  .map((i) => ({
                    inputId: i.id,
                    label: i.label,
                    type: i.type,
                    ...(i.ask ? { ask: i.ask } : {}),
                    ...(i.example ? { example: i.example } : {}),
                    ...(i.choices ? { choices: i.choices } : {}),
                  })),
                known: [],
                canUseLast: false,
              }
            : {
                type: "confirm",
                state: "open",
                flowId,
                name: f.summary.name,
                hash: f.hash,
                // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
                then: "start",
              };
        chat.messages.push({
          id: questionId,
          seq: Math.max(-1, ...chat.messages.map((m) => m.seq)) + 1,
          at: now(),
          role: "flowdriven",
          kind: "card",
          card,
          outside: false,
        });
        chat.chat.waiting = true;
        return {
          outcome: f.summary.state === "confirmed" ? "asked" : "needs_confirmation",
          startId,
          chatId: chat.chat.id,
          questionId,
          reused: false,
        };
      }
      f.summary.live = "running";
      const runId = `run-fixture-${++state.counters.run}`;
      state.runs.push({
        id: runId,
        flowId,
        flowName: f.summary.name,
        flowVersion: f.version,
        flowHash: f.hash,
        source,
        agent: mainAgent().agent,
        model: mainAgent().model,
        versionChanged: false,
        oneTime: false,
        project: "",
        state: "queued",
        startedAt: now(),
        inputs: [],
        steps: [],
        notes: [],
        skippedStarts: [],
        attemptLog: [],
        approvalIds: [],
        outputs: [],
        usage: [],
        estimatedCostUsd: 0,
        decisionLines: [],
        costLine: { kind: "plan" },
        canRunAgain: true,
        canTryAgain: false,
      });
      return { outcome: "started", startId, runId };
    },
    "flows.confirm": ({ flowId, hash, onItsOwn, pins }) => {
      const f = flow(flowId);
      if (f.hash !== hash) throw new RunnerError("conflict", "Hash mismatch.", { reason: "hash_mismatch" });
      if (f.manifest.inputs.some((i) => i.type === "secret_ref"))
        throw new RunnerError("not_allowed", "Needs keychain.", { reason: "needs_keychain" });
      if (f.pinsNeeded.some((p) => !pins?.[p.requirementId]))
        throw new RunnerError("invalid_input", "Pins missing.", { reason: "pins_missing" });
      for (const id of onItsOwn) {
        const t = f.touches.find((item) => item.id === id);
        if (!t) throw new RunnerError("invalid_input", "Unknown touch.", { reason: "touch_unknown" });
        if (t.declared === "not_allowed")
          throw new RunnerError("not_allowed", "Never does.", { reason: "never_does" });
        if (["send", "post", "pay", "delete", "merge"].includes(t.effect))
          throw new RunnerError("not_allowed", "Always asks.", { reason: "always_asks" });
        if (
          t.effect !== "read" &&
          (!t.fixedPlace ||
            !t.place ||
            !(
              t.effect === "change"
                ? ["account", "folder"]
                : t.effect === "local_write"
                  ? ["folder"]
                  : ["command"]
            ).includes(t.place.kind))
        )
          throw new RunnerError("not_allowed", "Place not fixed.", { reason: "place_not_fixed" });
      }
      const created: string[] = [],
        kept: string[] = [],
        ended: string[] = [];
      for (const rule of [...state.rules.filter((r) => r.flowId === flowId)]) {
        const t = f.touches.find((item) => item.id === rule.touchId);
        if (
          onItsOwn.includes(rule.touchId) &&
          t?.effect === rule.effect &&
          t.place?.kind === rule.place.kind &&
          t.place.value === rule.place.value
        )
          kept.push(rule.id);
        else {
          state.rules.splice(state.rules.indexOf(rule), 1);
          revokedRules.push(rule);
          ended.push(rule.id);
        }
      }
      for (const t of f.touches) {
        delete t.byRule;
        if (
          onItsOwn.includes(t.id) &&
          t.effect !== "read" &&
          t.place &&
          (t.effect === "change" || t.effect === "local_write" || t.effect === "run_command")
        ) {
          let rule = state.rules.find((r) => r.flowId === flowId && r.touchId === t.id);
          if (!rule) {
            rule = {
              id: `rule-fixture-${++state.counters.start}`,
              flowId,
              touchId: t.id,
              sentence: t.sentence,
              effect: t.effect,
              place: t.place,
              createdAt: now(),
              createdBy: "confirm",
            };
            state.rules.push(rule);
            created.push(rule.id);
          }
          t.byRule = rule.id;
        }
        t.list =
          t.effect === "read" || onItsOwn.includes(t.id)
            ? "on_its_own"
            : t.declared === "not_allowed"
              ? "never"
              : "asks_first";
      }
      f.rules = state.rules.filter((r) => r.flowId === flowId);
      f.lists = {
        onItsOwn: f.touches.filter((t) => t.list === "on_its_own").map((t) => t.id),
        asksFirst: f.touches.filter((t) => t.list === "asks_first").map((t) => t.id),
        never: f.touches.filter((t) => t.list === "never").map((t) => t.id),
      };
      f.confirmed = { hash, at: now() };
      f.summary.state = "confirmed";
      audit("flow_confirmed", { flowId });
      return { flow: f, rules: { created, kept, ended } };
    },
    "flows.setSchedule": ({ flowId, hash, schedule }) => {
      const f = flow(flowId);
      if (f.hash !== hash) throw new RunnerError("conflict", "Hash mismatch.", { reason: "hash_mismatch" });
      if (f.summary.state !== "confirmed" || f.confirmed?.hash !== hash)
        throw new RunnerError("not_allowed", "Flow not confirmed.", { reason: "flow_not_confirmed" });
      if (schedule.type === "after") {
        if (schedule.afterFlowId === flowId)
          throw new RunnerError("invalid_input", "Self schedule.", { reason: "schedule_self" });
        if (!state.flows.some((item) => item.summary.id === schedule.afterFlowId))
          throw new RunnerError("invalid_input", "Missing target.", { reason: "schedule_target_missing" });
        let next: string | undefined = schedule.afterFlowId;
        const visited = new Set([flowId]);
        while (next) {
          if (visited.has(next))
            throw new RunnerError("invalid_input", "Schedule loop.", { reason: "schedule_loop" });
          visited.add(next);
          next = state.flows.find((item) => item.summary.id === next)?.summary.schedule.afterFlow?.id;
        }
      }
      const needsAnswers = f.inputs.some((i) => i.required && !i.default && !i.remembered);
      if (schedule.type !== "manual" && schedule.whenItsTime === "last" && needsAnswers)
        throw new RunnerError("invalid_input", "Answers incomplete.", { reason: "last_answers_incomplete" });
      const view: import("@flowdriven/contracts").ScheduleView = {
        type: schedule.type,
        whenItsTime: schedule.type === "manual" ? "ask" : (schedule.whenItsTime ?? "ask"),
        needsAnswers,
        canUseLast: !needsAnswers,
        ...("time" in schedule
          ? { time: schedule.time, nextAt: new Date(new Date(now()).getTime() + 3_600_000).toISOString() }
          : {}),
        ...("day" in schedule ? { day: schedule.day } : {}),
        ...(schedule.type === "after"
          ? { afterFlow: { id: schedule.afterFlowId, name: flow(schedule.afterFlowId).summary.name } }
          : {}),
      };
      f.summary.schedule = view;
      audit("schedule_changed", { flowId });
      return { schedule: view };
    },
    "flows.tryNextRun": ({ flowId }) => {
      const f = flow(flowId);
      if (f.summary.schedule.type === "manual")
        throw new RunnerError("not_allowed", "No schedule.", { reason: "no_schedule" });
      const start = handlers["flows.start"]?.({ flowId, source: "flows" });
      if (!start) throw new RunnerError("unavailable", "Start unavailable.");
      return start;
    },
    "flows.delete": ({ flowId }) => {
      const f = flow(flowId);
      if (
        state.runs.some(
          (r) =>
            r.flowId === flowId && ["checking", "running", "retrying", "waiting_approval"].includes(r.state),
        )
      )
        throw new RunnerError("conflict", "Flow running.", { reason: "flow_running" });
      for (const r of state.runs.filter(
        (r) => r.flowId === flowId && ["queued", "needs_login", "blocked", "interrupted"].includes(r.state),
      ))
        handlers["runs.stop"]?.({ runId: r.id });
      const schedulesTurnedOff: string[] = [];
      for (const other of state.flows)
        if (other.summary.schedule.afterFlow?.id === flowId) {
          other.summary.schedule = {
            type: "manual",
            whenItsTime: "ask",
            needsAnswers: false,
            canUseLast: false,
          };
          schedulesTurnedOff.push(other.summary.id);
        }
      for (const rule of state.rules.filter((r) => r.flowId === flowId))
        handlers["rules.revoke"]?.({ ruleId: rule.id });
      for (const chat of state.chats)
        for (const m of chat.messages)
          if (m.card && "flowId" in m.card && m.card.flowId === flowId) m.card.state = "flow_deleted";
      for (const skill of state.skills) skill.usedBy = skill.usedBy.filter((item) => item.flowId !== flowId);
      state.flows.splice(state.flows.indexOf(f), 1);
      audit("flow_deleted", { flowId });
      return { deleted: true, schedulesTurnedOff };
    },
    "runs.stop": ({ runId }) => {
      const r = run(runId);
      const changed = [
        "queued",
        "checking",
        "running",
        "retrying",
        "waiting_approval",
        "needs_login",
      ].includes(r.state);
      if (changed) {
        r.state = "stopped";
        r.cause = { code: "stopped" };
        r.endedAt = now();
        r.canTryAgain = false;
        for (const step of r.steps)
          if (["running", "retrying", "waiting_approval"].includes(step.state)) step.state = "stopped";
        for (const d of state.decisions.filter((d) => d.runId === runId && d.state === "pending")) {
          d.state = "expired";
          d.resolvedAt = now();
          d.resolvedVia = "stop";
          d.canAlwaysAllow = false;
        }
        audit("run_stopped", {}, runId);
      }
      return { run: RunSummary.strip().parse(r), changed };
    },
    "approvals.resolveSimilar": ({ runId, group, approvalIds }) => {
      run(runId);
      const decisions = state.decisions.filter(
        (d) => d.runId === runId && d.similarGroup === group && d.state === "pending",
      );
      if (decisions.length !== approvalIds.length || decisions.some((d) => !approvalIds.includes(d.id)))
        throw new RunnerError("conflict", "List changed.", {
          reason: "list_changed",
          params: { ids: decisions.map((d) => d.id).join(",") },
        });
      if (decisions.some((d) => d.kind !== "risky_action" || !["send", "post"].includes(d.riskyAction ?? "")))
        throw new RunnerError("not_allowed", "Not batchable.", { reason: "kind_not_batchable" });
      for (const d of decisions) handlers["approvals.resolve"]?.({ approvalId: d.id, decision: "approve" });
      audit("decisions_batch", { runId, count: decisions.length });
      return { decisions };
    },
    "rules.list": ({ flowId }) =>
      state.rules
        .filter((r) => !flowId || r.flowId === flowId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    "rules.revoke": ({ ruleId }) => {
      const active = state.rules.find((r) => r.id === ruleId);
      const rule = active ?? find(revokedRules, (r) => r.id === ruleId);
      if (active) {
        state.rules.splice(state.rules.indexOf(active), 1);
        revokedRules.push(active);
        const f = state.flows.find((item) => item.summary.id === rule.flowId);
        if (f) {
          f.rules = f.rules.filter((r) => r.id !== ruleId);
          const t = f.touches.find((item) => item.byRule === ruleId);
          if (t) {
            delete t.byRule;
            t.list = "asks_first";
            f.lists.onItsOwn = f.lists.onItsOwn.filter((id) => id !== t.id);
            if (!f.lists.asksFirst.includes(t.id)) f.lists.asksFirst.push(t.id);
          }
        }
        audit("rule_revoked", { ruleId, by: "ask_me_again" });
      }
      return { rule, changed: !!active };
    },
    "activity.summary": ({ filter, before, limit }) => {
      const questions = state.chats
        .filter((c) => c.chat.from === "flowdriven")
        .flatMap((c) =>
          c.messages.flatMap((m) =>
            m.card && (m.card.type === "inputs_ask" || m.card.type === "confirm") && m.card.state === "open"
              ? [
                  {
                    kind: "question" as const,
                    questionId: m.id,
                    questionKind: m.card.type === "inputs_ask" ? ("inputs" as const) : ("confirm" as const),
                    flowId: m.card.flowId,
                    flowName: m.card.name,
                    chatId: c.chat.id,
                    askedAt: m.at,
                  },
                ]
              : [],
          ),
        );
      const decisions = state.decisions
        .filter((d) => d.state === "pending")
        .map((decision) => ({ kind: "decision" as const, decision }));
      const needsYou = [...questions, ...decisions];
      const rows = state.runs
        .filter((r) => !before || r.startedAt < before)
        .map((r) => RunSummary.strip().parse(r))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      const running = rows.filter((r) =>
        ["queued", "checking", "running", "retrying", "waiting_approval"].includes(r.state),
      );
      const earlier = rows
        .filter((r) =>
          filter === "finished"
            ? r.state === "done"
            : filter === "problems"
              ? ["failed", "blocked", "interrupted", "needs_login"].includes(r.state)
              : ["done", "failed", "blocked", "interrupted", "needs_login", "stopped"].includes(r.state),
        )
        .slice(0, limit ?? 200)
        .map((r) => ({ kind: "run" as const, run: r }));
      return { needsYou, needsYouCount: needsYou.length, running, earlier };
    },
    "search.query": ({ text }) => {
      const query = text.trim();
      const q = query.toLocaleLowerCase();
      if (!q) {
        const chats = [...state.chats]
          .sort(
            (a, b) => b.chat.updatedAt.localeCompare(a.chat.updatedAt) || a.chat.id.localeCompare(b.chat.id),
          )
          .slice(0, 5)
          .map((c) => ({
            chatId: c.chat.id,
            title: c.chat.title,
            updatedAt: c.chat.updatedAt,
            outside: false,
          }));
        const flows = [...state.flows]
          .sort(
            (a, b) =>
              a.summary.name.localeCompare(b.summary.name, undefined, { sensitivity: "base" }) ||
              a.summary.id.localeCompare(b.summary.id),
          )
          .slice(0, 200)
          .map((f) => ({ flowId: f.summary.id, name: f.summary.name, summary: f.summary.summary }));
        return { recent: true, chats, flows };
      }

      const chats = [...state.chats]
        .sort(
          (a, b) => b.chat.updatedAt.localeCompare(a.chat.updatedAt) || a.chat.id.localeCompare(b.chat.id),
        )
        .flatMap((c) => {
          const sortedMessages = [...c.messages].sort((a, b) => b.seq - a.seq);
          let matchText: string | undefined;
          let matchOutside = false;
          for (const m of sortedMessages) {
            const candidate = messageSearchText(m);
            if (candidate !== undefined && candidate.toLocaleLowerCase().includes(q)) {
              matchText = candidate;
              matchOutside = Boolean(m.outside);
              break;
            }
          }
          const titleMatches = c.chat.title.toLocaleLowerCase().includes(q);
          if (!titleMatches && matchText === undefined) return [];
          return [
            {
              chatId: c.chat.id,
              title: c.chat.title,
              updatedAt: c.chat.updatedAt,
              ...(matchText !== undefined ? { snippet: buildSearchSnippet(matchText, query) } : {}),
              outside: matchText !== undefined && matchOutside,
            },
          ];
        })
        .slice(0, 20);
      const flows = state.flows
        .filter(
          (f) =>
            f.summary.name.toLocaleLowerCase().includes(q) ||
            f.summary.summary.toLocaleLowerCase().includes(q),
        )
        .sort(
          (a, b) =>
            a.summary.name.localeCompare(b.summary.name, undefined, { sensitivity: "base" }) ||
            a.summary.id.localeCompare(b.summary.id),
        )
        .slice(0, 50)
        .map((f) => ({ flowId: f.summary.id, name: f.summary.name, summary: f.summary.summary }));
      return { recent: false, chats, flows };
    },
    "skills.list": () => state.skills,
    "skills.makeFlow": ({ skillId }) => {
      if (state.settings.agentPermission === "off")
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      const skill = find(state.skills, (s) => s.id === skillId);
      const result = handlers["chats.create"]?.({});
      if (!result) throw new RunnerError("unavailable", "Chat unavailable.");
      const chat = find(state.chats, (c) => c.chat.id === result.chatId);
      chat.chat.subject = { kind: "skill" };
      const id = `message-fixture-${++state.counters.message}`;
      chat.messages.push({
        id,
        seq: 0,
        at: now(),
        role: "person",
        kind: "line",
        line: { key: "chat.makeFromSkill", params: { skill: skill.name } },
        outside: false,
      });
      return { chatId: result.chatId };
    },
    "runner.info": () => {
      if (options.infoError)
        throw new RunnerError("unavailable", "Engine unavailable.", { reason: options.infoError });
      return {
        contractVersion: options.contractVersion ?? CONTRACT_VERSION,
        appVersion: "0.1.0",
        storeVersion: 7,
        mode: "sample",
      };
    },
    "settings.get": () => state.settings,
    "settings.update": ({ patch }) => {
      if (options.failSettingsUpdate) throw new RunnerError("unavailable", "Could not save.");
      if (patch.spendingLimit !== undefined && patch.spendingLimit <= state.settings.spendingLimit)
        throw new RunnerError("invalid_input", "Limit must increase.", {
          reason: "limit_not_above",
          params: { limit: state.settings.spendingLimit },
        });
      if (patch.mainAgent) {
        const agent = state.agents.find((a) => a.id === patch.mainAgent?.agent);
        if (!agent || agent.state !== "ready")
          throw new RunnerError("not_allowed", "Agent is not ready.", { reason: "agent_not_ready" });
        if (!(agent.models ?? []).some((m) => m.id === patch.mainAgent?.model))
          throw new RunnerError("invalid_input", "Unknown model.", { reason: "model_unknown" });
      }
      if (patch.language && !allowedLanguages.includes(patch.language))
        throw new RunnerError("invalid_input", "Unknown language.", { reason: "language_unknown" });
      if (patch.agentPermission === "off") {
        for (const item of state.runs.filter((r) =>
          ["queued", "checking", "running", "waiting_approval", "retrying", "needs_login"].includes(r.state),
        )) {
          item.state = "stopped";
          item.cause = { code: "permission_off" };
          item.endedAt = now();
          item.canTryAgain = false;
          for (const step of item.steps)
            if (["running", "retrying", "waiting_approval"].includes(step.state)) step.state = "stopped";
          for (const decision of state.decisions.filter(
            (d) => d.runId === item.id && d.state === "pending",
          )) {
            decision.state = "expired";
            decision.resolvedAt = now();
            decision.resolvedVia = "permission_off";
            decision.canAlwaysAllow = false;
          }
        }
        audit("permission_changed", { source: "window", value: "off" });
      }
      for (const [key, value] of Object.entries(patch)) {
        const old = state.settings[key as keyof typeof state.settings];
        if (JSON.stringify(old) !== JSON.stringify(value))
          audit("setting_changed", { key, old: JSON.stringify(old), value: JSON.stringify(value) });
      }
      if (patch.agentPermission === "on" && state.settings.agentPermission !== "on")
        audit("permission_changed", { source: "window", value: "on" });
      const { keeper, ...rest } = patch;
      Object.assign(state.settings, rest);
      if (patch.spendingLimit !== undefined) {
        state.settings.spendingLimit = Math.round(patch.spendingLimit * 100) / 100;
        state.settings.spending.limitUsd = state.settings.spendingLimit;
        state.settings.spending.state =
          state.settings.spending.spentUsd >= state.settings.spendingLimit
            ? "reached"
            : state.settings.spending.spentUsd >= state.settings.spendingLimit * 0.8
              ? "warning"
              : "ok";
        if (state.settings.spending.spentUsd < state.settings.spendingLimit)
          for (const d of state.decisions.filter((a) => a.kind === "budget_raise" && a.state === "pending")) {
            d.state = "approved";
            d.resolvedAt = now();
            d.resolvedVia = "window";
          }
        audit("limit_raised", { limit: state.settings.spendingLimit });
      }
      if (keeper) {
        const { quotaLines, ...other } = keeper;
        Object.assign(state.settings.keeper, other);
        if (quotaLines) Object.assign(state.settings.keeper.quotaLines, quotaLines);
      }
      return state.settings;
    },
    "flows.list": () =>
      state.flows.map((item) => item.summary).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    "flows.get": ({ flowId }) => flow(flowId),
    "flows.import": () => {
      throw new RunnerError("unavailable", "Import needs the engine.");
    },
    "runs.list": (input) =>
      state.runs
        .filter(
          (r) =>
            (!input.flowId || r.flowId === input.flowId) &&
            (!input.state || r.state === input.state) &&
            (!input.source || r.source === input.source) &&
            (!input.before || r.startedAt < input.before),
        )
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, input.limit ?? 200)
        .map((r) => RunSummary.strip().parse(r)),
    "runs.status": ({ runId }) => {
      const current = run(runId);
      return { ...current, canRunAgain: state.flows.some((flow) => flow.summary.id === current.flowId) };
    },
    "runs.report": ({ runId }) => {
      const r = run(runId);
      return r.report
        ? { ...r.report, decisionLines: r.decisionLines }
        : { runId, lines: [], decisionLines: r.decisionLines, result: { kind: flow(r.flowId).result.kind } };
    },
    "runs.export": ({ runId }) => {
      const r = run(runId);
      const secretIds = new Set(
        state.flows
          .find((f) => f.summary.id === r.flowId)
          ?.manifest.inputs.filter((i) => i.type === "secret_ref")
          .map((i) => i.id) ?? [],
      );
      const secrets = r.inputs.filter((i) => secretIds.has(i.id) && i.value).map((i) => i.value);
      const clean = (text: string) =>
        secrets
          .reduce((value, secret) => value.replaceAll(secret, "[hidden]"), text)
          .replace(/\b(?:sk-|ghp_)[A-Za-z0-9_-]+/g, "[hidden]")
          .replace(/Bearer\s+\S+/gi, "[hidden]")
          .replace(
            /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu,
            (character) =>
              `[U+${character.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")} hidden character]`,
          );
      return {
        language: state.settings.language,
        flowName: clean(r.flowName),
        startedAt: r.startedAt,
        ...(r.endedAt ? { endedAt: r.endedAt } : {}),
        state: r.state,
        ...(r.cause ? { cause: r.cause } : {}),
        summary: (r.report?.lines ?? []).map((text) => ({ text: clean(text), outside: false })),
        steps: r.steps.map((s) => ({ title: clean(s.title), state: s.state, outside: s.outside ?? false })),
        decisionLines: r.decisionLines.map((line) => ({
          ...line,
          ...(line.params
            ? {
                params: Object.fromEntries(
                  Object.entries(line.params).map(([key, value]) => [
                    key,
                    typeof value === "string" ? clean(value) : value,
                  ]),
                ),
              }
            : {}),
        })),
        ...(r.answer ? { answer: { lines: r.answer.lines.map(clean), values: {} } } : {}),
      };
    },
    "runs.resume": ({ runId }) => {
      const r = run(runId);
      if (!isResumable(r.state))
        throw new RunnerError("not_allowed", "Run cannot resume.", { reason: "not_resumable" });
      if (state.settings.agentPermission !== "on")
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      if (!state.flows.some((f) => f.summary.id === r.flowId))
        throw new RunnerError("not_allowed", "Flow deleted.", { reason: "flow_deleted" });
      if ((r.state === "needs_login" || r.state === "blocked") && state.resumeBlockers[r.id])
        return { outcome: "still_stuck", run: RunSummary.strip().parse(r) };
      r.state = "running";
      r.canTryAgain = false;
      for (const step of r.steps)
        if (step.state === "failed" || step.state === "interrupted") step.state = "pending";
      delete r.cause;
      delete r.endedAt;
      audit("run_resumed", {}, r.id);
      return { outcome: "resumed", run: RunSummary.strip().parse(r) };
    },
    "approvals.list": (input) => {
      return state.decisions
        .filter(
          (d) =>
            (!input.state || d.state === input.state) &&
            (!input.runId || d.runId === input.runId) &&
            (!input.flowId || d.flowId === input.flowId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    "approvals.resolve": (input) => {
      const d = find(state.decisions, (a) => a.id === input.approvalId);
      if (d.state === "expired")
        throw new RunnerError("conflict", "Decision expired.", { reason: "decision_expired" });
      if (d.state !== "pending")
        throw new RunnerError("conflict", "Already answered.", {
          reason: "already_answered",
          params: { via: d.resolvedVia ?? "window" },
        });
      if (d.kind === "budget_raise")
        throw new RunnerError("not_allowed", "Raise limit in settings.", { reason: "raise_in_settings" });
      if (input.decision === "edit") {
        if (!d.editable || !["email", "text"].includes(d.payload.kind))
          throw new RunnerError("invalid_input", "Cannot edit.", { reason: "edit_not_allowed" });
        if (!input.editedText?.trim())
          throw new RunnerError("invalid_input", "Empty text.", { reason: "empty_text" });
        if (
          [input.editedText, input.editedSubject ?? ""].some((text) =>
            /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(text),
          )
        )
          throw new RunnerError("invalid_input", "Hidden characters.", { reason: "hidden_characters" });
        d.editedText = input.editedText;
        if (input.editedSubject) d.editedSubject = input.editedSubject;
      }
      if (input.decision === "always_allow") {
        if (d.kind !== "risky_action" || d.effect !== "change")
          throw new RunnerError("not_allowed", "Always asks.", { reason: "always_asks" });
        const heldTouch = state.decisionTouches[d.id];
        if (
          !heldTouch ||
          !d.fixedPlace ||
          !d.place ||
          !d.flowId ||
          d.outside ||
          !["account", "folder"].includes(d.place.kind)
        )
          throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
        const confirmedFlow = flow(d.flowId);
        const declared = confirmedFlow.manifest.touches?.find((item) => item.id === heldTouch.id);
        if (
          !confirmedFlow.confirmed ||
          !declared ||
          declared.effect !== "change" ||
          declared.place?.kind !== d.place.kind ||
          declared.place.value !== d.place.value ||
          (d.runId && run(d.runId).flowHash !== confirmedFlow.confirmed.hash)
        )
          throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
        const existing = state.rules.find(
          (rule) =>
            rule.flowId === d.flowId &&
            rule.touchId === heldTouch.id &&
            rule.effect === "change" &&
            rule.place.kind === d.place?.kind &&
            rule.place.value === d.place.value,
        );
        const rule = existing ?? {
          id: `rule-fixture-${++state.counters.start}`,
          flowId: d.flowId,
          touchId: heldTouch.id,
          sentence: heldTouch.sentence,
          effect: "change" as const,
          place: d.place,
          createdAt: now(),
          createdBy: "always_allow" as const,
        };
        if (!existing) state.rules.push(rule);
        const f = flow(d.flowId);
        if (!f.rules.some((item) => item.id === rule.id)) f.rules.push(rule);
        const touch = f.touches.find((item) => item.id === heldTouch.id);
        if (touch) {
          touch.byRule = rule.id;
          touch.list = "on_its_own";
          f.lists.asksFirst = f.lists.asksFirst.filter((id) => id !== touch.id);
          if (!f.lists.onItsOwn.includes(touch.id)) f.lists.onItsOwn.push(touch.id);
        }
        d.ruleId = rule.id;
      }
      if (input.decision === "another_way") d.anotherWayText = input.anotherWayText;
      d.state =
        input.decision === "another_way"
          ? "another_way"
          : input.decision === "approve"
            ? "approved"
            : input.decision === "edit"
              ? "approved_edited"
              : input.decision === "reject"
                ? "rejected"
                : "allowed_always";
      d.canAlwaysAllow = false;
      d.resolvedAt = now();
      d.resolvedVia = "window";
      if (d.runId) {
        const r = run(d.runId);
        const step = r.steps.find((s) => s.stepId === d.stepId);
        if (step && input.decision === "reject") step.state = "skipped";
        r.decisionLines.push(
          input.decision === "another_way"
            ? { key: "report.anotherWay", params: { text: input.anotherWayText ?? "" } }
            : {
                key:
                  input.decision === "reject"
                    ? "report.youSaidNo"
                    : input.decision === "edit"
                      ? "report.youApprovedEdited"
                      : "report.youApproved",
                params: { title: d.stepTitle ?? d.summary },
              },
        );
        if (
          r.state === "waiting_approval" &&
          state.settings.agentPermission === "on" &&
          !state.decisions.some((a) => a.runId === r.id && a.state === "pending")
        )
          r.state = "running";
      }
      audit("decision_made", { decision: d.state }, d.runId);
      return {
        decision: d,
        stepWaiting: state.decisions.filter(
          (a) => a.runId === d.runId && a.stepId === d.stepId && a.state === "pending",
        ).length,
        ...(d.ruleId ? { ruleId: d.ruleId } : {}),
      };
    },
    "approvals.answer": ({ approvalId, picks }) => {
      const d = find(state.decisions, (a) => a.id === approvalId);
      if (d.state === "expired")
        throw new RunnerError("conflict", "Decision expired.", { reason: "decision_expired" });
      if (d.state !== "pending")
        throw new RunnerError("conflict", "Already answered.", { reason: "already_answered" });
      if (d.payload.kind !== "choice") throw new RunnerError("invalid_input", "Not a choice.");
      if (picks.length > d.payload.maxPick)
        throw new RunnerError("invalid_input", "Too many picks.", {
          reason: "too_many_picks",
          params: { max: d.payload.maxPick },
        });
      if (
        new Set(picks).size !== picks.length ||
        picks.some((p) => d.payload.kind === "choice" && !d.payload.options.some((o) => o.key === p))
      )
        throw new RunnerError("invalid_input", "Unknown pick.", { reason: "unknown_pick" });
      d.state = "approved";
      d.picks = picks;
      d.resolvedAt = now();
      d.resolvedVia = "window";
      if (d.runId) {
        const r = run(d.runId);
        const step = r.steps.find((s) => s.stepId === d.stepId);
        if (step) step.state = picks.length ? "passed" : "skipped";
        if (
          r.state === "waiting_approval" &&
          state.settings.agentPermission === "on" &&
          !state.decisions.some((a) => a.runId === r.id && a.state === "pending")
        )
          r.state = "running";
      }
      audit("decision_made", { decision: d.state }, d.runId);
      return { decision: d };
    },
    "audit.list": (input) =>
      state.audit
        .filter((a) => (!input.runId || a.runId === input.runId) && (!input.afterId || a.id > input.afterId))
        .slice(0, input.limit ?? 200),
    "readiness.check": ({ flowId }) => {
      const f = flow(flowId);
      if (state.readiness[flowId]) return state.readiness[flowId];
      const items = f.manifest.requirements.map((requirement) => ({
        requirementId: requirement.id,
        name: requirement.ref,
        type: requirement.type,
        why: requirement.why,
        required: requirement.required,
        sensitive: requirement.sensitive,
        state: "unchecked" as const,
        route: requirement.routes[0] ?? { via: "native", risk: "official" as const },
        autoInstall: "guided" as const,
        guide: { steps: [`Set up ${requirement.ref}.`], commands: [], verified: false },
        checkedAt: now(),
      }));
      return {
        flowId,
        flowName: f.summary.name,
        checkedAt: now(),
        ready: items.every((item) => !item.required),
        items,
      };
    },
    "readiness.install": ({ flowId }) => {
      flow(flowId);
      throw new RunnerError("unavailable", "Installation needs the engine.");
    },
    "triggers.list": ({ flowId }) => statuses(flowId),
    "triggers.setEnabled": ({ flowId, index, enabled, hash }) => {
      const f = flow(flowId);
      const trigger = statuses(flowId).find((t) => t.index === index);
      if (!trigger) throw new RunnerError("not_found", "Trigger not found.");
      if (enabled && (hash !== f.hash || !trigger.canEnable))
        throw new RunnerError("invalid_input", "Trigger cannot be enabled.");
      if (enabled) state.triggerSwitches[`${flowId}#${index}`] = { hash };
      else delete state.triggerSwitches[`${flowId}#${index}`];
      return find(statuses(flowId), (t) => t.index === index);
    },
  };
  return {
    state,
    calls,
    async call<N extends LiveOperationName>(name: N, input: OperationInput<N>): Promise<OperationOutput<N>> {
      calls.push({ operation: name, input });
      if (!Object.hasOwn(operations, name)) throw new RunnerError("invalid_input", "Unknown operation.");
      const operation = operations[name];
      if ("retired" in operation)
        throw new RunnerError("unavailable", "Operation retired.", { reason: "retired" });
      if (name === "settings.update" && typeof input === "object" && input !== null && "patch" in input) {
        const patch = input.patch as { spendingLimit?: number };
        if (typeof patch?.spendingLimit === "number" && patch.spendingLimit > 10000)
          throw new RunnerError("invalid_input", "Limit too high.", { reason: "limit_too_high" });
      }
      if (
        name === "approvals.resolve" &&
        typeof input === "object" &&
        input !== null &&
        "decision" in input &&
        input.decision === "edit" &&
        "editedText" in input &&
        typeof input.editedText === "string" &&
        !input.editedText.trim()
      )
        throw new RunnerError("invalid_input", "Empty text.", { reason: "empty_text" });
      const parsed = operation.input.safeParse(input);
      if (!parsed.success) throw new RunnerError("invalid_input", "Invalid input.");
      const handler = handlers[name] as ((value: OperationInput<N>) => OperationOutput<N>) | undefined;
      if (!handler) throw new RunnerError("unavailable", "Not available yet.");
      const result = handler(parsed.data as OperationInput<N>);
      if (name !== "agents.list" && operation.writes.length)
        for (const listener of listeners)
          listener({ type: "changed", topics: [...operation.writes] as RunnerTopic[] });
      return structuredClone(result);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
  };
}
