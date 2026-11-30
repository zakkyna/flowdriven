import {
  CardView,
  ChatSummary,
  ChatView,
  type OperationInput,
  RunnerError,
  type RunnerTopic,
} from "@flowdriven/contracts";
import { parseManifest } from "@flowdriven/sdk";
import { parseFlowYaml } from "@flowdriven/sdk/node";
import { AGENT_CATALOG, type CatalogEntry } from "../agents/catalog.ts";
import type { createAgentRegistry } from "../agents/registry.ts";
import { nothingWaitingMessage, type StatusSnapshot } from "../assistant/cards.ts";
import { buildContext, renderPrompt } from "../assistant/context.ts";
import { INTENT_JSON_SCHEMA } from "../assistant/intents.ts";
import { type Brain, createTurns } from "../assistant/turn.ts";
import type { ChatRow, MessageRow, Store, StoredAgentRow } from "../storage.ts";
import { toDecision } from "./map-decision.ts";
import { toFlowDetail } from "./map-flow.ts";
import { appLanguage, readSettings } from "./settings.ts";

type ChatHandlerDeps = {
  store: Store;
  brain?: Brain;
  registry: ReturnType<typeof createAgentRegistry>;
  catalog: CatalogEntry[];
  languages: readonly string[];
  now: () => Date;
  newId: (prefix: string) => string;
  markChanged?: (topic: RunnerTopic) => void;
};

function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function catalogDefaultModel(entry: CatalogEntry, version?: string): string {
  const keys = Object.keys(entry.models).sort(compareVersions);
  const matching = version ? keys.filter((k) => compareVersions(k, version) <= 0).at(-1) : undefined;
  const list = entry.models[matching ?? keys[0] ?? ""] ?? [];
  return list.find((m) => m.isDefault)?.id ?? list.at(0)?.id ?? "sonnet-5.5";
}

function defaultModelFor(entry: CatalogEntry, row: StoredAgentRow | undefined): string {
  const list = row?.models?.list;
  if (list?.length) return list.find((m) => m.isDefault)?.id ?? list[0]?.id ?? catalogDefaultModel(entry);
  return catalogDefaultModel(entry, row?.version);
}

function modelDisplayName(catalog: CatalogEntry[], agentId: string, modelId: string): string {
  for (const source of [catalog, AGENT_CATALOG]) {
    const entry = source.find((item) => item.id === agentId);
    if (!entry) continue;
    for (const models of Object.values(entry.models)) {
      const match = models.find((m) => m.id === modelId);
      if (match) return match.name;
    }
  }
  return modelId;
}

export function createChatHandlers({
  store,
  brain,
  registry,
  catalog,
  languages,
  now,
  newId,
  markChanged,
}: ChatHandlerDeps) {
  const turns = createTurns(brain);
  const starters = () => [
    { index: 0, label: { key: "common.makeNewFlow" }, code: "make_flow" as const },
    { index: 1, label: { key: "chat.needsMe" }, code: "status" as const },
  ];
  const resolveInitialAgent = (): {
    agent: string;
    model: string;
    fallbackNote?: { main: string; agent: string };
  } => {
    const main = readSettings(store, now(), languages).mainAgent;
    const firstReady = catalog.find((entry) => store.getHarnessState(entry.id)?.state === "ready");
    if (main !== null) {
      const mainRow = store.getHarnessState(main.agent);
      if (mainRow?.state === "ready") {
        const listed = mainRow.models?.list;
        const entry = catalog.find((item) => item.id === main.agent);
        const model =
          listed?.length && !listed.some((m) => m.id === main.model)
            ? (listed.find((m) => m.isDefault)?.id ??
              listed[0]?.id ??
              (entry ? catalogDefaultModel(entry, mainRow.version) : main.model))
            : main.model;
        return { agent: main.agent, model };
      }
      if (firstReady) {
        return {
          agent: firstReady.id,
          model: defaultModelFor(firstReady, store.getHarnessState(firstReady.id)),
          fallbackNote: { main: main.agent, agent: firstReady.id },
        };
      }
      return { agent: main.agent, model: main.model };
    }
    if (firstReady) {
      return {
        agent: firstReady.id,
        model: defaultModelFor(firstReady, store.getHarnessState(firstReady.id)),
      };
    }
    const fallbackEntry = catalog.find((entry) => entry.id === "claude-code") ?? catalog[0];
    if (!fallbackEntry) return { agent: "claude-code", model: "sonnet-5.5" };
    return {
      agent: fallbackEntry.id,
      model: defaultModelFor(fallbackEntry, store.getHarnessState(fallbackEntry.id)),
    };
  };

  const toChatSummary = (chat: ChatRow) => {
    const waiting = store.listQuestions().some((q) => q.chatId === chat.id && q.state === "open");
    return ChatSummary.parse({
      id: chat.id,
      title: chat.title,
      updatedAt: chat.updatedAt,
      from: chat.from,
      agent: chat.agent,
      model: chat.model,
      language: chat.language,
      waiting,
    });
  };

  const toMessageView = (row: MessageRow) => {
    let card: unknown;
    if (row.card) {
      if (
        row.card.type === "decision" &&
        "approvalId" in row.card &&
        typeof row.card.approvalId === "string"
      ) {
        const approval = store.getApproval(row.card.approvalId);
        const run = approval ? store.getRun(approval.runId) : undefined;
        if (approval && run) {
          card = {
            type: "decision" as const,
            state: row.card.state,
            ...(row.card.answer ? { answer: row.card.answer } : {}),
            decision: toDecision(approval, run, store),
          };
        }
      } else if (
        row.card.type === "change" &&
        "draftId" in row.card &&
        typeof row.card.draftId === "string"
      ) {
        const draft = store.getDraft(row.card.draftId);
        if (draft) {
          const yaml = draft.files["flow.yaml"];
          const parsed = yaml ? parseManifest(parseFlowYaml(yaml)) : undefined;
          const detail = parsed?.ok
            ? toFlowDetail(
                {
                  id: parsed.manifest.id,
                  version: parsed.manifest.version,
                  hash: draft.hash,
                  manifest: parsed.manifest,
                  files: draft.files,
                  registeredAt: draft.createdAt,
                },
                store,
              )
            : undefined;
          const touches = detail?.touches ?? [];
          const stale =
            draft.flowId !== undefined && draft.baseHash !== store.getFlowHead(draft.flowId)?.headHash;
          card = {
            type: "change",
            state: stale ? "stale" : row.card.state,
            draft: {
              id: draft.id,
              kind: draft.kind,
              state: stale ? "stale" : draft.state,
              name: draft.name,
              nameAdjusted: draft.nameAdjusted,
              ...(draft.flowId ? { flowId: draft.flowId } : {}),
              steps: detail?.steps.map(({ title, asksFirst }) => ({ title, asksFirst })) ?? [],
              inputs: detail?.inputs ?? [],
              result: detail?.result.kind ?? "report",
              schedule: draft.schedule
                ? {
                    type: draft.schedule.type,
                    ...(draft.schedule.time ? { time: draft.schedule.time } : {}),
                    ...(draft.schedule.day ? { day: draft.schedule.day } : {}),
                    ...(draft.schedule.afterFlowId
                      ? {
                          afterFlow: {
                            id: draft.schedule.afterFlowId,
                            name:
                              store.getFlowHead(draft.schedule.afterFlowId)?.name ??
                              draft.schedule.afterFlowId,
                          },
                        }
                      : {}),
                    whenItsTime: draft.schedule.whenItsTime,
                    needsAnswers: false,
                    canUseLast: false,
                  }
                : { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
              lists: {
                onItsOwn: touches
                  .filter((touch) => draft.lists.onItsOwn.includes(touch.id))
                  .map((touch) => ({ ...touch, list: "on_its_own" })),
                asksFirst: touches
                  .filter((touch) => draft.lists.asksFirst.includes(touch.id))
                  .map((touch) => ({ ...touch, list: "asks_first" })),
                never: touches
                  .filter((touch) => draft.lists.never.includes(touch.id))
                  .map((touch) => ({ ...touch, list: "never" })),
              },
              outside: draft.outside,
              assumptions: draft.assumptions,
            },
          };
        }
      } else {
        const head =
          row.card.type === "confirm" && "flowId" in row.card && typeof row.card.flowId === "string"
            ? store.getFlowHead(row.card.flowId)
            : undefined;
        const parsed = CardView.safeParse(
          head?.deletedAt ? { ...row.card, state: "flow_deleted" } : row.card,
        );
        if (parsed.success) card = parsed.data;
      }
    }
    return {
      id: row.id,
      seq: row.seq,
      at: row.at,
      role: row.role,
      kind: row.kind,
      outside: row.outside,
      ...(row.text === undefined ? {} : { text: row.text }),
      ...(row.line === undefined ? {} : { line: row.line }),
      ...(row.result === undefined ? {} : { result: row.result }),
      ...(card === undefined ? {} : { card }),
      ...(row.chips === undefined ? {} : { chips: row.chips }),
      ...(row.language === undefined ? {} : { language: row.language }),
    };
  };

  return {
    stop: turns.stop,
    create(input: OperationInput<"chats.create">) {
      if (input.subject?.kind === "improve") {
        const flow = store.getFlow(input.subject.flowId);
        const head = store.getFlowHead(input.subject.flowId);
        if (!flow || head?.deletedAt)
          throw new RunnerError("not_found", "Flow not found.", { reason: "flow_deleted" });
      }
      const at = now().toISOString();
      const language = appLanguage(store, languages);
      const initial = resolveInitialAgent();
      return store.transaction(() => {
        const existing = store.listChats().find((chat) => store.listMessages(chat.id).length === 0);
        let chatId: string;
        let reused = false;
        if (existing) {
          reused = true;
          chatId = existing.id;
          const { subject: _previousSubject, ...base } = existing;
          store.putChat({
            ...base,
            updatedAt: at,
            agent: initial.agent,
            model: initial.model,
            agentSource: "main_default",
            language,
            languageSource: "app",
            ...(input.subject ? { subject: input.subject } : {}),
          });
        } else {
          chatId = newId("chat");
          store.putChat({
            id: chatId,
            title: "",
            titleSource: "default",
            createdAt: at,
            updatedAt: at,
            from: "person",
            language,
            languageSource: "app",
            agent: initial.agent,
            model: initial.model,
            agentSource: "main_default",
            ...(input.subject ? { subject: input.subject } : {}),
          });
        }
        if (initial.fallbackNote) {
          store.putMessage({
            id: newId("msg"),
            chatId,
            seq: 1,
            at,
            role: "flowdriven",
            kind: "note",
            line: { key: "chat.mainAgentNotReady", params: initial.fallbackNote },
            language,
            outside: false,
          });
        }
        if (input.subject) {
          const isMake = input.subject.kind === "make";
          const flow = input.subject.kind === "improve" ? store.getFlow(input.subject.flowId) : undefined;
          const manifest = flow?.manifest as { name?: string } | undefined;
          const schedule = flow ? store.getSchedule(flow.id) : undefined;
          const chipKeys = isMake
            ? ["chat.exampleMake"]
            : [
                "chat.improveSummary",
                ...(schedule?.type === "weekdays" && schedule.time === "17:00"
                  ? []
                  : ["chat.improveWeekday"]),
              ];
          store.putMessage({
            id: newId("msg"),
            chatId,
            seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
            at,
            role: "flowdriven",
            kind: "line",
            outside: false,
            language,
            line: isMake
              ? { key: "chat.tellMe" }
              : { key: "chat.whatToChange", params: { flow: manifest?.name ?? "" } },
            chips: chipKeys.map((key, index) => ({ kind: "suggestion", index, label: { key } })),
          });
        }
        return { chatId, reused };
      });
    },

    list() {
      return store
        .listChats()
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(toChatSummary);
    },
    setComposer(input: OperationInput<"chats.setComposer">) {
      const chat = store.getChat(input.chatId);
      if (!chat) throw new RunnerError("invalid_input", "Chat not found.");
      store.putChat({ ...chat, composerText: input.text });
      return {};
    },
    send(input: OperationInput<"chats.send">) {
      const chat = store.getChat(input.chatId);
      if (!chat) throw new RunnerError("not_found", "Chat not found.");
      const starter = "starter" in input ? starters()[input.starter] : undefined;
      if ("starter" in input && !starter) throw new RunnerError("invalid_input", "Unknown starter.");
      const text = "text" in input ? input.text : "";
      const at = now().toISOString();
      const id = newId("msg");
      store.transaction(() => {
        const title =
          chat.titleSource === "default" && text
            ? { title: text.slice(0, 40), titleSource: "first_message" as const }
            : {};
        store.putChat({
          ...chat,
          ...title,
          updatedAt: at,
          composerText: "",
          ...(starter?.code === "make_flow" ? { subject: { kind: "make" } } : {}),
        });
        store.putMessage({
          id,
          chatId: chat.id,
          seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
          at,
          role: "person",
          kind: starter ? "line" : "text",
          outside: "pasted" in input && input.pasted === true,
          ...(starter
            ? { line: starter.label, fromChip: true, language: chat.language }
            : {
                text,
                pasted: "pasted" in input && input.pasted === true,
                turn: {
                  state: "queued",
                  agent: chat.agent,
                  model: chat.model,
                  queuedAt: at,
                  attempts: 0,
                  outsideInContext: false,
                },
              }),
        });
      });
      markChanged?.("chats");
      if (starter) {
        if (starter.code === "make_flow") {
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: chat.language,
            line: { key: "chat.tellMe" },
            chips: [{ kind: "suggestion", index: 0, label: { key: "chat.exampleMake" } }],
          });
        } else {
          const msg = nothingWaitingMessage(chat.language);
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            ...msg,
          });
        }
      } else {
        turns.enqueue({
          chatId: chat.id,
          start() {
            const currentChat = store.getChat(chat.id) ?? chat;
            const allMessages = store.listMessages(chat.id);
            const message = allMessages.find((item) => item.id === id);
            if (!message) return undefined;
            const allFlows = store.listFlows();
            const activeFlows = allFlows.filter((flow) => !store.getFlowHead(flow.id)?.deletedAt);
            const openQuestions = store.listQuestions().filter((q) => q.state === "open");
            const pendingApprovals = store.listApprovals({ state: "pending" });
            const allRuns = store.listRuns();
            const context = buildContext({
              chat: currentChat,
              messages: allMessages.filter((item) => item.seq <= message.seq),
              flows: activeFlows,
              remembered: allFlows.flatMap((flow) => store.listRemembered(flow.id)),
              runs: allRuns,
              decisions: pendingApprovals,
              now: now(),
            });
            store.putMessage({
              ...message,
              turn: {
                ...(message.turn as object),
                state: "running",
                startedAt: now().toISOString(),
                attempts: 1,
                outsideInContext: context.hasOutside,
              },
            });
            const flowNameOf = (flowId: string) => {
              const head = store.getFlowHead(flowId);
              if (head?.name) return head.name;
              const flow = store.getFlow(flowId);
              const manifest = flow?.manifest as { name?: string } | undefined;
              return manifest?.name ?? flowId;
            };
            const flowNames = activeFlows
              .map((flow) => (flow.manifest as { name?: string } | undefined)?.name)
              .filter((name): name is string => typeof name === "string" && name.length > 0);
            const statusSnapshot: StatusSnapshot = {
              needsYou: [
                ...openQuestions.map((q) => ({
                  kind: "question" as const,
                  title: flowNameOf(q.flowId),
                  chatId: q.chatId,
                })),
                ...pendingApprovals.map((a) => ({
                  kind: "decision" as const,
                  title: a.summary,
                  runId: a.runId,
                  ...(a.chatId ? { chatId: a.chatId } : {}),
                })),
              ],
              running: allRuns
                .filter((r) =>
                  ["queued", "checking", "running", "retrying", "waiting_approval"].includes(r.state),
                )
                .map((r) => ({ runId: r.id, flowName: r.flowName ?? flowNameOf(r.flowId) })),
              problems: allRuns
                .filter((r) => ["needs_login", "blocked", "failed", "interrupted"].includes(r.state))
                .map((r) => ({ runId: r.id, flowName: r.flowName ?? flowNameOf(r.flowId) })),
            };
            const openCards = allMessages
              .filter((m) => m.card?.state === "open")
              .map((m) => {
                const rawCard = m.card as { type?: string; state?: string; flowId?: unknown };
                return {
                  type: rawCard.type ?? "",
                  state: rawCard.state ?? "open",
                  ...(typeof rawCard.flowId === "string" ? { flowId: rawCard.flowId } : {}),
                };
              });
            return {
              call: {
                chatId: chat.id,
                agent: currentChat.agent,
                model: currentChat.model,
                tools: [],
                schema: INTENT_JSON_SCHEMA,
                text: renderPrompt(context, appLanguage(store, languages)),
                parts: context.parts,
              },
              messageId: id,
              personText: text,
              fromChip: message.fromChip === true,
              outsideInContext: context.hasOutside,
              chatLanguage: currentChat.language,
              registeredLanguages: languages,
              intentState: {
                flows: allFlows.map((flow) => {
                  const manifest = flow.manifest as { name?: string; inputs?: { id?: string }[] } | undefined;
                  const deletedAt = store.getFlowHead(flow.id)?.deletedAt;
                  return {
                    id: flow.id,
                    ...(manifest?.name ? { name: manifest.name } : {}),
                    inputs:
                      manifest?.inputs
                        ?.map((item) => item.id)
                        .filter((item): item is string => typeof item === "string") ?? [],
                    ...(deletedAt ? { deletedAt } : {}),
                  };
                }),
                agent: currentChat.agent,
                openQuestions: openQuestions.map((q) => ({ id: q.id, flowId: q.flowId, state: q.state })),
                openCards,
              },
              activeFlowCount: store.listFlowHeads().filter((head) => !head.deletedAt).length,
              flowNames,
              statusSnapshot,
              starterChips: starters().map((s) => ({
                kind: "suggestion" as const,
                index: s.index,
                label: s.label,
              })),
            };
          },
          onAttempt(attempt) {
            const message = store.listMessages(chat.id).find((item) => item.id === id);
            if (!message) return;
            store.putMessage({
              ...message,
              turn: {
                ...(message.turn as object),
                attempts: attempt,
              },
            });
          },
          complete(outcome) {
            const current = store.getChat(chat.id);
            const message = store.listMessages(chat.id).find((item) => item.id === id);
            if (!current || !message) return;
            const endedAt = now().toISOString();
            store.transaction(() => {
              if (outcome.language) {
                store.putChat({ ...current, language: outcome.language, languageSource: "typed" });
              }
              store.putMessage({
                ...message,
                turn: {
                  ...(message.turn as object),
                  state: outcome.state,
                  attempts: outcome.attempts,
                  ...(outcome.intent ? { intent: outcome.intent } : {}),
                  ...(outcome.failure ? { failure: outcome.failure } : {}),
                  endedAt,
                },
              });
              let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
              for (const post of outcome.posted) {
                seq += 1;
                store.putMessage({
                  id: newId("msg"),
                  chatId: chat.id,
                  seq,
                  at: endedAt,
                  ...post,
                });
              }
              if (outcome.auditFailure) {
                store.appendAudit({
                  at: endedAt,
                  kind: "chat_turn_failed",
                  detail: {
                    chatId: chat.id,
                    messageId: id,
                    agent: current.agent,
                    model: current.model,
                    failure: outcome.auditFailure,
                  },
                });
              }
            });
            markChanged?.("chats");
          },
        });
      }
      return { messageId: id, turn: "queued" as const };
    },
    get(input: OperationInput<"chats.get">) {
      let chat = store.getChat(input.chatId);
      if (!chat) throw new RunnerError("not_found", "Chat not found.");
      const agentRow = store.getHarnessState(chat.agent);
      const listed = agentRow?.state === "ready" ? agentRow.models?.list : undefined;
      if (listed?.length && !listed.some((m) => m.id === chat?.model)) {
        const fallback = listed.find((m) => m.isDefault) ?? listed[0];
        if (fallback) {
          const oldName = modelDisplayName(catalog, chat.agent, chat.model);
          const at = now().toISOString();
          const language = appLanguage(store, languages);
          const current = chat;
          chat = store.transaction(() => {
            const updated: ChatRow = { ...current, model: fallback.id, agentSource: "model_gone" };
            store.putChat(updated);
            const seq = (store.listMessages(updated.id).at(-1)?.seq ?? 0) + 1;
            store.putMessage({
              id: newId("msg"),
              chatId: updated.id,
              seq,
              at,
              role: "flowdriven",
              kind: "note",
              line: {
                key: "chat.modelGone",
                params: { old: oldName, agent: updated.agent, model: fallback.id },
              },
              language,
              outside: false,
            });
            return updated;
          });
          markChanged?.("chats");
        }
      }
      const all = store.listMessages(chat.id);
      const before = input.before;
      const filtered = before === undefined ? all : all.filter((m) => m.seq < before);
      const limit = input.limit ?? 200;
      const more = filtered.length > limit;
      const messages = filtered.slice(-limit).map(toMessageView);
      return ChatView.parse({
        chat: {
          ...toChatSummary(chat),
          ...(chat.subject ? { subject: chat.subject } : {}),
        },
        messages,
        more,
        turn: turns.state(chat.id),
        ...(all.length === 0 ? { starters: starters() } : {}),
        composerText: chat.composerText ?? "",
      });
    },

    async setAgent(input: OperationInput<"chats.setAgent">) {
      const chat = store.getChat(input.chatId);
      if (!chat) throw new RunnerError("not_found", "Chat not found.");
      const models = await registry.models(input.agent);
      if (models.error) {
        if (models.error === "agent_unknown")
          throw new RunnerError("not_found", "Agent not found.", { reason: "agent_unknown" });
        throw new RunnerError("not_allowed", "Agent is not ready.", { reason: "agent_not_ready" });
      }
      if (!models.list.some((m) => m.id === input.model))
        throw new RunnerError("invalid_input", "Unknown model.", { reason: "model_unknown" });
      const at = now().toISOString();
      const language = appLanguage(store, languages);
      return store.transaction(() => {
        const current = store.getChat(input.chatId);
        if (!current) throw new RunnerError("not_found", "Chat not found.");
        const updated: ChatRow = {
          ...current,
          agent: input.agent,
          model: input.model,
          agentSource: "person",
        };
        store.putChat(updated);
        const seq = (store.listMessages(updated.id).at(-1)?.seq ?? 0) + 1;
        store.putMessage({
          id: newId("msg"),
          chatId: updated.id,
          seq,
          at,
          role: "flowdriven",
          kind: "note",
          line: {
            key: "chat.agentChanged",
            params: { agent: input.agent, model: input.model },
          },
          language,
          outside: false,
        });
        store.appendAudit({
          at,
          kind: "chat_agent_changed",
          detail: { chatId: updated.id, agent: input.agent, model: input.model },
        });
        return toChatSummary(updated);
      });
    },

    delete(input: OperationInput<"chats.delete">) {
      if (!store.getChat(input.chatId)) throw new RunnerError("not_found", "Chat not found.");
      store.deleteChat(input.chatId, now().toISOString());
      return { deleted: true as const };
    },
  };
}
