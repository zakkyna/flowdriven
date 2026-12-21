import { readdirSync, statSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import {
  CardView,
  ChatAct,
  ChatSummary,
  ChatView,
  ChipView,
  MessageView,
  type OperationInput,
  RunnerError,
  type RunnerTopic,
  ScheduleSpec,
} from "@flowdriven/contracts";
import {
  type FlowManifest,
  hasErrors,
  FlowManifest as importManifestSchema,
  parseManifest,
  validateManifest,
} from "@flowdriven/sdk";
import { contentHash, parseFlowYaml } from "@flowdriven/sdk/node";
import { activeTouches, agentCapability, canRun, codexPermissionTouches } from "../agents/capability.ts";
import { AGENT_CATALOG, type CatalogEntry } from "../agents/catalog.ts";
import type { createAgentRegistry } from "../agents/registry.ts";
import {
  agentNeededCardMessage,
  buildChangeCard,
  buildDraftCard,
  type DraftCatalog,
  nothingRunningMessage,
  planCardMessage,
  runOfferCard,
  runsCardMessage,
  type StatusSnapshot,
  scheduleCard,
  startedLineMessage,
  startingLineMessage,
  statusMessage,
  tellMeWhatToChangeMessage,
  turnFailedCardMessage,
} from "../assistant/cards.ts";
import { buildContext, fixedPlaces, renderPrompt } from "../assistant/context.ts";
import { buildChangeFiles, buildDraftFiles, matchChange } from "../assistant/draft-files.ts";
import {
  intentJsonSchema,
  isNoteEligibleState,
  type ParsedIntent,
  readTool,
  selectInputQuestion,
} from "../assistant/intents.ts";
import {
  agentNeedForState,
  type Brain,
  createTurns,
  type Every,
  interruptTurnRecord,
  isRecoverableTurn,
  resetTurnForRetry,
  type TurnStartRequest,
  type TurnStopRun,
} from "../assistant/turn.ts";
import type { RunView } from "../engine.ts";
import { effectiveLimits } from "../exec/limits.ts";
import { newFlowId } from "../flow-id.ts";
import { flowState } from "../flow-state.ts";
import { isExtraRef, resolveExtraFolder } from "../folders/extra.ts";
import { buildAsk, buildForm, display } from "../inputs/ask.ts";
import { fillInputs, toRunInputs } from "../inputs/fill.ts";
import { normalizeDecl } from "../inputs/parse.ts";
import { canUseLast, isValueOutside } from "../inputs/remember.ts";
import type { ParseInputDecl, TypedValue } from "../inputs/types.ts";
import { reportLines } from "../report.ts";
import { EFFECTS } from "../rules/effects.ts";
import { displayFolderPlace, unpinnedPlace } from "../rules/folder-place.ts";
import type { createSkillLibrary } from "../skills/library.ts";
import { liveSkillHash } from "../skills/pins.ts";
import { readSkillFolder, skillSource } from "../skills/skill-folder.ts";
import type { StoredPlanCard, StoredPlanItem } from "../starts/chain.ts";
import {
  answerSource,
  findOpenQuestion,
  postAlreadyWaiting,
  questionNoticeId,
  questionParseContext,
  touchQuestionChat,
} from "../starts/proactive.ts";
import { setSchedule } from "../starts/schedules.ts";
import { resolveRunAgent } from "../starts/start-rule.ts";
import type {
  ChatRow,
  ConsentPins,
  DraftRow,
  FlowHead,
  MessageRow,
  Store,
  StoredAgentRow,
} from "../storage.ts";
import { readFolderPlace } from "./draft-folders.ts";
import { auditCodexOfferRule, checkConfirmable, createRuleFromCodexOffer } from "./flows.ts";
import { toDecision } from "./map-decision.ts";
import { toFlowDetail, toFlowSummary } from "./map-flow.ts";
import { currentStep, runLinkage, toRunSummary } from "./map-run.ts";
import { appLanguage, readSettings } from "./settings.ts";

type ChatHandlerDeps = {
  store: Store;
  brain?: Brain;
  checkSpending?: (agent: string) => "ok" | "paused" | "no_cost" | Promise<"ok" | "paused" | "no_cost">;
  skillLibrary: ReturnType<typeof createSkillLibrary>;
  skillHome: string;
  home: string;
  dataDir: string;
  volumes?: string;
  skillFlowdrivenDir?: string;
  registry: ReturnType<typeof createAgentRegistry>;
  catalog: CatalogEntry[];
  effectCatalog?: DraftCatalog;
  languages: readonly string[];
  now: () => Date;
  zone?: () => string;
  every?: Every;
  newId: (prefix: string) => string;
  markChanged?: (topic: RunnerTopic) => void;
  clearNotice?: (id: string) => void;
  startRequest?: TurnStartRequest;
  stopRun?: TurnStopRun;
  confirmFlow: ReturnType<typeof import("./flows.ts").createFlowHandlers>["confirm"];
  waitingOf?: (runId: string) => { run?: import("../keeper/types.ts").Waiting };
  getRunView?: (runId: string) => RunView;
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
  return list.find((m) => m.isDefault)?.id ?? list.at(0)?.id ?? "claude-sonnet-5-5";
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

/** A button that lets Codex do one action of a flow without asking. Two actions can have the same words. */
function codexOffer(item: unknown) {
  const chip = ChipView.safeParse(item);
  if (!chip.success || chip.data.kind !== "suggestion" || !("key" in chip.data.label)) return undefined;
  const { key, params } = chip.data.label;
  if (key !== "chat.codexAllowWrite" && key !== "chat.codexAllowCommand") return undefined;
  return { index: chip.data.index, key, place: params?.place, words: JSON.stringify([key, params?.place]) };
}

/** Two files that Codex writes in one folder need one permission, so they get one button. */
function shownChips(chips: NonNullable<MessageRow["chips"]>) {
  const seen = new Set<string>();
  return chips.filter((item) => {
    const words = codexOffer(item)?.words;
    if (words === undefined) return true;
    const first = !seen.has(words);
    seen.add(words);
    return first;
  });
}

export function createChatHandlers({
  store,
  brain,
  checkSpending,
  skillLibrary,
  skillHome,
  home,
  dataDir,
  volumes,
  skillFlowdrivenDir,
  registry,
  catalog,
  effectCatalog = EFFECTS,
  languages,
  now,
  zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  every,
  newId,
  markChanged,
  clearNotice,
  startRequest,
  stopRun,
  confirmFlow,
  waitingOf,
  getRunView,
}: ChatHandlerDeps) {
  const folderPins = (
    manifest: import("@flowdriven/sdk").FlowManifest,
    previous?: {
      manifest: import("@flowdriven/sdk").FlowManifest;
      pins: import("../storage.ts").ConsentPins["folders"];
    },
  ): import("../storage.ts").ConsentPins["folders"] => {
    const folders: import("../storage.ts").ConsentPins["folders"] = {};
    for (const requirement of manifest.requirements) {
      if (requirement.type !== "path") continue;
      const old = previous?.manifest.requirements.find(
        (item) => item.type === "path" && item.id === requirement.id && item.ref === requirement.ref,
      );
      const pin = old && previous?.pins[requirement.id];
      if (pin) folders[requirement.id] = { path: pin.path, access: requirement.access };
      else if (requirement.ref && isExtraRef(requirement.ref)) {
        const resolved = resolveExtraFolder(requirement.ref, { home, dataDir, volumes });
        if (!resolved.ok)
          throw new RunnerError("invalid_input", "Folder pin is invalid.", { reason: "pin_invalid" });
        folders[requirement.id] = { path: resolved.path, access: requirement.access };
      }
    }
    return folders;
  };
  const toolNames = effectCatalog.map((entry) => entry.tool);
  const readTouch = <T extends { tool: string; place?: string | null }>(touch: T): T => {
    const tool = readTool(touch.tool, toolNames);
    const entry = effectCatalog.find((item) => item.tool === tool);
    return {
      ...touch,
      tool,
      ...(entry?.place?.kind === "folder" && touch.place
        ? {
            place: (() => {
              const result = readFolderPlace(touch.place, { home, dataDir, volumes });
              return "place" in result ? result.place : null;
            })(),
          }
        : {}),
    };
  };
  const skillHash = (ref: string) =>
    liveSkillHash(ref, { home: skillHome, flowdrivenDir: skillFlowdrivenDir });
  const turns = createTurns({ brain, now, every, startRequest, stopRun, checkSpending });
  const scheduleView = (spec: ScheduleSpec, flowId: string) => {
    const flow = store.getFlow(flowId);
    const current = flow ? toFlowSummary(flow, store, now(), zone()).schedule : undefined;
    return {
      type: spec.type,
      ...("time" in spec ? { time: spec.time } : {}),
      ...("day" in spec ? { day: spec.day } : {}),
      ...("afterFlowId" in spec
        ? {
            afterFlow: {
              id: spec.afterFlowId,
              name: store.getFlowHead(spec.afterFlowId)?.name ?? spec.afterFlowId,
            },
          }
        : {}),
      whenItsTime: spec.type === "manual" ? ("ask" as const) : (spec.whenItsTime ?? ("ask" as const)),
      needsAnswers: current?.needsAnswers ?? false,
      canUseLast: current?.canUseLast ?? false,
    };
  };
  const starters = () => [
    { index: 0, label: { key: "common.makeNewFlow" }, code: "make_flow" as const },
    { index: 1, label: { key: "chat.needsMe" }, code: "status" as const },
  ];
  const starterChips = () =>
    starters().map((s) => ({
      kind: "suggestion" as const,
      index: s.index,
      label: s.label,
    }));
  const agentDisplayName = (agentId: string): string =>
    catalog.find((entry) => entry.id === agentId)?.name ??
    AGENT_CATALOG.find((entry) => entry.id === agentId)?.name ??
    agentId;
  const reconcileModel = (chat: ChatRow): ChatRow => {
    const agentRow = store.getHarnessState(chat.agent);
    const listed = agentRow?.state === "ready" ? agentRow.models?.list : undefined;
    if (!listed?.length || listed.some((m) => m.id === chat.model)) return chat;
    const fallback = listed.find((m) => m.isDefault) ?? listed[0];
    if (!fallback) return chat;
    const oldName = modelDisplayName(catalog, chat.agent, chat.model);
    const at = now().toISOString();
    const language = appLanguage(store, languages);
    const updated = store.transaction(() => {
      const next: ChatRow = { ...chat, model: fallback.id, agentSource: "model_gone" };
      store.putChat(next);
      const seq = (store.listMessages(next.id).at(-1)?.seq ?? 0) + 1;
      store.putMessage({
        id: newId("msg"),
        chatId: next.id,
        seq,
        at,
        role: "flowdriven",
        kind: "note",
        line: {
          key: "chat.modelGone",
          params: { old: oldName, agent: next.agent, model: fallback.id },
        },
        language,
        outside: false,
      });
      return next;
    });
    markChanged?.("chats");
    return updated;
  };
  const resolveInitialAgent = (): {
    agent: string;
    model: string;
    fallbackNote?: { main: string; agent: string; reason?: string };
  } => {
    const main = readSettings(store, now(), languages).mainAgent;
    const firstReady = catalog.find(
      (entry) => entry.toolFreeChat && store.getHarnessState(entry.id)?.state === "ready",
    );
    if (main !== null) {
      const mainRow = store.getHarnessState(main.agent);
      if (mainRow?.state === "ready" && catalog.find((entry) => entry.id === main.agent)?.toolFreeChat) {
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
          fallbackNote: {
            main: main.agent,
            agent: firstReady.id,
            ...(catalog.find((entry) => entry.id === main.agent)?.toolFreeChat === false
              ? { reason: "flows_only" }
              : {}),
          },
        };
      }
      if (catalog.find((entry) => entry.id === main.agent)?.toolFreeChat === true)
        return { agent: main.agent, model: main.model };
    }
    if (firstReady) {
      return {
        agent: firstReady.id,
        model: defaultModelFor(firstReady, store.getHarnessState(firstReady.id)),
      };
    }
    const fallbackEntry =
      catalog.find((entry) => entry.toolFreeChat && entry.id === "claude-code") ??
      catalog.find((entry) => entry.toolFreeChat);
    if (!fallbackEntry) return { agent: "claude-code", model: "claude-sonnet-5-5" };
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
    let outside = row.outside;
    if (row.card) {
      if (
        row.card.type === "decision" &&
        "approvalId" in row.card &&
        typeof row.card.approvalId === "string"
      ) {
        const approval = store.getApproval(row.card.approvalId);
        const run = approval ? store.getRun(approval.runId) : undefined;
        if (approval && run) {
          outside ||= approval.outside === true;
          card = {
            type: "decision" as const,
            state: row.card.state,
            ...(row.card.answer ? { answer: row.card.answer } : {}),
            decision: toDecision(approval, run, store),
          };
        }
      } else if (
        (row.card.type === "change" || row.card.type === "draft") &&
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
          const touches = (detail?.touches ?? []).map((touch) =>
            touch.place && parsed?.ok
              ? {
                  ...touch,
                  place: displayFolderPlace(
                    touch.place,
                    parsed.manifest.requirements,
                    store.getConfirmation(parsed.manifest.id)?.pins.folders ?? {},
                  ),
                }
              : touch,
          );
          const base =
            draft.flowId && draft.baseHash ? store.getFlow(draft.flowId, draft.baseHash) : undefined;
          const baseTouches =
            (base?.manifest as { touches?: { id: string; sentence: string }[] } | undefined)?.touches ?? [];
          const head = draft.flowId ? store.getFlowHead(draft.flowId) : undefined;
          const deleted = draft.kind === "change" && (!head || !!head.deletedAt);
          const stale =
            draft.kind === "change" &&
            row.card.state === "open" &&
            !deleted &&
            draft.baseHash !== head?.headHash;
          card = {
            type: row.card.type,
            state: deleted ? "flow_deleted" : stale ? "stale" : row.card.state,
            draft: {
              id: draft.id,
              kind: draft.kind,
              state: stale ? "stale" : draft.state,
              name: draft.name,
              nameAdjusted: draft.nameAdjusted,
              ...((draft.saved?.flowId ?? draft.flowId)
                ? { flowId: draft.saved?.flowId ?? draft.flowId }
                : {}),
              steps:
                detail?.steps.map(({ id, title, asksFirst }) => {
                  const step = parsed?.ok ? parsed.manifest.steps.find((item) => item.id === id) : undefined;
                  return {
                    title,
                    asksFirst,
                    checkedByYou:
                      step !== undefined &&
                      "checks" in step &&
                      step.checks.some((check) => check.type === "user" && check.required !== false),
                  };
                }) ?? [],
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
                  .map((touch) => ({
                    ...touch,
                    fixedPlace: draft.fixedTouchIds?.includes(touch.id) ?? false,
                    list: "on_its_own",
                  })),
                asksFirst: touches
                  .filter((touch) => draft.lists.asksFirst.includes(touch.id))
                  .map((touch) => ({
                    ...touch,
                    fixedPlace: draft.fixedTouchIds?.includes(touch.id) ?? false,
                    list: "asks_first",
                  })),
                never: draft.lists.never.map((id) => {
                  const touch = touches.find((item) => item.id === id);
                  return touch
                    ? { ...touch, list: "never" as const }
                    : {
                        id,
                        effect: id.slice(6),
                        sentence: "",
                        declared: "not_allowed" as const,
                        list: "never" as const,
                        alwaysAsks: true,
                        fixedPlace: false,
                      };
                }),
              },
              outside: draft.outside,
              ...(draft.madeFrom
                ? { madeFromSkill: { skillId: draft.madeFrom.skillId, name: draft.madeFrom.skillName } }
                : {}),
              assumptions: draft.assumptions,
              ...(draft.changes
                ? {
                    changes: draft.changes.map((change) => ({
                      sign: change.sign,
                      text:
                        change.stepTitle ??
                        touches.find((touch) => touch.id === change.touchId)?.sentence ??
                        baseTouches.find((touch) => touch.id === change.touchId)?.sentence ??
                        "",
                    })),
                  }
                : {}),
            },
          };
        }
      } else if (
        (row.card.type === "ask_run" || row.card.type === "run_offer") &&
        "typedValues" in row.card
      ) {
        const {
          typedValues: _typedValues,
          outsideInputs: _outsideInputs,
          questionId: _questionId,
          ...visible
        } = row.card as typeof row.card & { outsideInputs?: unknown; questionId?: unknown };
        const parsed = CardView.safeParse(visible);
        if (parsed.success) card = parsed.data;
      } else if (row.card.type === "agent_needed") {
        const agentId =
          "agentId" in row.card && typeof row.card.agentId === "string" ? row.card.agentId : undefined;
        const agentName =
          "agentName" in row.card && typeof row.card.agentName === "string"
            ? row.card.agentName
            : agentId
              ? agentDisplayName(agentId)
              : undefined;
        const parsed = CardView.safeParse({
          ...row.card,
          ...(agentName !== undefined ? { agentName } : {}),
        });
        if (parsed.success) card = parsed.data;
      } else if (row.card.type === "plan" && "items" in row.card && Array.isArray(row.card.items)) {
        const rawPlan = row.card as StoredPlanCard;
        const anyDeleted = rawPlan.items.some((item) => store.getFlowHead(item.flowId)?.deletedAt);
        const viewState = rawPlan.state === "open" && anyDeleted ? ("flow_deleted" as const) : rawPlan.state;
        const visiblePlan = {
          type: "plan" as const,
          state: viewState,
          ...(rawPlan.answer ? { answer: rawPlan.answer } : {}),
          mode: rawPlan.mode,
          items: rawPlan.items.map((item) => {
            const head = store.getFlowHead(item.flowId);
            return {
              flowId: item.flowId,
              name: item.name,
              flowState: head && !head.deletedAt ? flowState(store, item.flowId, skillHash) : item.flowState,
              values: item.values,
            };
          }),
          agent: rawPlan.agent,
          model: rawPlan.model,
        };
        const parsed = CardView.safeParse(visiblePlan);
        if (parsed.success) card = parsed.data;
      } else if (row.card.type === "runs" && "runs" in row.card && Array.isArray(row.card.runs)) {
        const rawRunsCard = row.card as typeof row.card & { chainId?: string; notStarted?: string[] };
        const { chainId, ...visibleRunsCard } = rawRunsCard;
        const refreshed = (rawRunsCard.runs as unknown[]).map((item) => {
          const live =
            item && typeof item === "object" && "id" in item && typeof item.id === "string"
              ? store.getRun(item.id)
              : undefined;
          if (!live) return item;
          const fallbackName =
            item && typeof item === "object" && "flowName" in item && typeof item.flowName === "string"
              ? item.flowName
              : live.flowId;
          const head = store.getFlowHead(live.flowId);
          const waiting = waitingOf?.(live.id).run;
          let first: string | undefined;
          let current: ReturnType<typeof currentStep>;
          if (getRunView) {
            try {
              const view = getRunView(live.id);
              current = currentStep(view);
              first = reportLines(view)[0];
            } catch {}
          }
          return toRunSummary(
            live,
            live.flowName ?? fallbackName,
            first,
            waiting,
            undefined,
            head?.headHash,
            current,
            runLinkage(live, store, waiting),
          );
        });
        let notStarted = rawRunsCard.notStarted;
        if (typeof chainId === "string") {
          const planMsg = store.getMessage(chainId);
          if (
            planMsg?.card?.type === "plan" &&
            "items" in planMsg.card &&
            Array.isArray(planMsg.card.items)
          ) {
            const startedIndices = new Set(
              store
                .listRuns()
                .filter((r) => r.start?.chainId === chainId && typeof r.start.chainIndex === "number")
                .map((r) => r.start?.chainIndex as number),
            );
            notStarted = (planMsg.card.items as StoredPlanItem[]).flatMap((item, idx) =>
              startedIndices.has(idx) ? [] : [item.name],
            );
          }
        }
        const parsed = CardView.safeParse({ ...visibleRunsCard, runs: refreshed, notStarted });
        if (parsed.success) card = parsed.data;
      } else if (
        (row.card.type === "schedule" ||
          row.card.type === "unschedule" ||
          row.card.type === "repeat_offer") &&
        "confirmedHash" in row.card
      ) {
        const { confirmedHash: _confirmedHash, ...visible } = row.card;
        const parsed = CardView.safeParse(visible);
        if (parsed.success) card = parsed.data;
      } else if (row.card.type === "choose") {
        const {
          pendingValues: _pendingValues,
          chosen,
          ...visible
        } = row.card as typeof row.card & {
          pendingValues?: unknown;
          chosen?: string;
          options: { value: string; label: string }[];
        };
        const parsed = CardView.safeParse({
          ...visible,
          ...(visible.state === "answered" && chosen
            ? { options: visible.options.filter((option) => option.value === chosen) }
            : {}),
        });
        if (parsed.success) card = parsed.data;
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
      outside,
      ...(row.text === undefined ? {} : { text: row.text }),
      ...(row.line === undefined ? {} : { line: row.line }),
      ...(row.values === undefined ? {} : { values: row.values }),
      ...(row.result === undefined ? {} : { result: row.result }),
      ...(card === undefined ? {} : { card }),
      ...(row.chips === undefined ? {} : { chips: shownChips(row.chips) }),
      ...(row.language === undefined ? {} : { language: row.language }),
    };
  };

  const STOPPABLE_STATES = ["queued", "checking", "running", "retrying", "waiting_approval", "needs_login"];

  const flowNameOf = (flowId: string) => {
    const head = store.getFlowHead(flowId);
    if (head?.name) return head.name;
    const flow = store.getFlow(flowId);
    return (flow?.manifest as { name?: string } | undefined)?.name ?? flowId;
  };

  const activeRuns = () =>
    store
      .listRuns()
      .filter((r) => STOPPABLE_STATES.includes(r.state))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((r) => ({ runId: r.id, flowId: r.flowId, flowName: r.flowName ?? flowNameOf(r.flowId) }));

  const statusSnapshot = (): StatusSnapshot => {
    const runs = store.listRuns().sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const newest = new Map<string, (typeof runs)[number]>();
    for (const run of runs) if (!newest.has(run.flowId)) newest.set(run.flowId, run);
    return {
      needsYou: [
        ...store.listApprovals({ state: "pending" }).map((a) => ({
          at: a.createdAt,
          item: {
            kind: "decision" as const,
            title: a.summary,
            outside: a.outside === true,
            runId: a.runId,
            ...(a.chatId ? { chatId: a.chatId } : {}),
          },
        })),
        ...store
          .listQuestions()
          .filter((q) => q.state === "open")
          .map((q) => ({
            at: q.createdAt,
            item: { kind: "question" as const, title: flowNameOf(q.flowId), chatId: q.chatId },
          })),
      ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .map(({ item }) => item),
      running: runs
        .filter((r) => ["queued", "checking", "running", "retrying", "waiting_approval"].includes(r.state))
        .map((r) => ({ runId: r.id, flowName: r.flowName ?? flowNameOf(r.flowId) })),
      problems: [...newest.values()]
        .filter((r) => ["needs_login", "blocked", "failed", "interrupted"].includes(r.state))
        .map((r) => ({ runId: r.id, flowName: r.flowName ?? flowNameOf(r.flowId) })),
      results: [...newest.values()].flatMap((run) => {
        if (!run.result?.messageId) return [];
        const message = store.getMessage(run.result.messageId);
        if (message?.chatId !== run.result.chatId) return [];
        const result = message?.result as { lines?: unknown } | undefined;
        const text =
          Array.isArray(result?.lines) && typeof result.lines[0] === "string" ? result.lines[0] : undefined;
        return text ? [{ flowId: run.flowId, flowName: run.flowName ?? flowNameOf(run.flowId), text }] : [];
      }),
    };
  };

  const codexFolderPin = (manifest: FlowManifest, id: string, pins?: ConsentPins["folders"]) => {
    const requirement = manifest.requirements.find((item) => item.type === "path" && item.id === id);
    if (requirement?.type !== "path") return undefined;
    const resolved = requirement.ref && resolveExtraFolder(requirement.ref, { home, dataDir, volumes });
    if (!resolved || !resolved.ok || (pins && pins[id]?.path !== resolved.path)) return undefined;
    return { path: resolved.path, access: requirement.access };
  };

  const codexPermissionOffer = (manifest: FlowManifest, ids: string[], pins?: ConsentPins["folders"]) => {
    const touches = "touches" in manifest ? (manifest.touches ?? []) : [];
    const codexOfferedFolders: Record<number, string> = {};
    const chips = touches.flatMap((touch, index) => {
      if (!ids.includes(touch.id) || !touch.place) return [];
      const write = touch.effect === "local_write";
      const place = write
        ? pins
          ? displayFolderPlace(touch.place, manifest.requirements, pins).value
          : manifest.requirements.find((item) => item.type === "path" && item.id === touch.place?.value)?.ref
        : touch.place.value;
      if (!place || place.length > 400) return [];
      if (write) {
        const folder = codexFolderPin(manifest, touch.place.value, pins);
        if (!folder) return [];
        codexOfferedFolders[index] = folder.path;
      }
      return [
        {
          kind: "suggestion" as const,
          index,
          label: { key: write ? "chat.codexAllowWrite" : "chat.codexAllowCommand", params: { place } },
        },
      ];
    });
    for (const chip of chips.splice(50)) delete codexOfferedFolders[chip.index];
    return { chips, codexOfferedFolders };
  };

  const checkCodexDraftFolders = (
    draft: DraftRow,
    manifest: FlowManifest,
    card: MessageRow,
    chat: ChatRow,
    pins?: ConsentPins["folders"],
  ) => {
    const folders: ConsentPins["folders"] = {};
    const resolved = new Map<string, ConsentPins["folders"][string] | undefined>();
    const changed: string[] = [];
    const touches = "touches" in manifest ? (manifest.touches ?? []) : [];
    for (const touch of touches) {
      if (
        touch.effect !== "local_write" ||
        touch.place?.kind !== "folder" ||
        !draft.codexOfferTouchIds?.includes(touch.id) ||
        !draft.lists.onItsOwn.includes(touch.id)
      )
        continue;
      const folderId = touch.place.value;
      if (!resolved.has(folderId)) resolved.set(folderId, codexFolderPin(manifest, folderId, pins));
      const pin = resolved.get(folderId);
      if (pin && pin.path === draft.codexAcceptedFolders?.[touch.id]) folders[touch.place.value] = pin;
      else changed.push(touch.id);
    }
    if (!changed.length) return { folders };

    const at = now().toISOString();
    store.putDraft({
      ...draft,
      updatedAt: at,
      codexOfferTouchIds: draft.codexOfferTouchIds?.filter((id) => !changed.includes(id)),
      codexAcceptedFolders: Object.fromEntries(
        Object.entries(draft.codexAcceptedFolders ?? {}).filter(([id]) => !changed.includes(id)),
      ),
      lists: {
        ...draft.lists,
        onItsOwn: draft.lists.onItsOwn.filter((id) => !changed.includes(id)),
        asksFirst: [...draft.lists.asksFirst, ...changed],
      },
    });
    const offer = codexPermissionOffer(manifest, changed, pins);
    store.putMessage({
      ...card,
      chips: [...(card.chips ?? []), ...offer.chips],
      codexOfferedFolders: { ...card.codexOfferedFolders, ...offer.codexOfferedFolders },
    });
    const id = newId("msg");
    store.putMessage({
      id,
      chatId: chat.id,
      seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
      at,
      role: "flowdriven",
      kind: "line",
      outside: false,
      language: chat.language,
      line: { key: "chat.codexWriteFolderChanged" },
    });
    return { folders, posted: [id] };
  };

  const postStart = (
    chat: ChatRow,
    outcome: ReturnType<NonNullable<TurnStartRequest>>,
    values: Record<string, TypedValue>,
    outsideInputs: string[],
    language = chat.language,
  ) => {
    if (outcome.outcome !== "started") {
      if (
        (outcome.outcome === "asked" || outcome.outcome === "needs_confirmation") &&
        outcome.reused &&
        outcome.chatId !== chat.id
      ) {
        return;
      }
      const start = store.listStarts().find((row) => row.id === outcome.startId);
      const parsed = parseManifest(start ? store.getFlow(start.flowId, start.flowHash)?.manifest : undefined);
      const confirmation = start ? store.getConfirmation(start.flowId) : undefined;
      const offer =
        outcome.outcome === "refused" && outcome.capabilityRefusal && parsed.ok && confirmation
          ? codexPermissionOffer(
              parsed.manifest,
              outcome.capabilityRefusal.permissionTouchIds,
              confirmation.pins.folders,
            )
          : undefined;
      store.putMessage({
        id: newId("msg"),
        chatId: chat.id,
        seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
        at: now().toISOString(),
        role: "flowdriven",
        kind: "line",
        outside: false,
        language,
        ...(outcome.outcome === "refused" && parsed.ok && offer?.chips.length
          ? {
              typedValues: typedValuesWithoutSecrets(parsed.manifest.inputs ?? [], values),
              outsideInputs,
              values: lineValues(parsed.manifest.inputs ?? [], toRunInputs(values)),
            }
          : {}),
        line: {
          ...(outcome.outcome === "refused" && outcome.reason === "daily_limit" && parsed.ok
            ? { params: { flow: parsed.manifest.name, count: effectiveLimits(parsed.manifest).dailyRuns } }
            : {}),
          ...(outcome.outcome === "refused" && outcome.reason === "agent_cannot_be_limited"
            ? {
                params: {
                  agent: agentDisplayName(outcome.capabilityRefusal?.agent ?? chat.agent),
                  ...(offer?.chips.length ? { start: outcome.startId } : {}),
                },
              }
            : {}),
          key:
            outcome.outcome === "refused" && outcome.reason === "agent_cannot_be_limited"
              ? offer?.chips.length
                ? "chat.codexPermissionRequired"
                : "chat.agentCannotRunFlow"
              : outcome.outcome === "refused" && outcome.reason === "daily_limit"
                ? "chat.dailyLimit"
                : outcome.outcome === "refused" && outcome.reason === "permission_off"
                  ? "chat.permissionOff"
                  : outcome.outcome === "needs_confirmation"
                    ? "chat.useTheButtons"
                    : "chat.needsTheseDetails",
        },
        ...(offer?.chips.length ? offer : {}),
      });
      return;
    }
    const run = store.getRun(outcome.runId);
    if (!run) return;
    if (run.start?.chainIndex === 0 && run.start.chainId) {
      const plan = store.getMessage(run.start.chainId);
      if (plan?.card?.type === "plan" && plan.card.state === "open") {
        store.putMessage({
          ...plan,
          card: { ...plan.card, state: "answered", answer: { action: "start", at: now().toISOString() } },
        });
      }
    }
    const flow = store.getFlow(run.flowId, run.flowHash) ?? store.getFlow(run.flowId);
    const manifest = flow?.manifest as { name?: string; inputs?: ParseInputDecl[] } | undefined;
    const name = run.flowName ?? manifest?.name ?? run.flowId;
    let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
    const at = now().toISOString();
    store.putMessage({
      id: newId("msg"),
      chatId: chat.id,
      seq: ++seq,
      at,
      ...startingLineMessage({
        flowName: name,
        values: lineValues(manifest?.inputs ?? [], run.inputs),
        outside: (run.outsideInputs?.length ?? 0) > 0,
        language,
      }),
    });
    const waiting = waitingOf?.(run.id).run;
    const head = store.getFlowHead(run.flowId);
    store.putMessage({
      id: newId("msg"),
      chatId: chat.id,
      seq: ++seq,
      at,
      ...(runsCardMessage({
        mode: "single",
        runs: [
          toRunSummary(
            run,
            name,
            undefined,
            waiting,
            undefined,
            head?.headHash,
            undefined,
            runLinkage(run, store, waiting),
          ),
        ],
        notStarted: [],
        language,
      }) as Pick<MessageRow, "role" | "kind" | "outside" | "language" | "card">),
    });
  };

  const attemptStart = (
    chat: ChatRow,
    flowId: string,
    source: Parameters<TurnStartRequest>[1],
    context: Parameters<TurnStartRequest>[2],
  ) => {
    try {
      return startRequest?.(flowId, source, context);
    } catch {
      store.putMessage({
        id: newId("msg"),
        chatId: chat.id,
        seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
        at: now().toISOString(),
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: chat.language,
        line: { key: "chat.useTheButtons" },
      });
      return undefined;
    }
  };

  const displayValuesFor = (
    inputs: readonly ParseInputDecl[],
    values: Record<string, TypedValue>,
  ): { label: string; text: string }[] =>
    inputs.flatMap((decl) => {
      if (decl.type === "secret_ref") return [];
      const value = values[decl.id];
      if (!value || value.type === "secret_ref") return [];
      return [
        {
          label: decl.label,
          text: display(normalizeDecl(decl), value),
        },
      ];
    });

  /** The answers that a line in the chat names: never a secret, and a choice by its label. */
  const lineValues = (inputs: readonly ParseInputDecl[], answers: Record<string, unknown>) =>
    inputs
      .flatMap((decl) => {
        if (decl.type === "secret_ref") return [];
        const raw = answers[decl.id];
        if (raw === undefined || raw === null || (typeof raw === "object" && !Array.isArray(raw))) return [];
        const normalized = normalizeDecl(decl);
        const displayValue =
          normalized.type === "choice"
            ? (normalized.choices?.find((choice) => choice.key === raw)?.label ?? raw)
            : raw;
        const value = { type: normalized.type, value: displayValue } as TypedValue;
        return [{ inputId: decl.id, label: decl.label, value }];
      })
      .slice(0, 50);

  const typedValuesWithoutSecrets = (
    inputs: readonly ParseInputDecl[],
    values: Record<string, TypedValue>,
  ): Record<string, TypedValue> =>
    Object.fromEntries(
      Object.entries(values).filter(
        ([id, value]) =>
          value.type !== "secret_ref" && inputs.find((decl) => decl.id === id)?.type !== "secret_ref",
      ),
    );

  const isTypedValue = (raw: unknown): raw is TypedValue =>
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "type" in raw &&
    "value" in raw &&
    typeof (raw as { type: unknown }).type === "string";

  const typedValueToGivenString = (decl: ParseInputDecl | undefined, val: TypedValue): string | undefined => {
    if (val.type === "secret_ref") return undefined;
    if (decl && normalizeDecl(decl).type === "secret_ref") return undefined;
    return decl ? display(normalizeDecl(decl), val) : undefined;
  };

  const questionGivenToStrings = (
    decls: readonly ParseInputDecl[],
    raw: Record<string, unknown> | undefined,
  ): Record<string, string> => {
    const out: Record<string, string> = {};
    if (!raw) return out;
    for (const [id, val] of Object.entries(raw)) {
      const decl = decls.find((d) => d.id === id);
      if (isTypedValue(val)) {
        const str = typedValueToGivenString(decl, val);
        if (str !== undefined) out[id] = str;
      } else if (typeof val === "string") {
        if (!decl || normalizeDecl(decl).type !== "secret_ref") out[id] = val;
      }
    }
    return out;
  };

  const inputContext = (question?: import("../storage.ts").WaitingQuestion) =>
    questionParseContext(question, now(), zone());

  const normalizeGivenText = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, " ");

  const isGivenOutside = (
    value: TypedValue,
    rawGiven: string,
    options: { hasOutsideContext: boolean; personMessage?: string; decl?: ParseInputDecl },
  ): boolean => {
    if (!options.hasOutsideContext) return false;
    if (!isValueOutside(value, options)) return false;
    const msg = options.personMessage === undefined ? "" : normalizeGivenText(options.personMessage);
    const raw = normalizeGivenText(rawGiven);
    if (msg !== "" && raw !== "" && msg.includes(raw)) return false;
    return true;
  };

  type PlanFlowTarget = {
    flowId: string;
    newValues: Record<string, string>;
    priorTyped?: Record<string, TypedValue>;
    priorOutside?: readonly string[];
  };

  const evaluatePlanFlows = (
    _chatId: string,
    messageId: string,
    outside: boolean,
    flows: PlanFlowTarget[],
    useLast = false,
  ) =>
    flows.flatMap((target) => {
      const flow = store.getFlow(target.flowId);
      if (!flow) return [];
      const manifest = flow.manifest as { name: string; inputs?: ParseInputDecl[] };
      const inputs = manifest.inputs ?? [];
      const remembered = store.listRemembered(flow.id);
      const given = { ...questionGivenToStrings(inputs, target.priorTyped), ...target.newValues };
      const result = fillInputs(inputs, {
        given,
        remembered,
        ...(useLast ? { last: remembered } : {}),
        ctx: { now: now(), zone: zone() },
      });
      for (const invalid of result.invalid) delete given[invalid.inputId];
      const msg = store.getMessage(messageId);
      const personMessage = msg?.outside ? "" : msg?.text;
      const priorOutside = new Set(target.priorOutside ?? []);
      const invalidIds = new Set(result.invalid.map((e) => e.inputId));
      const droppedIds = new Set(result.dropped.map((e) => e.inputId));
      const typedGiven: Record<string, TypedValue> = {};
      const outsideInputs: string[] = [];
      for (const rawDecl of inputs) {
        const decl = normalizeDecl(rawDecl);
        if (decl.type === "secret_ref") continue;
        const value = result.values[decl.id];
        if (!value || value.type === "secret_ref") continue;
        const newRaw = Object.hasOwn(target.newValues, decl.id) ? target.newValues[decl.id] : undefined;
        if (
          newRaw !== undefined &&
          newRaw.trim() !== "" &&
          !invalidIds.has(decl.id) &&
          !droppedIds.has(decl.id)
        ) {
          typedGiven[decl.id] = value;
          if (
            isGivenOutside(value, newRaw, {
              hasOutsideContext: outside || priorOutside.has(decl.id),
              personMessage,
              decl,
            })
          ) {
            outsideInputs.push(decl.id);
          }
        } else if (target.priorTyped && Object.hasOwn(target.priorTyped, decl.id)) {
          typedGiven[decl.id] = value;
          if (priorOutside.has(decl.id)) outsideInputs.push(decl.id);
        }
      }
      return [{ flow, manifest, inputs, remembered, given, typedGiven, result, outsideInputs }];
    });

  const postPlanCard = (
    chat: ChatRow,
    mode: "chain" | "together",
    evaluated: ReturnType<typeof evaluatePlanFlows>,
    language: string,
    outside: boolean,
    replacingCardId?: string,
  ) => {
    const at = now().toISOString();
    if (replacingCardId) {
      const oldPlan = store.getMessage(replacingCardId);
      if (oldPlan?.card && oldPlan.card.type === "plan") {
        const { changing: _changing, ...rest } = oldPlan.card as StoredPlanCard;
        store.putMessage({ ...oldPlan, card: { ...rest, state: "replaced" } });
      }
    }
    const items: StoredPlanItem[] = evaluated.map((entry) => ({
      flowId: entry.flow.id,
      name: entry.manifest.name,
      flowState: flowState(store, entry.flow.id, skillHash),
      values: displayValuesFor(entry.inputs, entry.result.values),
      typedValues: typedValuesWithoutSecrets(entry.inputs, entry.result.values),
      outsideInputs: entry.outsideInputs,
    }));
    const visibleItems = items.map(({ typedValues: _t, outsideInputs: _o, ...rest }) => rest);
    const posted = planCardMessage({
      mode,
      items: visibleItems,
      agent: chat.agent,
      model: chat.model,
      outside: outside || items.some((item) => (item.outsideInputs?.length ?? 0) > 0),
      language,
    });
    const storedCard: StoredPlanCard = {
      type: "plan",
      state: "open",
      mode,
      items,
      agent: chat.agent,
      model: chat.model,
    };
    const id = newId("msg");
    store.putMessage({
      id,
      chatId: chat.id,
      seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
      at,
      role: posted.role,
      kind: posted.kind,
      outside: posted.outside,
      language: posted.language,
      card: storedCard,
    });
    return id;
  };

  const planTargetsFromQuestions = (
    reqFlows:
      | { flowId: string; values: Record<string, TypedValue | string>; outsideInputs?: string[] }[]
      | undefined,
    sameStartQuestions: ReturnType<Store["listQuestions"]>,
    fallbackFlowId: string,
  ): PlanFlowTarget[] =>
    (reqFlows ?? [{ flowId: fallbackFlowId, values: {} }]).map((entry) => {
      const answered = sameStartQuestions.find((q) => q.flowId === entry.flowId);
      const priorTyped: Record<string, TypedValue> = {};
      const newValues: Record<string, string> = {};
      if (answered) {
        for (const [k, v] of Object.entries(answered.given)) {
          if (isTypedValue(v)) priorTyped[k] = v;
          else if (typeof v === "string") newValues[k] = v;
        }
        return {
          flowId: entry.flowId,
          newValues,
          priorTyped,
          priorOutside: answered.outsideInputs ?? [],
        };
      }
      for (const [k, v] of Object.entries(entry.values)) {
        if (isTypedValue(v)) priorTyped[k] = v;
        else if (typeof v === "string") newValues[k] = v;
      }
      return {
        flowId: entry.flowId,
        newValues,
        priorTyped,
        priorOutside: entry.outsideInputs ?? [],
      };
    });

  const stopWaitingChains = (chatId: string, at: string, only?: Set<string>): string[] => {
    const posted: string[] = [];
    for (const question of store.listQuestions()) {
      const chainId = question.pendingStart.request.chainId;
      if (
        (question.chatId !== chatId && question.pendingStart.request.chatId !== chatId) ||
        question.state !== "open" ||
        typeof chainId !== "string" ||
        (only && !only.has(chainId))
      )
        continue;
      const plan = store.getMessage(chainId);
      if (!plan || plan.chatId !== chatId || plan.card?.type !== "plan") continue;
      const planCard = plan.card as StoredPlanCard;
      if (planCard.stoppedRunId) continue;
      const priorRun =
        typeof question.pendingStart.request.afterRunId === "string"
          ? question.pendingStart.request.afterRunId
          : chainId;
      store.putMessage({ ...plan, card: { ...planCard, stoppedRunId: priorRun } as StoredPlanCard });
      store.putQuestion({ ...question, state: "cancelled", updatedAt: at });
      const old = store.getMessage(question.messageId);
      if (old?.card) store.putMessage({ ...old, card: { ...old.card, state: "cancelled" } });
      const chat = store.getChat(chatId);
      if (!chat) continue;
      const index =
        typeof question.pendingStart.request.chainIndex === "number"
          ? question.pendingStart.request.chainIndex
          : 0;
      for (const line of [
        { key: "chat.questionCancelled" },
        {
          key: "chat.chainStopped",
          params: {
            names: planCard.items
              .slice(index)
              .map((item) => item.name)
              .join(", "),
          },
        },
      ]) {
        const id = newId("msg");
        store.putMessage({
          id,
          chatId,
          seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
          at,
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: chat.language,
          line,
        });
        posted.push(id);
      }
    }
    return posted;
  };

  const inputTurn = (
    chatId: string,
    messageId: string,
    intent: Extract<ParsedIntent, { intent: "run" | "run_chain" | "run_together" | "fill_inputs" }>,
    language: string,
    outside: boolean,
    directStart = false,
    starts?: ReturnType<NonNullable<TurnStartRequest>>[],
    targetQuestionId?: string,
    clearedNotices?: string[],
  ) => {
    if (intent.intent !== "fill_inputs") {
      const chat = store.getChat(chatId);
      const blocked = intent.flows.find((target) => {
        const flow = store.getFlow(target.flowId);
        const parsed = flow ? parseManifest(flow.manifest) : undefined;
        return (
          chat &&
          parsed?.ok &&
          flowState(store, target.flowId, skillHash) === "confirmed" &&
          !canRun(
            agentCapability(chat.agent),
            parsed.manifest,
            activeTouches(store.listRules(), target.flowId),
          ).ok
        );
      });
      if (chat && blocked) {
        const outcome = attemptStart(chat, blocked.flowId, "chat", {
          chatId,
          messageId,
          agent: { agent: chat.agent, model: chat.model, choice: "chat" },
        });
        if (outcome) postStart(chat, outcome, {}, [], language);
        return [];
      }
    }
    const open =
      targetQuestionId !== undefined
        ? store
            .listQuestions()
            .find((q) => q.id === targetQuestionId && q.chatId === chatId && q.state === "open")
        : selectInputQuestion(
            store.listQuestions().filter((q) => q.chatId === chatId),
            intent.intent === "fill_inputs" ? intent.flowId : undefined,
          );
    if (intent.intent === "fill_inputs" && intent.cancel && open) {
      if (outside)
        return [
          {
            role: "flowdriven" as const,
            kind: "line" as const,
            outside: false,
            language,
            line: { key: "chat.needsTheseDetails" },
          },
        ];
      store.putQuestion({ ...open, state: "cancelled", updatedAt: now().toISOString() });
      if (open.proactive) clearedNotices?.push(questionNoticeId(open.id));
      const prior = store.getMessage(open.messageId);
      if (prior?.card) store.putMessage({ ...prior, card: { ...prior.card, state: "cancelled" } });
      return [
        {
          role: "flowdriven" as const,
          kind: "line" as const,
          outside: false,
          language,
          line: {
            key: "chat.questionCancelled",
            params: undefined as Record<string, string | number> | undefined,
          },
        },
      ];
    }
    const changingPlanMsg = store
      .listMessages(chatId)
      .find(
        (m) =>
          m.card?.type === "plan" && m.card.state === "open" && Boolean((m.card as StoredPlanCard).changing),
      );
    const isPlanIntent =
      intent.intent === "run_chain" ||
      intent.intent === "run_together" ||
      (intent.intent === "run" && changingPlanMsg !== undefined);
    if (isPlanIntent) {
      const chat = store.getChat(chatId);
      if (!chat) return [];
      const planMode: "chain" | "together" = intent.intent === "run_together" ? "together" : "chain";
      const priorItems = changingPlanMsg ? (changingPlanMsg.card as StoredPlanCard).items : [];
      const mergedTargets: PlanFlowTarget[] = intent.flows.map((target) => {
        const prior = priorItems.find((item) => item.flowId === target.flowId);
        return {
          flowId: target.flowId,
          newValues: target.values,
          ...(prior?.typedValues ? { priorTyped: prior.typedValues } : {}),
          ...(prior?.outsideInputs ? { priorOutside: prior.outsideInputs } : {}),
        };
      });
      const evaluated = evaluatePlanFlows(chatId, messageId, outside, mergedTargets);
      const incomplete = evaluated.filter(
        (entry) => entry.result.missing.length > 0 || entry.result.invalid.length > 0,
      );
      if (incomplete.length === 0) {
        if (evaluated.length > 0) {
          postPlanCard(
            chat,
            planMode,
            evaluated,
            language,
            outside || evaluated.some((entry) => entry.outsideInputs.length > 0),
            changingPlanMsg?.id,
          );
        }
        return [];
      }
      const startId = newId("start");
      const planRequest = {
        mode: planMode,
        flows: evaluated.map((entry) => ({
          flowId: entry.flow.id,
          values: entry.typedGiven,
          ...(entry.outsideInputs.length ? { outsideInputs: entry.outsideInputs } : {}),
        })),
        ...(changingPlanMsg ? { replacingCardId: changingPlanMsg.id } : {}),
      };
      const at = now().toISOString();
      for (const entry of incomplete) {
        const questionId = newId("question");
        const cardId = newId("msg");
        const card = buildAsk(
          { id: entry.flow.id, name: entry.manifest.name, inputs: entry.inputs },
          entry.result,
          {
            questionId,
            canUseLast: canUseLast(entry.inputs, entry.remembered),
            remembered: entry.remembered,
            given: entry.typedGiven,
            outsideInputs: entry.outsideInputs,
          },
        );
        store.putQuestion({
          id: questionId,
          flowId: entry.flow.id,
          chatId,
          messageId: cardId,
          kind: "inputs",
          state: "open",
          createdAt: at,
          updatedAt: at,
          source: "chat",
          proactive: false,
          flowHash: entry.flow.hash,
          given: entry.typedGiven,
          ...(entry.outsideInputs.length ? { outsideInputs: entry.outsideInputs } : {}),
          missing: [...entry.result.missing, ...entry.result.invalid.map((x) => x.inputId)],
          pendingStart: {
            startId,
            source: "chat",
            request: planRequest,
          },
        });
        const seq = (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1;
        store.putMessage({
          id: cardId,
          chatId,
          seq,
          at,
          role: "flowdriven",
          kind: "card",
          outside: entry.outsideInputs.length > 0,
          language,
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
      }
      return [];
    }
    const targets =
      intent.intent === "fill_inputs"
        ? open
          ? [{ flowId: open.flowId, values: intent.values }]
          : []
        : intent.flows;
    const posted: (
      | {
          role: "flowdriven";
          kind: "line";
          outside: boolean;
          language: string;
          line: { key: string; params?: Record<string, string | number> };
        }
      | {
          role: "flowdriven";
          kind: "card";
          outside: boolean;
          language: string;
          card:
            | ReturnType<typeof buildAsk>
            | {
                type: "ask_run";
                state: "open";
                flowId: string;
                name: string;
                values: { label: string; text: string }[];
                typedValues: Record<string, TypedValue>;
                outsideInputs: string[];
                questionId?: string;
              };
          line?: { key: string; params?: Record<string, string | number> };
          chips?: { kind: "act"; action: string; label: { key: string } }[];
        }
    )[] = [];
    const triggerMsg = store.getMessage(messageId);
    const personMessage = triggerMsg?.outside ? "" : triggerMsg?.text;
    for (const target of targets) {
      const flow = store.getFlow(target.flowId);
      if (!flow) continue;
      const manifest = flow.manifest as { name: string; inputs?: ParseInputDecl[] };
      const inputs = manifest.inputs ?? [];
      const question = intent.intent === "fill_inputs" ? open : undefined;
      const remembered = store.listRemembered(flow.id);
      const priorStrings = questionGivenToStrings(inputs, question?.given);
      const rawGiven = { ...priorStrings, ...target.values };
      const result = fillInputs(inputs, {
        given: rawGiven,
        remembered,
        ...(intent.intent === "fill_inputs" && intent.useLast ? { last: remembered } : {}),
        ctx: inputContext(question),
      });
      const priorOutside = new Set(question?.outsideInputs ?? []);
      const invalidIds = new Set(result.invalid.map((e) => e.inputId));
      const droppedIds = new Set(result.dropped.map((e) => e.inputId));
      const nextGiven: Record<string, TypedValue> = {};
      const nextOutsideInputs: string[] = [];
      for (const rawDecl of inputs) {
        const decl = normalizeDecl(rawDecl);
        if (decl.type === "secret_ref") continue;
        const value = result.values[decl.id];
        if (!value || value.type === "secret_ref") continue;
        const newRaw = Object.hasOwn(target.values, decl.id) ? target.values[decl.id] : undefined;
        if (
          newRaw !== undefined &&
          newRaw.trim() !== "" &&
          !invalidIds.has(decl.id) &&
          !droppedIds.has(decl.id)
        ) {
          nextGiven[decl.id] = value;
          if (
            isGivenOutside(value, newRaw, {
              hasOutsideContext: outside || priorOutside.has(decl.id),
              personMessage,
              decl,
            })
          ) {
            nextOutsideInputs.push(decl.id);
          }
        } else if (question && Object.hasOwn(question.given, decl.id)) {
          nextGiven[decl.id] = value;
          if (priorOutside.has(decl.id)) nextOutsideInputs.push(decl.id);
        } else if (intent.intent === "fill_inputs" && intent.useLast) {
          const lastRow = remembered.find(
            (row) =>
              row.kind === "last" &&
              !row.outside &&
              row.inputId === decl.id &&
              JSON.stringify(value) === JSON.stringify(row.value),
          );
          if (lastRow) nextGiven[decl.id] = value;
        }
      }
      if (
        intent.intent === "run" &&
        directStart &&
        startRequest &&
        (flowState(store, flow.id, skillHash) !== "confirmed" ||
          findOpenQuestion(store, flow.id) !== undefined ||
          (!result.missing.length && !result.invalid.length))
      ) {
        const chat = store.getChat(chatId);
        if (!chat) continue;
        const outcome = attemptStart(chat, flow.id, "chat", {
          chatId,
          messageId,
          inputs: result.values,
          outsideInputs: nextOutsideInputs,
          agent: { agent: chat.agent, model: chat.model, choice: "chat" },
        });
        if (!outcome) continue;
        starts?.push(outcome);
        postStart(chat, outcome, result.values, nextOutsideInputs, language);
        continue;
      }
      if (result.missing.length || result.invalid.length) {
        if (!question) {
          const existingOpen = findOpenQuestion(store, flow.id);
          if (existingOpen && existingOpen.chatId !== chatId) {
            const at = now().toISOString();
            postAlreadyWaiting(store, {
              chatId,
              openChatId: existingOpen.chatId,
              flowName: manifest.name,
              at,
              newId,
            });
            touchQuestionChat(store, existingOpen.chatId, at);
            continue;
          }
        }
        const questionId = question?.id ?? newId("question");
        const cardId = newId("msg");
        if (question) {
          const old = store.getMessage(question.messageId);
          if (old?.card) store.putMessage({ ...old, card: { ...old.card, state: "replaced" } });
        }
        const card = buildAsk({ id: flow.id, name: manifest.name, inputs }, result, {
          questionId,
          canUseLast: canUseLast(inputs, remembered),
          remembered,
          given: nextGiven,
          outsideInputs: nextOutsideInputs,
        });
        const at = now().toISOString();
        const { outsideInputs: _oldOutside, ...questionBase } = question ?? {};
        const pendingStart = question?.pendingStart
          ? (() => {
              const { outsideInputs: _oldReqOutside, ...reqBase } = question.pendingStart.request;
              return {
                ...question.pendingStart,
                request: {
                  ...reqBase,
                  ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
                },
              };
            })()
          : {
              startId: newId("start"),
              source: "chat" as const,
              request: {
                ...(intent.intent === "run_chain"
                  ? { mode: "chain" }
                  : intent.intent === "run_together"
                    ? { mode: "together" }
                    : {}),
                ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
              },
            };
        store.putQuestion({
          ...questionBase,
          id: questionId,
          flowId: flow.id,
          chatId,
          messageId: cardId,
          kind: "inputs",
          state: "open",
          createdAt: question?.createdAt ?? at,
          updatedAt: at,
          source: question?.source ?? "chat",
          proactive: question?.proactive ?? false,
          flowHash: flow.hash,
          given: nextGiven,
          ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
          missing: [...result.missing, ...result.invalid.map((x) => x.inputId)],
          pendingStart,
        });
        const seq = (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1;
        store.putMessage({
          id: cardId,
          chatId,
          seq,
          at,
          role: "flowdriven",
          kind: "card",
          outside: nextOutsideInputs.length > 0,
          language,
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
      } else {
        const isMultiFlow =
          question?.pendingStart.request.mode === "chain" ||
          question?.pendingStart.request.mode === "together";
        const at = now().toISOString();
        const saveAnsweredQuestion = (runId?: string) => {
          if (!question) return;
          const { outsideInputs: _oldOutside, ...questionBase } = question;
          const { outsideInputs: _oldReqOutside, ...reqBase } = question.pendingStart.request;
          store.putQuestion({
            ...questionBase,
            given: nextGiven,
            ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
            missing: [],
            state: "answered",
            updatedAt: at,
            answeredAt: at,
            ...(runId ? { runId } : {}),
            pendingStart: {
              ...question.pendingStart,
              request: {
                ...reqBase,
                ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
              },
            },
          });
          if (question.proactive) clearedNotices?.push(questionNoticeId(question.id));
          const old = store.getMessage(question.messageId);
          if (old?.card) store.putMessage({ ...old, card: { ...old.card, state: "answered" } });
        };
        if (question && isMultiFlow) {
          const { outsideInputs: _previousOutside, ...base } = question;
          const { outsideInputs: _previousRequestOutside, ...request } = question.pendingStart.request;
          store.putQuestion({
            ...base,
            given: nextGiven,
            missing: [],
            updatedAt: at,
            ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
            pendingStart: {
              ...question.pendingStart,
              request: {
                ...request,
                ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
              },
            },
          });
          const req = question.pendingStart.request as {
            mode: "chain" | "together";
            flows?: {
              flowId: string;
              values: Record<string, TypedValue | string>;
              outsideInputs?: string[];
            }[];
            replacingCardId?: string;
          };
          const sameStartQuestions = store
            .listQuestions()
            .filter((q) => q.chatId === chatId && q.pendingStart.startId === question.pendingStart.startId);
          if (sameStartQuestions.every((q) => q.missing.length === 0)) {
            const chat = store.getChat(chatId);
            if (chat) {
              const flowEntries = planTargetsFromQuestions(req.flows, sameStartQuestions, question.flowId);
              const evaluated = evaluatePlanFlows(chatId, messageId, outside, flowEntries);
              if (
                evaluated.length > 0 &&
                evaluated.every((e) => e.result.missing.length === 0 && e.result.invalid.length === 0)
              ) {
                for (const q of sameStartQuestions) {
                  store.putQuestion({ ...q, state: "answered", answeredAt: at, updatedAt: at });
                  if (q.proactive) clearedNotices?.push(questionNoticeId(q.id));
                  const prior = store.getMessage(q.messageId);
                  if (prior?.card) store.putMessage({ ...prior, card: { ...prior.card, state: "answered" } });
                }
                postPlanCard(
                  chat,
                  req.mode,
                  evaluated,
                  language,
                  outside || evaluated.some((entry) => entry.outsideInputs.length > 0),
                  req.replacingCardId,
                );
              }
            }
          }
        } else if (
          intent.intent === "fill_inputs" &&
          question &&
          !outside &&
          nextOutsideInputs.length === 0 &&
          startRequest
        ) {
          const chat = store.getChat(chatId);
          let runId: string | undefined;
          if (chat) {
            const { outsideInputs: _priorOutside, ...questionBase } = question;
            const { outsideInputs: _priorRequestOutside, ...requestBase } = question.pendingStart.request;
            store.putQuestion({
              ...questionBase,
              given: nextGiven,
              missing: [],
              updatedAt: at,
              ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
              pendingStart: {
                ...question.pendingStart,
                request: {
                  ...requestBase,
                  ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
                },
              },
            });
            const outcome = attemptStart(chat, flow.id, answerSource(question), {
              ...question.pendingStart.request,
              chatId,
              messageId,
              questionId: question.id,
              inputs: result.values,
              outsideInputs: nextOutsideInputs,
              agent: { agent: chat.agent, model: chat.model, choice: "chat" },
            });
            if (!outcome) continue;
            starts?.push(outcome);
            postStart(chat, outcome, result.values, nextOutsideInputs, language);
            if (outcome.outcome === "started") runId = outcome.runId;
          }
          if (runId) saveAnsweredQuestion(runId);
        } else {
          if (question) {
            store.putQuestion({
              ...question,
              given: nextGiven,
              missing: [],
              updatedAt: at,
              ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
            });
            const old = store.getMessage(question.messageId);
            if (old?.card) store.putMessage({ ...old, card: { ...old.card, state: "replaced" } });
          }
          if (
            intent.intent === "run" ||
            (intent.intent === "fill_inputs" && question && (outside || nextOutsideInputs.length > 0))
          ) {
            posted.push({
              role: "flowdriven",
              kind: "card",
              outside: outside || nextOutsideInputs.length > 0,
              language,
              card: {
                type: "ask_run",
                state: "open",
                flowId: flow.id,
                name: manifest.name,
                values: displayValuesFor(inputs, result.values),
                typedValues: typedValuesWithoutSecrets(inputs, result.values),
                outsideInputs: nextOutsideInputs,
                ...(question ? { questionId: question.id } : {}),
              },
            });
          }
        }
      }
    }
    return posted;
  };

  type ImproveIntent = Extract<ParsedIntent, { intent: "improve_flow" }>;
  type PendingImproveTurn = {
    pendingImproveChange?: boolean;
    pendingChange?: ImproveIntent["change"];
    pendingOutside?: boolean;
    pendingFlowId?: string;
  };
  const improveSubjectId = (chat: ChatRow) => {
    const subject = chat.subject as { kind?: string; flowId?: string } | undefined;
    return subject?.kind === "improve" ? subject.flowId : undefined;
  };

  const resolveImproveFlow = (
    heads: FlowHead[],
    intent: ImproveIntent,
    pendingFlowId?: string,
    subjectFlowId?: string,
  ) => {
    const query = (intent.flowName ?? "").trim().toLocaleLowerCase();
    const exact = heads.find((head) => head.name.toLocaleLowerCase() === query);
    const words = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const wholeWord = new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, "iu");
    const matches = exact ? [exact] : heads.filter((head) => query && wholeWord.test(head.name));
    const id = pendingFlowId ?? intent.flowIds[0];
    const selected = id
      ? heads.find((head) => head.id === id)
      : (heads.find((head) => head.id === intent.flowName?.trim()) ??
        (matches.length === 1
          ? matches[0]
          : intent.change || intent.cannot
            ? heads.find((head) => head.id === subjectFlowId)
            : undefined));
    return { selected, matches };
  };

  const enqueueMessageTurn = (chatId: string, messageId: string) => {
    let callAgent: string | undefined;
    let callBilling: "plan" | "per_use" | undefined;
    turns.enqueue({
      chatId,
      start() {
        const rawChat = store.getChat(chatId);
        if (!rawChat) return undefined;
        const currentChat = reconcileModel(rawChat);
        const allMessages = store.listMessages(chatId);
        const message = allMessages.find((item) => item.id === messageId);
        if (!message) return undefined;
        const text = message.text ?? "";
        const pending = message.turn as PendingImproveTurn | undefined;
        const subjectFlowId = improveSubjectId(currentChat);
        const improveFlowId = pending?.pendingFlowId ?? subjectFlowId;
        const allFlows = store.listFlows();
        const activeFlows = allFlows.filter((flow) => !store.getFlowHead(flow.id)?.deletedAt);
        const openQuestions = store.listQuestions().filter((q) => q.state === "open" && q.chatId === chatId);
        const pendingApprovals = store.listApprovals({ state: "pending" });
        const allRuns = store.listRuns();
        const openDraft = store.listDrafts(chatId).find((draft) => draft.state === "drafted");
        const turnSkill = message.turn as { skillId?: string; skillDraft?: boolean } | undefined;
        const skillId = message.byButton || turnSkill?.skillDraft ? turnSkill?.skillId : undefined;
        let skillDraft: { skillId: string; skillName: string; skillHash: string; text: string } | undefined;
        if (skillId) {
          const row = store.getHarnessState(currentChat.agent);
          if (
            store.getSetting("agentPermission") !== "on" ||
            agentNeedForState(row?.state, row?.problem?.code)
          )
            return undefined;
          const source = skillSource(skillId, { home: skillHome, flowdrivenDir: skillFlowdrivenDir });
          const skillName = skillId.slice(skillId.indexOf(":") + 1);
          store.putMessage({
            id: newId("msg"),
            chatId,
            seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
            at: now().toISOString(),
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: currentChat.language,
            line: { key: "chat.readingSkill", params: { skill: skillName } },
          });
          const loaded = source?.kind === "installed" ? readSkillFolder(source.dir, source.name) : undefined;
          if (!loaded?.ok) {
            const missing = !loaded || loaded.code === "missing";
            store.putMessage({
              id: newId("msg"),
              chatId,
              seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
              at: now().toISOString(),
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: currentChat.language,
              line: missing
                ? { key: "chat.skillNotFound", params: { skill: skillName } }
                : { key: "chat.skillUnreadable", params: { reason: loaded.code } },
            });
            store.putMessage({
              ...message,
              turn: { ...(message.turn as object), state: "failed", endedAt: now().toISOString() },
            });
            markChanged?.("chats");
            return undefined;
          }
          const { name, description, body, hash } = loaded.skill;
          skillDraft = {
            skillId,
            skillName: name,
            skillHash: hash,
            text: JSON.stringify({ name, description, body }),
          };
        }
        const contextInput = {
          ...(skillDraft ? { skill: { text: skillDraft.text } } : {}),
          chat: currentChat,
          ...(openDraft
            ? {
                draft: {
                  text: openDraft.files["flow.yaml"] ?? "",
                  outside:
                    openDraft.outside ||
                    (!!openDraft.flowId &&
                      ["import", "market", "skill"].includes(
                        store.getFlowHead(openDraft.flowId)?.origin.kind ?? "",
                      )),
                },
              }
            : {}),
          messages: allMessages.filter((item) => item.seq <= message.seq),
          flows: activeFlows.map((flow) => {
            const head = store.getFlowHead(flow.id);
            const confirmation = store.getConfirmation(flow.id);
            return {
              ...flow,
              outside:
                !!head &&
                ["import", "market", "skill"].includes(head.origin.kind) &&
                confirmation?.hash !== head.headHash,
            };
          }),
          remembered: allFlows.flatMap((flow) => store.listRemembered(flow.id)),
          runs: allRuns,
          decisions: pendingApprovals,
          questions: openQuestions,
          now: now(),
        };
        const buildCall = (improveFlowId?: string) => {
          const context = buildContext({ ...contextInput, improveFlowId });
          const call = {
            chatId,
            messageId,
            agent: currentChat.agent,
            model: currentChat.model,
            tools: [],
            schema: intentJsonSchema(toolNames),
            text:
              renderPrompt(context, appLanguage(store, languages)) +
              (pending?.pendingImproveChange
                ? "\nThe person selected a flow for their earlier change request. Continue that improve request using their earlier words; do not interpret the selection as a request to run the flow."
                : ""),
            parts: context.parts,
          };
          return { call, context };
        };
        const { call, context } = buildCall(improveFlowId);
        const heads = store.listFlowHeads().filter((head) => !head.deletedAt);
        const outsideInContext = context.hasOutside || pending?.pendingOutside === true;
        const existingTurn =
          typeof message.turn === "object" && message.turn !== null && !Array.isArray(message.turn)
            ? (message.turn as Record<string, unknown>)
            : {};
        store.putMessage({
          ...message,
          turn: {
            ...existingTurn,
            ...(skillDraft ? { skillHash: skillDraft.skillHash, skillName: skillDraft.skillName } : {}),
            state: "running",
            agent: currentChat.agent,
            model: currentChat.model,
            startedAt: now().toISOString(),
            outsideInContext,
            ...(skillDraft
              ? {
                  otherOutside: context.parts.some(
                    (part, index) => part.outside && context.kinds[index] !== "skill",
                  ),
                }
              : {}),
          },
        });
        const flowNames = activeFlows
          .map((flow) => (flow.manifest as { name?: string } | undefined)?.name)
          .filter((name): name is string => typeof name === "string" && name.length > 0);
        const openCards = allMessages
          .filter((m) => {
            if (m.card?.state !== "open") return false;
            const card = m.card as { type?: string; approvalId?: unknown };
            return !(
              card.type === "decision" &&
              typeof card.approvalId === "string" &&
              store.getApproval(card.approvalId)?.state !== "pending"
            );
          })
          .map((m) => {
            const rawCard = m.card as { type?: string; state?: string; flowId?: unknown };
            return {
              type:
                rawCard.type === "runs" &&
                Array.isArray((m.card as { runs?: unknown }).runs) &&
                (m.card as unknown as { runs: { id?: string; runId?: string }[] }).runs.some((run) => {
                  const runId = run.id ?? run.runId;
                  return runId && store.listApprovals({ state: "pending", runId }).length > 0;
                })
                  ? "decision"
                  : (rawCard.type ?? ""),
              state: rawCard.state ?? "open",
              ...(typeof rawCard.flowId === "string" ? { flowId: rawCard.flowId } : {}),
            };
          });
        return {
          call,
          seeFlow: (intent) => {
            const { selected } = resolveImproveFlow(heads, intent, pending?.pendingFlowId, subjectFlowId);
            if (
              !selected ||
              selected.id === improveFlowId ||
              !activeFlows.some((flow) => flow.id === selected.id)
            )
              return undefined;
            const secondView = buildCall(selected.id);
            if (secondView.context.hasOutside && !outsideInContext) {
              const latest = store.getMessage(messageId);
              if (latest) {
                const turn =
                  latest.turn && typeof latest.turn === "object" && !Array.isArray(latest.turn)
                    ? (latest.turn as Record<string, unknown>)
                    : {};
                store.putMessage({ ...latest, turn: { ...turn, outsideInContext: true } });
              }
            }
            return { call: secondView.call, hasOutside: secondView.context.hasOutside };
          },
          messageId,
          ...(skillDraft ? { skillDraft: true } : {}),
          personText: text,
          fromChip: message.fromChip === true || message.byButton === true,
          outside: message.outside,
          outsideInContext,
          chatLanguage: currentChat.language,
          registeredLanguages: languages,
          agentName: agentDisplayName(currentChat.agent),
          canCall: () => {
            if (store.getSetting("agentPermission") !== "on") return false;
            const row = store.getHarnessState(currentChat.agent);
            return agentNeedForState(row?.state, row?.problem?.code) === undefined;
          },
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
                state: flowState(store, flow.id, skillHash),
                ...(deletedAt ? { deletedAt } : {}),
              };
            }),
            agent: currentChat.agent,
            activeRunIds: allRuns
              .filter((run) => [...STOPPABLE_STATES, "paused"].includes(run.state))
              .map((run) => run.id),
            chatRuns: allRuns
              .filter((run) => run.start?.chatId === chatId && isNoteEligibleState(run.state))
              .map((run) => ({
                runId: run.id,
                flowId: run.flowId,
                flowName: run.flowName ?? flowNameOf(run.flowId),
                state: run.state,
                startedAt: run.startedAt,
              })),
            openQuestions: openQuestions.map((q) => ({
              id: q.id,
              flowId: q.flowId,
              state: q.state,
              kind: q.kind,
            })),
            openCards,
          },
          draftedFlows: store
            .listDrafts(chatId)
            .filter((draft) => draft.state === "drafted")
            .map((draft) => {
              const parsed = parseManifest(parseFlowYaml(draft.files["flow.yaml"] ?? ""));
              return { id: parsed.ok ? parsed.manifest.id : "", name: draft.name };
            }),
          askedMakeQuestion: allMessages.some(
            (item, index) =>
              item.role === "agent" &&
              item.chips !== undefined &&
              allMessages
                .slice(0, index)
                .some(
                  (previous) => (previous.turn as { intent?: string } | undefined)?.intent === "make_flow",
                ) &&
              !allMessages.slice(index + 1).some((later) => later.card?.type === "draft"),
          ),
          activeFlowCount: store.listFlowHeads().filter((head) => !head.deletedAt).length,
          flowNames,
          statusSnapshot: () => statusSnapshot(),
          activeRuns: () => activeRuns(),
          starterChips: starterChips(),
        };
      },
      onWaiting() {
        const message = store.listMessages(chatId).find((item) => item.id === messageId);
        if (message) store.putMessage({ ...message, turn: { ...(message.turn as object), state: "queued" } });
        markChanged?.("chats");
      },
      onAdmitted() {
        const billing = callAgent ? store.getHarnessState(callAgent)?.billing : undefined;
        callBilling = billing === "plan" || billing === "per_use" ? billing : undefined;
        const message = store.listMessages(chatId).find((item) => item.id === messageId);
        if (message)
          store.putMessage({ ...message, turn: { ...(message.turn as object), state: "running" } });
        markChanged?.("chats");
      },
      onAttempt(attempt) {
        const chat = store.getChat(chatId);
        callAgent = chat?.agent;
        const billing = callAgent ? store.getHarnessState(callAgent)?.billing : undefined;
        callBilling = billing === "plan" || billing === "per_use" ? billing : undefined;
        const message = store.listMessages(chatId).find((item) => item.id === messageId);
        if (!message) return;
        store.putMessage({
          ...message,
          turn: {
            ...(message.turn as object),
            attempts: attempt,
          },
        });
      },
      onAttemptDone(usage) {
        if (!callAgent) return;
        store.addUsage({
          at: now().toISOString(),
          runId: chatId,
          stepId: messageId,
          itemKey: "",
          attempt: usage.attempt,
          kind: "brain",
          harness: callAgent,
          models: usage.call?.models ?? [],
          turns: usage.call?.turns ?? 0,
          wallMs: usage.call?.wallMs ?? usage.wallMs,
          queuedMs: 0,
          exit: usage.exit,
          ...(usage.call?.costUsd !== undefined ? { costUsd: usage.call.costUsd } : {}),
          ...(callBilling ? { billing: callBilling } : {}),
        });
      },
      complete(outcome) {
        const current = store.getChat(chatId);
        const message = store.listMessages(chatId).find((item) => item.id === messageId);
        if (!current || !message) return;
        const pending = message.turn as PendingImproveTurn | undefined;
        const subjectFlowId = improveSubjectId(current);
        const improveFlowId = pending?.pendingFlowId ?? subjectFlowId;
        if (
          pending?.pendingImproveChange &&
          (outcome.inputIntent ||
            outcome.intent === "run" ||
            outcome.intent === "run_chain" ||
            outcome.intent === "run_together")
        ) {
          if (improveFlowId) {
            outcome.inputIntent = undefined;
            outcome.posted = [];
            outcome.intent = "improve_flow";
            outcome.improveIntent = {
              intent: "improve_flow",
              flows: [],
              flowIds: [improveFlowId],
              reply: "",
              language: current.language,
              ...(pending.pendingChange ? { change: pending.pendingChange } : {}),
            };
          }
        }
        if (
          pending?.pendingChange &&
          outcome.improveIntent &&
          !outcome.improveIntent.change &&
          !outcome.improveIntent.cannot
        ) {
          outcome.improveIntent.change = pending.pendingChange;
        }
        const endedAt = now().toISOString();
        let nextSkillId: string | undefined;
        let noteAdded = false;
        const clearedNotices: string[] = [];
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
          const skillTurn = message.turn as { skillId?: string; changeDraftId?: string } | undefined;
          const skillDraft =
            skillTurn?.skillId ||
            (skillTurn?.changeDraftId && store.getDraft(skillTurn.changeDraftId)?.madeFrom);
          const folderTouches = outcome.improveIntent?.change
            ? [
                ...(outcome.improveIntent.change.addTouches ?? []),
                ...(outcome.improveIntent.change.replaceTouches ?? []),
              ]
            : !skillDraft
              ? (outcome.makeIntent?.draft?.touches ?? [])
              : [];
          for (const touch of folderTouches) {
            const tool = readTool(touch.tool, toolNames);
            if (!touch.place || effectCatalog.find((entry) => entry.tool === tool)?.place?.kind !== "folder")
              continue;
            const result = readFolderPlace(touch.place, { home, dataDir, volumes });
            if (!("refused" in result)) continue;
            const keys = {
              form: "chat.folderOutside",
              outsideHome: "chat.folderOutside",
              outsideDrive: "chat.folderOutside",
              wide: "chat.folderWhole",
              driveRoot: "chat.folderWhole",
              hidden: "chat.folderHidden",
              library: "chat.folderLibrary",
              own: "chat.folderOwn",
              backup: "chat.folderBackup",
              notConnected: "chat.folderNoDrive",
            } as const;
            store.putMessage({
              id: newId("msg"),
              chatId,
              seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
              at: endedAt,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: outcome.language ?? current.language,
              line: {
                key: keys[result.refused],
                params: { folder: touch.place.replace(/^folder:/, "").slice(0, 80) },
              },
            });
            store.appendAudit({
              at: endedAt,
              kind: "chat_folder_refused",
              detail: { reason: result.refused },
            });
            return;
          }
          if (outcome.noteRun) {
            const liveRun = store.getRun(outcome.noteRun.runId);
            if (liveRun && isNoteEligibleState(liveRun.state)) {
              const noteId = newId("note");
              store.updateRun(liveRun.id, {
                notes: [
                  ...(liveRun.notes ?? []),
                  {
                    id: noteId,
                    text: outcome.noteRun.text,
                    at: endedAt,
                    state: "waiting",
                    outside: outcome.noteRun.outside,
                  },
                ],
              });
              store.appendAudit({
                at: endedAt,
                kind: "run_note_added",
                runId: liveRun.id,
                detail: { runId: liveRun.id, noteId, outside: outcome.noteRun.outside },
              });
              noteAdded = true;
            }
          }
          if (outcome.cancelQuestion) {
            const question = selectInputQuestion(store.listQuestions().filter((q) => q.chatId === chatId));
            if (question) {
              store.putQuestion({ ...question, state: "cancelled", updatedAt: endedAt });
              if (question.proactive) clearedNotices.push(questionNoticeId(question.id));
              const old = store.getMessage(question.messageId);
              if (old?.card) store.putMessage({ ...old, card: { ...old.card, state: "cancelled" } });
              outcome.posted.push({
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: current.language,
                line: { key: "chat.questionCancelled" },
              });
            }
          }
          if (
            (message.turn as { skillId?: string } | undefined)?.skillId &&
            outcome.failure === "not_understood"
          )
            outcome.posted.unshift({
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: current.language,
              line: { key: "chat.draftFailed" },
            });
          if (outcome.skillIntent) {
            const requested = outcome.skillIntent.skillId ?? outcome.skillIntent.skillName;
            try {
              if (requested) nextSkillId = skillLibrary.resolveSkill(requested).id;
            } catch {
              /* An unknown name is answered with choices. */
            }
            if (!nextSkillId) {
              const choices = skillLibrary.list();
              outcome.posted.push({
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: outcome.language ?? current.language,
                line: requested
                  ? { key: "chat.unknownSkill", params: { skill: requested } }
                  : { key: "chat.whichSkill" },
                chips: choices.map((skill, index) => ({
                  kind: "suggestion",
                  index,
                  label: { text: skill.name },
                })),
              });
            } else {
              const updated = store.getMessage(messageId);
              if (updated)
                store.putMessage({
                  ...updated,
                  turn: {
                    ...(updated.turn as object),
                    skillId: nextSkillId,
                    skillDraft: true,
                    state: "queued",
                  },
                });
            }
          }
          const inputIntents =
            outcome.inputIntent?.intent === "fill_inputs" && outcome.inputIntent.flows
              ? outcome.inputIntent.flows.map((target) => ({
                  ...(outcome.inputIntent as Extract<ParsedIntent, { intent: "fill_inputs" }>),
                  flows: undefined,
                  flowId: target.flowId,
                  values: target.values,
                }))
              : outcome.inputIntent
                ? [outcome.inputIntent]
                : [];
          const inputPosts = inputIntents.flatMap((inputIntent) =>
            inputTurn(
              chatId,
              messageId,
              inputIntent,
              outcome.language ?? current.language,
              Boolean((message.turn as { outsideInContext?: boolean } | undefined)?.outsideInContext),
              outcome.directStart,
              undefined,
              undefined,
              clearedNotices,
            ),
          );
          if (
            outcome.intent === "stop" &&
            outcome.posted.some((post) => post.line?.key === "chat.nothingRunning") &&
            store
              .listQuestions()
              .some(
                (question) =>
                  question.state === "open" &&
                  question.pendingStart.request.chatId === chatId &&
                  typeof question.pendingStart.request.chainId === "string",
              )
          ) {
            outcome.posted = outcome.posted.map((post) =>
              post.line?.key === "chat.nothingRunning"
                ? { ...post, line: { key: "chat.useTheButtons" } }
                : post,
            );
          }
          const posted =
            outcome.noteRun && !noteAdded
              ? [
                  ...outcome.posted.filter((post) => post.line?.key !== "chat.noteAdded"),
                  nothingRunningMessage(outcome.language ?? current.language),
                ]
              : outcome.posted;
          const runAgent = resolveRunAgent(store, "chat", { chatId });
          const refuseChange = (issues: { code: string; path: string }[]) => {
            store.putMessage({
              ...message,
              turn: {
                ...(message.turn as object),
                state: "failed",
                attempts: outcome.attempts,
                failure: "not_understood",
                endedAt,
              },
            });
            posted.splice(
              0,
              posted.length,
              turnFailedCardMessage({
                forMessageId: messageId,
                failure: "not_understood",
                language: outcome.language ?? current.language,
                agentName: agentDisplayName(current.agent),
                chips: starterChips(),
              }),
            );
            store.appendAudit({
              at: endedAt,
              kind: "chat_turn_failed",
              detail: {
                chatId,
                messageId,
                agent: current.agent,
                model: current.model,
                failure: "not_understood",
                issues: issues.map(({ code, path }) => ({ code, path })),
              },
            });
          };
          const invalidDraft = (
            files: Record<string, string>,
            onItsOwn: string[],
            parsed = parseManifest(parseFlowYaml(files["flow.yaml"] ?? "")),
            offeredIds: string[] = [],
          ): boolean => {
            const capability = agentCapability(runAgent.agent);
            if (
              parsed.ok &&
              !canRun(capability, parsed.manifest, onItsOwn).ok &&
              !(offeredIds.length && canRun(capability, parsed.manifest, [...onItsOwn, ...offeredIds]).ok)
            ) {
              posted.splice(0, posted.length, {
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: outcome.language ?? current.language,
                line: { key: "chat.agentCannotRunFlow", params: { agent: agentDisplayName(runAgent.agent) } },
              });
              return true;
            }
            const issues = parsed.ok
              ? validateManifest(parsed.manifest, { files: new Set(Object.keys(files)) }).filter(
                  (issue) => issue.severity === "error",
                )
              : parsed.issues;
            if (!issues.length) return false;
            refuseChange(issues);
            return true;
          };
          /** Keeps a card only when the screen can draw it: one that does not fit would keep the chat from opening. */
          const keepCard = (cardId: string, put: () => void) => {
            let fits = true;
            try {
              store.transaction(() => {
                put();
                const row = store.getMessage(cardId);
                try {
                  fits = row !== undefined && CardView.safeParse(toMessageView(row).card).success;
                } catch {
                  fits = false;
                }
                if (!fits) throw new Error("The card does not fit.");
              });
            } catch (error) {
              if (fits) throw error;
              refuseChange([{ code: "card_limit", path: "card" }]);
            }
          };
          if (outcome.scheduleIntent) {
            const intent = outcome.scheduleIntent;
            const outside = Boolean(
              (message.turn as { outsideInContext?: boolean } | undefined)?.outsideInContext,
            );
            const target =
              intent.flowIds[0] ??
              store.listFlowHeads().find((head) => head.name.toLowerCase() === intent.flowName?.toLowerCase())
                ?.id;
            const flow = target ? store.getFlow(target) : undefined;
            const hash = target ? store.getConfirmation(target)?.hash : undefined;
            const spec = intent.intent === "schedule" ? ScheduleSpec.safeParse(intent.schedule) : undefined;
            if (target && flow && hash && (intent.intent === "unschedule" || spec?.success)) {
              const name = store.getFlowHead(target)?.name ?? target;
              const currentSchedule = toFlowSummary(flow, store, now(), zone()).schedule;
              const card =
                intent.intent === "unschedule"
                  ? {
                      type: "unschedule" as const,
                      state: "open" as const,
                      flowId: target,
                      name,
                      schedule: currentSchedule,
                      confirmedHash: hash,
                    }
                  : spec?.success
                    ? scheduleCard({
                        flowId: target,
                        name,
                        confirmedHash: hash,
                        schedule: scheduleView(
                          outside && spec.data.type !== "manual"
                            ? { ...spec.data, whenItsTime: "ask" }
                            : spec.data,
                          target,
                        ),
                        ...(currentSchedule.type !== "manual" ? { replaces: currentSchedule } : {}),
                      })
                    : undefined;
              if (card)
                posted.push({
                  role: "flowdriven",
                  kind: "card",
                  outside,
                  language: outcome.language ?? current.language,
                  card,
                });
            }
          }
          if (outcome.improveIntent) {
            const intent = outcome.improveIntent;
            if (intent.change) {
              if (intent.change.addTouches)
                intent.change.addTouches = intent.change.addTouches.map(readTouch);
              if (intent.change.replaceTouches)
                intent.change.replaceTouches = intent.change.replaceTouches.map(readTouch);
            }
            const heads = store.listFlowHeads().filter((head) => !head.deletedAt);
            const { selected, matches } = resolveImproveFlow(
              heads,
              intent,
              pending?.pendingFlowId,
              subjectFlowId,
            );
            const lang = outcome.language ?? current.language;
            if (intent.cannot) {
              posted.push({
                role: "agent",
                kind: "reply",
                outside: Boolean(
                  (message.turn as { outsideInContext?: boolean } | undefined)?.outsideInContext,
                ),
                text: intent.cannot.reason,
                language: lang,
              });
            } else if (!selected) {
              const choices = matches.length ? matches : heads;
              posted.push({
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: lang,
                line: { key: "chat.whichFlow" },
                chips: choices.map((head, index) => ({
                  kind: "suggestion" as const,
                  index,
                  label: { text: head.name },
                })),
              });
            } else if (!intent.change) {
              store.putChat({ ...current, subject: { kind: "improve", flowId: selected.id } });
              posted.push({
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: lang,
                line: { key: "chat.whatToChange", params: { flow: selected.name } },
                chips: [
                  { kind: "suggestion", index: 0, label: { key: "chat.improveSummary" } },
                  ...(store.getSchedule(selected.id)?.type === "weekdays" &&
                  store.getSchedule(selected.id)?.time === "17:00"
                    ? []
                    : [{ kind: "suggestion" as const, index: 1, label: { key: "chat.improveWeekday" } }]),
                ],
              });
            } else {
              const flow = store.getFlow(selected.id);
              const parsed = flow ? parseManifest(flow.manifest) : undefined;
              const baseConfirmation = store.getConfirmation(selected.id);
              if (
                !flow ||
                !parsed?.ok ||
                parsed.manifest.format !== "flowdriven-flow/1.2" ||
                baseConfirmation?.hash !== selected.headHash
              )
                throw new Error("Invalid flow for change");
              const manifest = parsed.manifest;
              const matched = matchChange(manifest, intent.change);
              intent.change = matched.change;
              const duplicateStep = intent.change.addSteps?.find((step) =>
                manifest.steps.some((existing) => existing.title === step.title),
              );
              const duplicateTouch = intent.change.addTouches?.find((touch) =>
                manifest.touches?.some((existing) => existing.id === touch.id),
              );
              if (matched.issues.length) {
                refuseChange(matched.issues);
              } else if (duplicateStep || duplicateTouch) {
                const touchWords = duplicateTouch?.id.toLowerCase().split("-") ?? [];
                const existingStep =
                  duplicateTouch &&
                  manifest.steps.find((step) => {
                    const words: string[] = step.title?.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
                    return touchWords.every((word) => words.includes(word));
                  });
                posted.push({
                  role: "flowdriven",
                  kind: "line",
                  outside: false,
                  language: lang,
                  line: {
                    key: "chat.alreadyPart",
                    params: {
                      step: duplicateStep?.title ?? existingStep?.title ?? duplicateTouch?.sentence ?? "",
                      flow: selected.name,
                    },
                  },
                });
              } else {
                const fixed = fixedPlaces({
                  messages: store.listMessages(chatId).filter((item) => item.seq <= message.seq),
                  knownAccounts: [],
                  home,
                  places: [
                    ...(intent.change.addTouches ?? []),
                    ...(intent.change.replaceTouches ?? []),
                  ].flatMap((touch) => (touch.place ? [touch.place] : [])),
                });
                const baseDraftId = flow.savedBy?.draftId;
                const baseFixed = baseDraftId
                  ? (store.getDraft(baseDraftId)?.fixedTouchIds ?? [])
                  : (manifest.touches ?? []).map((touch) => touch.id);
                const codexFileParentOfferTouchIds = (manifest.touches ?? [])
                  .filter((touch) => {
                    if (
                      !baseConfirmation.codexOfferTouchIds?.includes(touch.id) ||
                      touch.effect !== "local_write" ||
                      touch.place?.kind !== "folder" ||
                      intent.change?.removeTouches?.includes(touch.id)
                    )
                      return false;
                    const replacement = intent.change?.replaceTouches?.find((item) => item.id === touch.id);
                    if (!replacement) return true;
                    const ref = manifest.requirements.find(
                      (item) => item.type === "path" && item.id === touch.place?.value,
                    )?.ref;
                    return (
                      ref !== undefined &&
                      replacement.place === `folder:${ref}` &&
                      touch.covers.length === 1 &&
                      touch.covers[0] === replacement.tool &&
                      effectCatalog.find((item) => item.tool === replacement.tool)?.effect === touch.effect
                    );
                  })
                  .map((touch) => touch.id);
                const fixedTouchIds = [
                  ...(manifest.touches ?? [])
                    .filter(
                      (touch) =>
                        baseFixed.includes(touch.id) &&
                        !(intent.change?.replaceTouches ?? []).some((item) => item.id === touch.id) &&
                        !(intent.change?.removeTouches ?? []).includes(touch.id),
                    )
                    .map((touch) => touch.id),
                  ...[...(intent.change.addTouches ?? []), ...(intent.change.replaceTouches ?? [])]
                    .filter((touch) => {
                      if (touch.place && fixed.includes(touch.place)) return true;
                      const previous = (manifest.touches ?? []).find((item) => item.id === touch.id);
                      const entry = effectCatalog.find((item) => item.tool === touch.tool);
                      const effect = entry?.effect ?? "change";
                      const kind = entry?.place?.kind ?? (effect === "run_command" ? "command" : undefined);
                      let value = touch.place?.toLowerCase();
                      if (value && (kind === "account" || kind === "folder")) {
                        value = value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
                        if (!/^[a-z]/.test(value)) value = `place-${value}`;
                      }
                      return (
                        (intent.change?.replaceTouches ?? []).some((item) => item.id === touch.id) &&
                        baseFixed.includes(touch.id) &&
                        previous?.effect === effect &&
                        previous.place?.kind === kind &&
                        (kind === "folder"
                          ? typeof touch.place === "string" &&
                            previous.place?.label === touch.place.replace(/^folder:/, "")
                          : previous.place?.value === value)
                      );
                    })
                    .map((touch) => touch.id),
                ].filter((id) => !codexFileParentOfferTouchIds.includes(id));
                const changeCard = buildChangeCard(
                  {
                    steps: manifest.steps,
                    touches: manifest.touches ?? [],
                    rules: store
                      .listRules()
                      .filter((rule) => rule.flowId === selected.id)
                      .map((rule) => ({
                        ...rule,
                        place: unpinnedPlace(rule.place, baseConfirmation.pins.folders),
                      })),
                  },
                  intent.change,
                  { catalog: effectCatalog, fixedPlaces: fixed },
                );
                const touchEffects = new Map([
                  ...(manifest.touches ?? []).map((touch) => [touch.id, touch.effect] as const),
                  ...[...(intent.change.replaceTouches ?? []), ...(intent.change.addTouches ?? [])].map(
                    (touch) =>
                      [
                        touch.id,
                        effectCatalog.find((entry) => entry.tool === touch.tool)?.effect ?? "change",
                      ] as const,
                  ),
                ]);
                changeCard.lists.onItsOwn = changeCard.lists.onItsOwn.filter((id) => {
                  if (touchEffects.get(id) === "read" || fixedTouchIds.includes(id)) return true;
                  changeCard.lists.asksFirst.push(id);
                  return false;
                });
                const files = buildChangeFiles(flow.files, manifest, intent.change, {
                  catalog: effectCatalog,
                  lists: changeCard.lists,
                });
                const changed = parseManifest(parseFlowYaml(files["flow.yaml"] ?? ""));
                const offer =
                  changed.ok && runAgent.agent === "codex"
                    ? codexPermissionOffer(
                        changed.manifest,
                        codexPermissionTouches(changed.manifest, changeCard.lists.onItsOwn)
                          .filter((touch) => codexFileParentOfferTouchIds.includes(touch.id))
                          .map((touch) => touch.id),
                        baseConfirmation.pins.folders,
                      )
                    : undefined;
                const touches =
                  changed.ok && "touches" in changed.manifest ? (changed.manifest.touches ?? []) : [];
                const offeredIds = (offer?.chips ?? []).flatMap(({ index }) =>
                  touches[index] ? [touches[index].id] : [],
                );
                const draftOfferIds =
                  runAgent.agent === "codex"
                    ? offeredIds
                    : changed.ok
                      ? codexPermissionTouches(changed.manifest, changeCard.lists.onItsOwn)
                          .filter((touch) => codexFileParentOfferTouchIds.includes(touch.id))
                          .map((touch) => touch.id)
                      : [];
                if (!invalidDraft(files, changeCard.lists.onItsOwn, changed, offeredIds)) {
                  const draftId = newId("draft");
                  const cardId = newId("msg");
                  const outside = Boolean(
                    (message.turn as { outsideInContext?: boolean } | undefined)?.outsideInContext,
                  );
                  keepCard(cardId, () => {
                    store.putDraft({
                      id: draftId,
                      chatId,
                      messageId: cardId,
                      kind: "change",
                      state: "drafted",
                      createdAt: endedAt,
                      updatedAt: endedAt,
                      files,
                      hash: contentHash(
                        new Map(Object.entries(files).map(([name, value]) => [name, Buffer.from(value)])),
                      ),
                      name: selected.name,
                      nameAdjusted: false,
                      lists: changeCard.lists,
                      newTouchIds: changeCard.newTouchIds,
                      changes: changeCard.changes,
                      fixedTouchIds,
                      ...(draftOfferIds.length ? { codexFileParentOfferTouchIds: draftOfferIds } : {}),
                      flowId: selected.id,
                      baseHash: selected.headHash,
                      activeRuleIds: store
                        .listRules()
                        .filter((rule) => rule.flowId === selected.id && rule.state === "active")
                        .map((rule) => rule.id)
                        .sort(),
                      outside,
                      assumptions: [],
                    });
                    store.putMessage({
                      id: cardId,
                      chatId,
                      seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
                      at: endedAt,
                      role: "flowdriven",
                      kind: "card",
                      outside,
                      ...(offer?.chips.length ? offer : {}),
                      card: { type: "change", state: "open", draftId } as MessageRow["card"],
                    });
                    if (subjectFlowId && subjectFlowId !== selected.id) {
                      store.putChat({
                        ...(store.getChat(chatId) ?? current),
                        subject: { kind: "improve", flowId: selected.id },
                      });
                    }
                  });
                }
              }
            }
          }
          if (outcome.makeIntent?.draft) {
            const sourceSkill = message.turn as
              | {
                  skillId?: string;
                  skillHash?: string;
                  skillName?: string;
                  outsideInContext?: boolean;
                  otherOutside?: boolean;
                  changeDraftId?: string;
                }
              | undefined;
            const madeFrom =
              sourceSkill?.skillId && sourceSkill.skillHash && sourceSkill.skillName
                ? {
                    skillId: sourceSkill.skillId,
                    skillHash: sourceSkill.skillHash,
                    skillName: sourceSkill.skillName,
                  }
                : sourceSkill?.changeDraftId
                  ? store.getDraft(sourceSkill.changeDraftId)?.madeFrom
                  : undefined;
            const rawDraft = {
              ...outcome.makeIntent.draft,
              touches: outcome.makeIntent.draft.touches.map(readTouch),
            };
            const messages = store.listMessages(chatId).filter((item) => item.seq <= message.seq);
            const fixed = fixedPlaces({
              messages,
              knownAccounts: [],
              home,
              places: rawDraft.touches.flatMap((touch) => (touch.place ? [touch.place] : [])),
            });
            const draft = madeFrom
              ? {
                  ...rawDraft,
                  schedule: { type: "manual" },
                  touches: rawDraft.touches
                    .filter((touch) => {
                      const entry = effectCatalog.find((item) => item.tool === touch.tool);
                      return (
                        !(["Bash", "Write"].includes(touch.tool) && !entry) &&
                        !(entry?.place?.kind === "folder" && touch.place && !fixed.includes(touch.place))
                      );
                    })
                    .map((touch) => ({
                      ...touch,
                      place: touch.place && fixed.includes(touch.place) ? touch.place : null,
                    })),
                }
              : rawDraft;
            const card = buildDraftCard(draft, {
              catalog: effectCatalog,
              fixedPlaces: fixed,
              flowNames: store
                .listFlowHeads()
                .filter((head) => !head.deletedAt)
                .map((head) => head.name),
            });
            const fileParents = new Set<string>();
            if (
              message.role === "person" &&
              !message.outside &&
              !message.pasted &&
              !message.fromChip &&
              !message.byButton
            ) {
              // A user may name the output file directly. Offer only its immediate parent.
              for (const match of (message.text ?? "").matchAll(
                /(?<![\p{L}\p{N}/])(?:~\/|\/)[^\s"'\x60<>]+/gu,
              )) {
                if (
                  /^[^\S\n]+(?:[^/\n~]{0,60}[^\s/~]\/)+[^/\n]{0,60}\.\p{L}/u.test(
                    (message.text ?? "").slice(match.index + match[0].length),
                  )
                )
                  continue;
                // The full stop or bracket after the file belongs to the sentence, not to the file.
                const path = match[0].replace(/[.,;:!?)\]}…]+$/u, "");
                const ref = path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
                const extension = extname(ref).slice(1);
                if (!/\p{L}/u.test(extension) || /^[A-Z]$/u.test(extension)) continue;
                const file = resolveExtraFolder(ref, { home, dataDir, volumes });
                if (!file.ok) continue;
                try {
                  if (statSync(file.path, { throwIfNoEntry: false })?.isDirectory()) continue;
                } catch {
                  continue;
                }
                const parent = dirname(ref);
                const folder = resolveExtraFolder(parent, { home, dataDir, volumes });
                if (!folder.ok) continue;
                try {
                  // "~/Clients/Acme Ltd" is typed without quotes: then "Acme" is only half of a name.
                  // A Mac disk reads capitals and both forms of an accent as one name.
                  const plain = (name: string) => name.normalize("NFC").toLowerCase();
                  const half = plain(`${basename(ref)} `);
                  if (readdirSync(folder.path).some((name) => plain(name).startsWith(half))) continue;
                } catch {}
                fileParents.add(parent);
              }
            }
            const fixedTouchIds = draft.touches
              .filter((touch) => touch.place && fixed.includes(touch.place))
              .map((touch) => touch.id);
            if (runAgent.agent === "codex") {
              const needsPermission = draft.touches
                .filter((touch) =>
                  effectCatalog.some(
                    (entry) =>
                      entry.tool === touch.tool && ["local_write", "run_command"].includes(entry.effect),
                  ),
                )
                .map((touch) => touch.id);
              const moved = card.lists.onItsOwn.filter((id) => needsPermission.includes(id));
              card.lists.onItsOwn = card.lists.onItsOwn.filter((id) => !needsPermission.includes(id));
              card.lists.asksFirst.push(...moved);
            }
            const files = buildDraftFiles(card, {
              flowId: newFlowId(store, card.name),
              catalog: effectCatalog,
              lists: card.lists,
            });
            if (madeFrom) {
              const manifest = JSON.parse(files["flow.yaml"] ?? "{}") as {
                requirements: object[];
                steps: object[];
              };
              manifest.requirements.push({
                id: madeFrom.skillName,
                type: "skill",
                ref: madeFrom.skillId,
                required: true,
              });
              manifest.steps = manifest.steps.map((step) => ({ ...step, uses: [madeFrom.skillName] }));
              files["flow.yaml"] = JSON.stringify(manifest);
            }
            const parsed = parseManifest(parseFlowYaml(files["flow.yaml"] ?? ""));
            const touches = parsed.ok && "touches" in parsed.manifest ? (parsed.manifest.touches ?? []) : [];
            const codexFileParentOfferTouchIds = touches
              .filter(
                (touch) =>
                  touch.effect === "local_write" &&
                  !fixedTouchIds.includes(touch.id) &&
                  parsed.ok &&
                  parsed.manifest.requirements.some(
                    (item) =>
                      item.type === "path" &&
                      item.id === touch.place?.value &&
                      fileParents.has(item.ref ?? ""),
                  ),
              )
              .map((touch) => touch.id);
            const offered =
              runAgent.agent === "codex" && parsed.ok
                ? codexPermissionTouches(parsed.manifest, card.lists.onItsOwn).filter(
                    (touch) =>
                      (fixedTouchIds.includes(touch.id) || codexFileParentOfferTouchIds.includes(touch.id)) &&
                      card.lists.asksFirst.includes(touch.id),
                  )
                : [];
            const offer = parsed.ok
              ? codexPermissionOffer(
                  parsed.manifest,
                  offered.map((touch) => touch.id),
                )
              : undefined;
            const offeredIds = (offer?.chips ?? []).flatMap(({ index }) =>
              touches[index] ? [touches[index].id] : [],
            );
            if (!invalidDraft(files, card.lists.onItsOwn, parsed, offeredIds)) {
              const draftId = newId("draft");
              const cardId = newId("msg");
              keepCard(cardId, () => {
                for (const old of store.listDrafts(chatId).filter((item) => item.state === "drafted")) {
                  store.putDraft({ ...old, state: "replaced", updatedAt: endedAt });
                  const previous = store.getMessage(old.messageId);
                  if (previous?.card)
                    store.putMessage({ ...previous, card: { ...previous.card, state: "replaced" } });
                }
                const schedule =
                  card.schedule.type !== "manual" ? ScheduleSpec.safeParse(card.schedule) : undefined;
                store.putDraft({
                  id: draftId,
                  chatId,
                  messageId: cardId,
                  kind: "new_flow",
                  state: "drafted",
                  createdAt: endedAt,
                  updatedAt: endedAt,
                  files,
                  hash: contentHash(
                    new Map(Object.entries(files).map(([name, value]) => [name, Buffer.from(value)])),
                  ),
                  name: card.name,
                  ...(madeFrom ? { madeFrom } : {}),
                  nameAdjusted: card.nameAdjusted,
                  lists: card.lists,
                  fixedTouchIds,
                  ...(codexFileParentOfferTouchIds.length ? { codexFileParentOfferTouchIds } : {}),
                  ...(schedule?.success && schedule.data.type !== "manual"
                    ? { schedule: { ...schedule.data, whenItsTime: schedule.data.whenItsTime ?? "ask" } }
                    : {}),
                  outside: Boolean(madeFrom ? sourceSkill?.otherOutside : sourceSkill?.outsideInContext),
                  assumptions: card.assumptions ?? [],
                });
                if (madeFrom) {
                  for (const post of posted.splice(0))
                    store.putMessage({
                      id: newId("msg"),
                      chatId,
                      seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
                      at: endedAt,
                      ...post,
                    });
                }
                store.putMessage({
                  id: cardId,
                  chatId,
                  seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
                  at: endedAt,
                  role: "flowdriven",
                  kind: "card",
                  outside: Boolean(madeFrom ? sourceSkill?.otherOutside : sourceSkill?.outsideInContext),
                  ...(offer?.chips.length ? offer : {}),
                  card: { type: "draft", state: "open", draftId } as MessageRow["card"],
                });
              });
            }
          }
          let seq = store.listMessages(chatId).at(-1)?.seq ?? 0;
          for (const post of [...posted, ...inputPosts]) {
            if (post.line?.params) {
              post.line.params = Object.fromEntries(
                Object.entries(post.line.params).map(([key, value]) => {
                  if (typeof value !== "string" || value.length <= 400) return [key, value];
                  let cut = value.slice(0, 400);
                  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
                  return [key, cut];
                }),
              );
            }
            seq += 1;
            store.putMessage({
              id: newId("msg"),
              chatId,
              seq,
              at: endedAt,
              ...post,
              ...(post.line?.key === "chat.whichFlow" &&
              outcome.improveIntent &&
              (outcome.improveIntent.change ||
                !/^(?:please\s+)?(?:improve(?:\s+(?:a|the|this|my))?(?:\s+[\p{L}\p{N}-]+){0,2}|(?:change|edit)\s+(?:a|the|this|my)\s+flow)[.!?]?$/iu.test(
                  (message.text ?? "").trim(),
                ))
                ? {
                    turn: {
                      pendingImproveChange: true,
                      ...((message.turn as { outsideInContext?: boolean } | undefined)?.outsideInContext
                        ? { pendingOutside: true }
                        : {}),
                      ...(outcome.improveIntent.change
                        ? { pendingChange: outcome.improveIntent.change }
                        : {}),
                    },
                  }
                : {}),
            });
          }
          if (outcome.auditFailure) {
            store.appendAudit({
              at: endedAt,
              kind: "chat_turn_failed",
              detail: {
                chatId,
                messageId,
                agent: current.agent,
                model: current.model,
                failure: outcome.auditFailure,
              },
            });
          }
        });
        for (const noticeId of clearedNotices) clearNotice?.(noticeId);
        markChanged?.("chats");
        if (outcome.failure === "spending_limit") {
          markChanged?.("activity");
          markChanged?.("approvals");
          markChanged?.("settings");
        }
        if (noteAdded) markChanged?.("runs");
        if (nextSkillId) enqueueMessageTurn(chatId, messageId);
      },
      onAbortQueued() {
        const current = store.getChat(chatId);
        const message = store.listMessages(chatId).find((item) => item.id === messageId);
        if (!current || !message || !isRecoverableTurn(message.turn)) return;
        const endedAt = now().toISOString();
        store.transaction(() => {
          store.putMessage({
            ...message,
            turn: interruptTurnRecord(message.turn, endedAt),
          });
          store.putMessage({
            id: newId("msg"),
            chatId,
            seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
            at: endedAt,
            ...turnFailedCardMessage({
              forMessageId: messageId,
              failure: "interrupted",
              language: current.language,
              agentName: agentDisplayName(current.agent),
              chips: starterChips(),
            }),
          });
          store.appendAudit({
            at: endedAt,
            kind: "chat_turn_failed",
            detail: {
              chatId,
              messageId,
              agent: current.agent,
              model: current.model,
              failure: "interrupted",
            },
          });
        });
        markChanged?.("chats");
      },
    });
  };

  return {
    stop: turns.stop,
    abortTurns: turns.abortAll,
    recoverTurns() {
      const at = now().toISOString();
      const chips = starterChips();
      let recovered = false;
      for (const chat of store.listChats()) {
        const messages = store.listMessages(chat.id);
        const pending = messages.filter((message) => isRecoverableTurn(message.turn));
        if (pending.length === 0) continue;
        recovered = true;
        store.transaction(() => {
          let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
          for (const message of pending) {
            store.putMessage({
              ...message,
              turn: interruptTurnRecord(message.turn, at),
            });
            seq += 1;
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq,
              at,
              ...turnFailedCardMessage({
                forMessageId: message.id,
                failure: "interrupted",
                language: chat.language,
                agentName: agentDisplayName(chat.agent),
                chips,
              }),
            });
            store.appendAudit({
              at,
              kind: "chat_turn_failed",
              detail: {
                chatId: chat.id,
                messageId: message.id,
                agent: chat.agent,
                model: chat.model,
                failure: "interrupted",
              },
            });
          }
        });
      }
      if (recovered) markChanged?.("chats");
    },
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
        const existing = store.listChats().find((chat) => {
          const messages = store.listMessages(chat.id);
          if (messages.length === 0) return true;
          if (messages.length !== 1 || !initial.fallbackNote) return false;
          const message = messages[0];
          return (
            message?.kind === "note" &&
            message.line?.key === "chat.mainAgentNotReady" &&
            message.language === language &&
            message.line.params?.main === initial.fallbackNote.main &&
            message.line.params?.agent === initial.fallbackNote.agent &&
            message.line.params?.reason === initial.fallbackNote.reason
          );
        });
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
        if (initial.fallbackNote && store.listMessages(chatId).length === 0) {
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

    makeFromSkill(input: OperationInput<"skills.makeFlow">) {
      if (store.getSetting("agentPermission") !== "on")
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      const skill = skillLibrary.resolveWithoutReading(input.skillId);
      const at = now().toISOString();
      const initial = resolveInitialAgent();
      const chatId = newId("chat");
      const messageId = newId("msg");
      const language = appLanguage(store, languages);
      const row = store.getHarnessState(initial.agent);
      const need = agentNeedForState(row?.state, row?.problem?.code);
      store.transaction(() => {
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
          subject: { kind: "skill", skillId: skill.id },
        });
        store.putMessage({
          id: messageId,
          chatId,
          seq: 1,
          at,
          role: "person",
          kind: "line",
          outside: false,
          byButton: true,
          language,
          line: { key: "chat.makeFromSkill", params: { skill: skill.name } },
          turn: {
            state: need ? "done" : "queued",
            agent: initial.agent,
            model: initial.model,
            queuedAt: at,
            attempts: 0,
            outsideInContext: false,
            skillId: skill.id,
            skillDraft: true,
          },
        });
        if (need)
          store.putMessage({
            id: newId("msg"),
            chatId,
            seq: 2,
            at,
            ...agentNeededCardMessage({
              need,
              agentId: initial.agent,
              agentName: agentDisplayName(initial.agent),
              language,
            }),
          });
      });
      markChanged?.("chats");
      if (!need) enqueueMessageTurn(chatId, messageId);
      return { chatId };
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
      const existingChat = store.getChat(input.chatId);
      if (!existingChat) throw new RunnerError("not_found", "Chat not found.");
      const starter = "starter" in input ? starters()[input.starter] : undefined;
      if ("starter" in input && !starter) throw new RunnerError("invalid_input", "Unknown starter.");
      if (store.getSetting("agentPermission") !== "on") {
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      }
      if (!starter && turns.state(input.chatId).queued >= 20)
        throw new RunnerError("unavailable", "Chat is busy.");
      const formOpen = store
        .listMessages(input.chatId)
        .some((message) => message.card?.type === "form" && message.card.state === "open");
      const chat = starter || formOpen ? existingChat : reconcileModel(existingChat);
      const agentRow = starter || formOpen ? undefined : store.getHarnessState(chat.agent);
      const need =
        starter || formOpen ? undefined : agentNeedForState(agentRow?.state, agentRow?.problem?.code);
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
        let seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
        store.putMessage({
          id,
          chatId: chat.id,
          seq,
          at,
          role: "person",
          kind: starter ? "line" : "text",
          outside: "pasted" in input && input.pasted === true,
          ...(starter
            ? { line: starter.label, fromChip: true, language: chat.language }
            : {
                text,
                pasted: "pasted" in input && input.pasted === true,
                ...(need || formOpen
                  ? {}
                  : {
                      turn: {
                        state: "queued",
                        agent: chat.agent,
                        model: chat.model,
                        queuedAt: at,
                        attempts: 0,
                        outsideInContext: false,
                      },
                    }),
              }),
        });
        if (formOpen) {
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
            line: { key: "chat.fillInForm" },
          });
        } else if (need) {
          seq += 1;
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq,
            at,
            ...agentNeededCardMessage({
              need,
              agentId: chat.agent,
              agentName: agentDisplayName(chat.agent),
              language: chat.language,
            }),
          });
        }
      });
      markChanged?.("chats");
      if (formOpen) return { messageId: id, turn: "form_open" as const };
      if (need) {
        return { messageId: id, turn: "not_ready" as const };
      }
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
          const msg = statusMessage(statusSnapshot(), chat.language);
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            ...msg,
          });
        }
      } else {
        enqueueMessageTurn(chat.id, id);
      }
      return { messageId: id, turn: "queued" as const };
    },
    act(input: OperationInput<"chats.act">) {
      const chat = store.getChat(input.chatId);
      if (!chat) throw new RunnerError("not_found", "Chat not found.");
      const cardMsg = store.listMessages(chat.id).find((item) => item.id === input.messageId);
      if (!cardMsg || (!cardMsg.card && (input.action !== "suggestion" || !cardMsg.chips?.length)))
        throw new RunnerError("not_found", "Card not found.");
      if (
        input.action !== "suggestion" &&
        (input.action !== "retry_turn" || cardMsg.card?.type !== "turn_failed") &&
        (input.action !== "use_form" || cardMsg.card?.type !== "inputs_ask") &&
        (input.action !== "use_last_answers" || cardMsg.card?.type !== "inputs_ask") &&
        (input.action !== "not_now" ||
          (cardMsg.card?.type !== "ask_run" && cardMsg.card?.type !== "run_offer")) &&
        (input.action !== "run" || cardMsg.card?.type !== "ask_run") &&
        (input.action !== "run_now" || cardMsg.card?.type !== "run_offer") &&
        (input.action !== "start" || cardMsg.card?.type !== "plan") &&
        (input.action !== "change_plan" || cardMsg.card?.type !== "plan") &&
        (input.action !== "change_draft" || cardMsg.card?.type !== "draft") &&
        (input.action !== "save_flow" || cardMsg.card?.type !== "draft") &&
        (input.action !== "save_change" || cardMsg.card?.type !== "change") &&
        (input.action !== "cancel_change" || cardMsg.card?.type !== "change") &&
        (input.action !== "confirm_flow" || cardMsg.card?.type !== "confirm") &&
        (input.action !== "choose" || cardMsg.card?.type !== "choose") &&
        (input.action !== "submit_form" || cardMsg.card?.type !== "form") &&
        (input.action !== "cancel_question" ||
          (cardMsg.card?.type !== "form" && cardMsg.card?.type !== "inputs_ask")) &&
        (input.action !== "stop_runs" || cardMsg.card?.type !== "stop") &&
        (input.action !== "keep_running" || cardMsg.card?.type !== "stop") &&
        (input.action !== "set_schedule" || cardMsg.card?.type !== "schedule") &&
        (input.action !== "skip_schedule" || cardMsg.card?.type !== "schedule") &&
        (input.action !== "turn_off_schedule" || cardMsg.card?.type !== "unschedule") &&
        (input.action !== "keep_schedule" || cardMsg.card?.type !== "unschedule") &&
        (input.action !== "every_time" || cardMsg.card?.type !== "repeat_offer") &&
        (input.action !== "only_this_time" || cardMsg.card?.type !== "repeat_offer") &&
        (input.action !== "propose_schedule" ||
          cardMsg.card?.type !== "run_offer" ||
          !("suggested" in cardMsg.card))
      ) {
        throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
      }
      if (
        (input.action === "save_change" || input.action === "cancel_change") &&
        cardMsg.card?.type === "change" &&
        "draftId" in cardMsg.card
      ) {
        const draftId = cardMsg.card.draftId;
        if (typeof draftId !== "string") throw new RunnerError("not_found", "Draft not found.");
        const draft = store.getDraft(draftId);
        if (!draft || !draft.flowId) throw new RunnerError("not_found", "Draft not found.");
        if (draft.state !== "drafted" || cardMsg.card.state !== "open")
          throw new RunnerError("conflict", "Card already answered.", { reason: "card_answered" });
        const head = store.getFlowHead(draft.flowId);
        if (!head || head.deletedAt)
          throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
        const activeRuleIds = store
          .listRules()
          .filter((rule) => rule.flowId === draft.flowId && rule.state === "active")
          .map((rule) => rule.id)
          .sort();
        if (
          input.action === "save_change" &&
          (head.headHash !== draft.baseHash ||
            JSON.stringify(activeRuleIds) !== JSON.stringify(draft.activeRuleIds ?? []))
        ) {
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at: now().toISOString(),
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: chat.language,
            line: { key: "chat.changeStale" },
          });
          markChanged?.("chats");
          throw new RunnerError("conflict", "Flow changed.", { reason: "card_stale" });
        }
        const posted = store.transaction(() => {
          const at = now().toISOString();
          if (input.action === "cancel_change") {
            store.putDraft({ ...draft, state: "cancelled", updatedAt: at });
            store.putMessage({ ...cardMsg, card: { ...cardMsg.card, type: "change", state: "cancelled" } });
            return [] as string[];
          }
          const source = draft.files["flow.yaml"];
          if (!source) throw new RunnerError("invalid_input", "Flow manifest missing.");
          let parsed: ReturnType<typeof parseManifest>;
          try {
            parsed = parseManifest(parseFlowYaml(source));
          } catch {
            throw new RunnerError("invalid_input", "Invalid flow manifest.");
          }
          if (
            !parsed.ok ||
            hasErrors(validateManifest(parsed.manifest, { files: new Set(Object.keys(draft.files)) }))
          )
            throw new RunnerError("invalid_input", "Invalid flow manifest.");
          const hash = contentHash(
            new Map(Object.entries(draft.files).map(([path, value]) => [path, Buffer.from(value)])),
          );
          if (hash !== draft.hash)
            throw new RunnerError("conflict", "Draft changed.", { reason: "card_stale" });
          const previous = store.getConfirmation(draft.flowId as string);
          const base = previous && store.getFlow(draft.flowId as string, previous.hash);
          const checked = checkCodexDraftFolders(
            draft,
            parsed.manifest,
            cardMsg,
            chat,
            previous?.pins.folders ?? {},
          );
          if (checked.posted) return undefined;
          const eligible =
            previous?.hash === draft.baseHash ? (draft.codexFileParentOfferTouchIds ?? []) : [];
          // The note outlives the agent, but only Codex turns a press on its button into a rule.
          const accepted =
            resolveRunAgent(store, "chat", { chatId: chat.id }).agent === "codex"
              ? eligible.filter((id) => draft.codexOfferTouchIds?.includes(id))
              : [];
          checkConfirmable(parsed.manifest, draft.lists.onItsOwn, [
            ...(draft.fixedTouchIds ?? []),
            ...accepted,
          ]);
          const folders = folderPins(
            parsed.manifest,
            base && previous
              ? { manifest: importManifestSchema.parse(base.manifest), pins: previous.pins.folders }
              : undefined,
          );
          const pins = Object.fromEntries(Object.entries(folders).map(([id, pin]) => [id, pin.path]));
          const saved = store.addVersion(draft.flowId as string, draft.files, {
            savedBy: { kind: "save_change", draftId },
          });
          confirmFlow(
            { flowId: saved.id, hash: saved.hash, onItsOwn: draft.lists.onItsOwn, pins },
            "save_change",
            { eligible, accepted },
          );
          store.putDraft({
            ...draft,
            state: "saved",
            updatedAt: at,
            saved: { flowId: saved.id, hash: saved.hash, at },
          });
          store.putMessage({
            ...cardMsg,
            card: {
              ...cardMsg.card,
              type: "change",
              state: "answered",
              answer: { action: "save_change", at },
            },
          });
          const id = newId("msg");
          store.putMessage({
            id,
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: chat.language,
            line: { key: "chat.changeSaved" },
          });
          return [id];
        });
        const updated = store.getMessage(cardMsg.id);
        if (!updated) throw new RunnerError("not_found", "Card not found.");
        markChanged?.("chats");
        if (!posted) throw new RunnerError("conflict", "The write folder changed.", { reason: "card_stale" });
        if (input.action === "save_change") {
          markChanged?.("flows");
          markChanged?.("rules");
          markChanged?.("activity");
        }
        return { card: CardView.parse(toMessageView(updated).card), posted };
      }
      if (input.action === "save_flow" && cardMsg.card?.type === "draft" && "draftId" in cardMsg.card) {
        const draftId = cardMsg.card.draftId;
        if (typeof draftId !== "string") throw new RunnerError("not_found", "Draft not found.");
        const draft = store.getDraft(draftId);
        if (!draft) throw new RunnerError("not_found", "Draft not found.");
        if (draft.state === "saved" && draft.saved) {
          return { card: CardView.parse(toMessageView(cardMsg).card), posted: [] };
        }
        if (draft.state === "replaced" || cardMsg.card.state === "replaced") {
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at: now().toISOString(),
            role: "flowdriven",
            kind: "line",
            outside: false,
            language: chat.language,
            line: { key: "chat.draftReplaced" },
          });
          markChanged?.("chats");
          throw new RunnerError("conflict", "Draft replaced.", { reason: "card_replaced" });
        }
        if (draft.madeFrom && skillHash(draft.madeFrom.skillId) !== draft.madeFrom.skillHash) {
          const skillId = draft.madeFrom.skillId;
          const target = store
            .listMessages(chat.id)
            .find((m) => (m.turn as { skillId?: string } | undefined)?.skillId === draft.madeFrom?.skillId);
          if (!target) throw new RunnerError("not_found", "Skill turn not found.");
          const id = newId("msg");
          store.transaction(() => {
            store.putMessage({
              id,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at: now().toISOString(),
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.skillChangedReread" },
            });
            store.putMessage({
              ...target,
              turn: {
                ...resetTurnForRetry(target.turn, {
                  agent: chat.agent,
                  model: chat.model,
                  queuedAt: now().toISOString(),
                }),
                skillId,
                skillDraft: true,
              },
            });
          });
          enqueueMessageTurn(chat.id, target.id);
          markChanged?.("chats");
          return { card: CardView.parse(toMessageView(cardMsg).card), posted: [id] };
        }
        const result = store.transaction(() => {
          const fresh = store.getDraft(draftId);
          if (!fresh) throw new RunnerError("not_found", "Draft not found.");
          if (fresh.state === "saved" && fresh.saved) return { saved: fresh.saved, posted: [] as string[] };
          if (fresh.state !== "drafted")
            throw new RunnerError("conflict", "Draft replaced.", { reason: "card_replaced" });
          const source = fresh.files["flow.yaml"];
          if (!source) throw new RunnerError("invalid_input", "Flow manifest missing.");
          let parsed: ReturnType<typeof parseManifest>;
          try {
            parsed = parseManifest(parseFlowYaml(source));
          } catch {
            throw new RunnerError("invalid_input", "Invalid flow manifest.");
          }
          if (
            !parsed.ok ||
            hasErrors(validateManifest(parsed.manifest, { files: new Set(Object.keys(fresh.files)) }))
          )
            throw new RunnerError("invalid_input", "Invalid flow manifest.");
          const hash = contentHash(
            new Map(Object.entries(fresh.files).map(([path, value]) => [path, Buffer.from(value)])),
          );
          if (hash !== fresh.hash)
            throw new RunnerError("conflict", "Draft changed.", { reason: "card_stale" });
          const checked = checkCodexDraftFolders(fresh, parsed.manifest, cardMsg, chat);
          if (checked.posted) return { posted: checked.posted };
          const acceptedFileParentOffers =
            resolveRunAgent(store, "chat", { chatId: chat.id }).agent === "codex"
              ? (fresh.codexOfferTouchIds ?? []).filter((id) =>
                  fresh.codexFileParentOfferTouchIds?.includes(id),
                )
              : [];
          checkConfirmable(parsed.manifest, fresh.lists.onItsOwn, [
            ...(fresh.fixedTouchIds ?? []),
            ...acceptedFileParentOffers,
          ]);
          if (
            newFlowId(store, fresh.name) !== parsed.manifest.id ||
            store
              .listFlowHeads()
              .some((head) => !head.deletedAt && head.name.toLowerCase() === fresh.name.toLowerCase())
          ) {
            const manifest = parsed.manifest;
            const draftCard = buildDraftCard(
              {
                name: fresh.name,
                summary: manifest.summary ?? "",
                steps: manifest.steps.map((step) => step.title ?? step.id),
                inputs: manifest.inputs,
                result: ("result" in manifest ? manifest.result : undefined) ?? { kind: "report" },
                schedule: ("schedule" in manifest ? manifest.schedule : undefined) ?? { type: "manual" },
                touches: ("touches" in manifest ? (manifest.touches ?? []) : []).map((touch) => ({
                  id: touch.id,
                  sentence: touch.sentence,
                  tool: touch.covers[0] ?? "",
                  place: touch.place?.label ?? null,
                })),
                assumptions: fresh.assumptions,
              },
              {
                catalog: effectCatalog,
                fixedPlaces: [],
                flowNames: [
                  ...store
                    .listFlowHeads()
                    .filter((head) => !head.deletedAt)
                    .map((head) => head.name),
                  fresh.name,
                ],
              },
            );
            const id = newFlowId(store, draftCard.name);
            const reopened = fresh.lists.onItsOwn.filter((id) => acceptedFileParentOffers.includes(id));
            const lists = {
              ...fresh.lists,
              onItsOwn: fresh.lists.onItsOwn.filter((id) => !reopened.includes(id)),
              asksFirst: [...fresh.lists.asksFirst, ...reopened],
            };
            const generated = buildDraftFiles(draftCard, {
              flowId: id,
              catalog: effectCatalog,
              lists,
            });
            const files = {
              ...generated,
              ...fresh.files,
              "flow.yaml": JSON.stringify({ ...(parseFlowYaml(source) as object), id, name: draftCard.name }),
            };
            const at = now().toISOString();
            const replacementId = newId("draft");
            const messageId = newId("msg");
            store.putDraft({ ...fresh, state: "replaced", updatedAt: at });
            store.putMessage({ ...cardMsg, card: { ...cardMsg.card, type: "draft", state: "replaced" } });
            store.putDraft({
              ...fresh,
              id: replacementId,
              messageId,
              name: draftCard.name,
              nameAdjusted: true,
              state: "drafted",
              lists,
              codexOfferTouchIds: fresh.codexOfferTouchIds?.filter(
                (id) => !acceptedFileParentOffers.includes(id),
              ),
              codexAcceptedFolders: Object.fromEntries(
                Object.entries(fresh.codexAcceptedFolders ?? {}).filter(([id]) => !reopened.includes(id)),
              ),
              files,
              hash: contentHash(
                new Map(Object.entries(files).map(([path, value]) => [path, Buffer.from(value)])),
              ),
              createdAt: at,
              updatedAt: at,
            });
            const offer = codexPermissionOffer(manifest, reopened);
            store.putMessage({
              id: messageId,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "card",
              outside: fresh.outside,
              language: chat.language,
              line: { key: "chat.draftReplaced" },
              chips: [...(cardMsg.chips ?? []), ...offer.chips],
              codexOfferedFolders: { ...cardMsg.codexOfferedFolders, ...offer.codexOfferedFolders },
              card: { type: "draft", state: "open", draftId: replacementId } as MessageRow["card"],
            });
            return { replaced: true as const };
          }
          const saved = store.saveFlow(draftId, {
            folders: folderPins(parsed.manifest, { manifest: parsed.manifest, pins: checked.folders }),
          });
          if (fresh.codexOfferTouchIds?.length) {
            for (const rule of store.listRules()) {
              if (
                rule.flowId === saved.flowId &&
                rule.confirmationHash === saved.hash &&
                fresh.codexOfferTouchIds.includes(rule.touchId)
              )
                auditCodexOfferRule(store, rule, { draftId, chatId: chat.id });
            }
          }
          const flow = store.getFlow(saved.flowId, saved.hash);
          if (!flow) throw new RunnerError("not_found", "Saved flow missing.");
          const id = newId("msg");
          store.putMessage({
            id,
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at: now().toISOString(),
            role: "flowdriven",
            kind: "card",
            outside: false,
            language: chat.language,
            line: fresh.madeFrom
              ? { key: "chat.skillFlowReady", params: { flow: fresh.name } }
              : fresh.schedule
                ? { key: "chat.flowSaved" }
                : { key: "chat.flowReady", params: { flow: fresh.name } },
            card: runOfferCard({
              flowId: saved.flowId,
              name: fresh.name,
              ...(fresh.madeFrom
                ? {
                    suggested: {
                      type: "weekly" as const,
                      day: "fri" as const,
                      time: "16:00",
                      whenItsTime: "ask" as const,
                    },
                  }
                : {}),
              schedule: toFlowSummary(flow, store, now(), zone?.(), skillHash).schedule,
            }),
          });
          return { saved, posted: [id] };
        });
        if ("replaced" in result) {
          markChanged?.("chats");
          throw new RunnerError("conflict", "Draft name taken.", { reason: "card_replaced" });
        }
        const updated = store.getMessage(cardMsg.id);
        if (!updated) throw new RunnerError("not_found", "Card not found.");
        markChanged?.("flows");
        markChanged?.("rules");
        markChanged?.("chats");
        markChanged?.("activity");
        return { card: CardView.parse(toMessageView(updated).card), posted: result.posted };
      }
      if (cardMsg.card && cardMsg.card.state !== "open") {
        const state: string = cardMsg.card.state;
        if (state === "flow_deleted")
          throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
        const reason =
          state === "replaced"
            ? "card_replaced"
            : state === "stale"
              ? "card_stale"
              : cardMsg.card.type === "inputs_ask" || cardMsg.card.type === "form"
                ? "question_answered"
                : "card_answered";
        throw new RunnerError(
          "conflict",
          reason === "question_answered" ? "Question already answered." : "Card already answered.",
          { reason },
        );
      }
      if (cardMsg.card && ["schedule", "unschedule", "repeat_offer"].includes(cardMsg.card.type)) {
        const storedCard = cardMsg.card;
        const { confirmedHash, ...visible } = cardMsg.card as typeof cardMsg.card & {
          confirmedHash?: string;
        };
        const card = CardView.parse(visible);
        if (card.type !== "schedule" && card.type !== "unschedule" && card.type !== "repeat_offer")
          throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
        const writes =
          input.action === "set_schedule" ||
          input.action === "turn_off_schedule" ||
          input.action === "every_time";
        const posted: string[] = [];
        let answered: unknown;
        if (
          writes &&
          (!confirmedHash ||
            store.getConfirmation(card.flowId)?.hash !== confirmedHash ||
            store.getFlowHead(card.flowId)?.headHash !== confirmedHash)
        ) {
          if (input.action === "set_schedule") {
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at: now().toISOString(),
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.changeStale" },
            });
            markChanged?.("chats");
          }
          throw new RunnerError("conflict", "Flow changed.", { reason: "hash_mismatch" });
        }
        store.transaction(() => {
          if (writes) {
            if (!confirmedHash)
              throw new RunnerError("conflict", "Flow changed.", { reason: "hash_mismatch" });
            const spec =
              card.type === "schedule"
                ? {
                    type: card.schedule.type,
                    ...(card.schedule.time ? { time: card.schedule.time } : {}),
                    ...(card.schedule.day ? { day: card.schedule.day } : {}),
                    ...(card.schedule.afterFlow ? { afterFlowId: card.schedule.afterFlow.id } : {}),
                    whenItsTime: card.schedule.whenItsTime,
                  }
                : card.type === "repeat_offer"
                  ? { type: "after", afterFlowId: card.afterFlowId }
                  : { type: "manual" };
            setSchedule(
              { store, now, skillHash },
              {
                flowId: card.flowId,
                hash: confirmedHash,
                schedule: ScheduleSpec.parse(spec),
                by: "chat_card",
              },
            );
          }
          const at = now().toISOString();
          answered = { ...card, state: "answered" as const, answer: { action: input.action, at } };
          store.putMessage({
            ...cardMsg,
            card: { ...storedCard, state: "answered", answer: { action: input.action, at } },
          });
          if (input.action === "set_schedule" && card.type === "schedule") {
            const id = newId("msg");
            store.putMessage({
              id,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: {
                key: "chat.scheduleDone",
                params: {
                  flow: card.name,
                  type: card.schedule.type,
                  ...(card.schedule.time ? { time: card.schedule.time } : {}),
                  ...(card.schedule.day ? { day: card.schedule.day } : {}),
                  ...(card.schedule.afterFlow ? { afterFlow: card.schedule.afterFlow.name } : {}),
                },
              },
            });
            posted.push(id);
          }
          if (input.action === "every_time" && card.type === "repeat_offer") {
            const id = newId("msg");
            store.putMessage({
              id,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.repeatSet", params: { first: card.afterName, flow: card.name } },
            });
            posted.push(id);
          }
        });
        markChanged?.("chats");
        if (writes) markChanged?.("flows");
        return { card: CardView.parse(answered), posted };
      }
      if (input.action === "propose_schedule" && cardMsg.card?.type === "run_offer") {
        const offer = CardView.parse(cardMsg.card);
        if (offer.type !== "run_offer" || !offer.suggested)
          throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
        const hash = store.getConfirmation(offer.flowId)?.hash;
        if (!hash)
          throw new RunnerError("not_allowed", "Confirm this flow first.", { reason: "flow_not_confirmed" });
        const at = now().toISOString();
        const id = newId("msg");
        const card = scheduleCard({
          flowId: offer.flowId,
          name: offer.name,
          confirmedHash: hash,
          schedule: scheduleView(offer.suggested, offer.flowId),
          ...(offer.schedule.type === "manual" ? {} : { replaces: offer.schedule }),
        });
        store.putMessage({
          id,
          chatId: chat.id,
          seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
          at,
          role: "flowdriven",
          kind: "card",
          outside: false,
          language: chat.language,
          card,
        });
        markChanged?.("chats");
        return { card: offer, posted: [id] };
      }
      if (input.action === "keep_running" && cardMsg.card?.type === "stop") {
        ChatAct.parse({ action: input.action });
        const at = now().toISOString();
        const card = { ...cardMsg.card, state: "answered" as const, answer: { action: "keep_running", at } };
        store.putMessage({ ...cardMsg, card });
        markChanged?.("chats");
        return { card: CardView.parse(card), posted: [] };
      }
      if (input.action === "stop_runs" && cardMsg.card?.type === "stop") {
        ChatAct.parse({ action: input.action });
        const at = now().toISOString();
        const card = { ...cardMsg.card, state: "answered" as const, answer: { action: "stop_runs", at } };
        const listed =
          "runs" in cardMsg.card && Array.isArray(cardMsg.card.runs)
            ? (cardMsg.card.runs as { runId?: unknown }[])
            : [];
        const listedRuns = listed.flatMap((item) => {
          const run = typeof item.runId === "string" ? store.getRun(item.runId) : undefined;
          return run ? [run] : [];
        });
        const chainIds = new Set(
          listedRuns.flatMap((run) => (run.start?.chainId ? [run.start.chainId] : [])),
        );
        const ids = new Set(listedRuns.map((run) => run.id));
        const liveRuns = store
          .listRuns()
          .filter(
            (run) =>
              STOPPABLE_STATES.includes(run.state) &&
              (ids.has(run.id) || (run.start?.chainId && chainIds.has(run.start.chainId))),
          );
        const posted: string[] = [];
        store.transaction(() => {
          store.putMessage({ ...cardMsg, card });
          posted.push(...stopWaitingChains(chat.id, at, chainIds));
          for (const chainId of chainIds) {
            const runs = liveRuns.filter((run) => run.start?.chainId === chainId);
            const latest = runs.sort((a, b) => (b.start?.chainIndex ?? 0) - (a.start?.chainIndex ?? 0))[0];
            const plan = store.getMessage(chainId);
            if (!latest || !plan || plan.chatId !== chat.id || plan.card?.type !== "plan") continue;
            const planCard = plan.card as StoredPlanCard;
            if (planCard.stoppedRunId) continue;
            store.putMessage({ ...plan, card: { ...planCard, stoppedRunId: latest.id } as StoredPlanCard });
            const names = planCard.items
              .slice((latest.start?.chainIndex ?? 0) + 1)
              .map((item) => item.name)
              .join(", ");
            if (names) {
              const id = newId("msg");
              store.putMessage({
                id,
                chatId: chat.id,
                seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
                at,
                role: "flowdriven",
                kind: "line",
                outside: false,
                language: chat.language,
                line: { key: "chat.chainStopped", params: { names } },
              });
              posted.push(id);
            }
          }
          for (const run of liveRuns) {
            stopRun?.(run.id);
          }
          if (liveRuns.length === 0 && posted.length === 0) {
            const id = newId("msg");
            store.putMessage({
              id,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at,
              ...nothingRunningMessage(chat.language),
            });
            posted.push(id);
          }
        });
        markChanged?.("chats");
        return { card: CardView.parse(card), posted };
      }
      if (input.action === "change_plan" && cardMsg.card?.type === "plan") {
        ChatAct.parse({ action: input.action });
        const planCard = cardMsg.card as StoredPlanCard;
        if (planCard.items.some((item) => store.getFlowHead(item.flowId)?.deletedAt)) {
          throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
        }
        const at = now().toISOString();
        const msgId = newId("msg");
        const post = tellMeWhatToChangeMessage(chat.language);
        store.transaction(() => {
          store.putMessage({
            ...cardMsg,
            card: { ...planCard, changing: true } as StoredPlanCard,
          });
          store.putMessage({
            id: msgId,
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            role: post.role,
            kind: post.kind,
            outside: post.outside,
            language: post.language,
            line: post.line,
          });
        });
        markChanged?.("chats");
        const updated = toMessageView(store.getMessage(cardMsg.id) ?? cardMsg);
        return {
          ...(updated.card ? { card: CardView.parse(updated.card) } : {}),
          posted: [msgId],
        };
      }
      if (input.action === "start" && cardMsg.card?.type === "plan" && startRequest) {
        ChatAct.parse({ action: input.action });
        const planCard = cardMsg.card as StoredPlanCard;
        for (const item of planCard.items) {
          const head = store.getFlowHead(item.flowId);
          if (!head) throw new RunnerError("not_found", "Flow not found.");
          if (head.deletedAt) throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
        }
        if (store.getSetting("agentPermission") !== "on") {
          throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
        }
        const before = new Set(store.listMessages(chat.id).map((message) => message.id));
        const blocked = planCard.items.find((item) => {
          const flow = store.getFlow(item.flowId);
          const parsed = flow ? parseManifest(flow.manifest) : undefined;
          return (
            parsed?.ok &&
            flowState(store, item.flowId, skillHash) === "confirmed" &&
            !canRun(
              agentCapability(chat.agent),
              parsed.manifest,
              activeTouches(store.listRules(), item.flowId),
            ).ok
          );
        });
        if (blocked) {
          const outcome = attemptStart(chat, blocked.flowId, "chat", {
            chatId: chat.id,
            messageId: cardMsg.id,
            agent: { agent: chat.agent, model: chat.model, choice: "chat" },
          });
          if (outcome)
            postStart(
              chat,
              outcome,
              blocked.typedValues ?? {},
              [...(blocked.outsideInputs ?? [])],
              chat.language,
            );
          markChanged?.("chats");
          return {
            card: CardView.parse(planCard),
            posted: store
              .listMessages(chat.id)
              .filter((message) => !before.has(message.id))
              .map((message) => message.id),
          };
        }
        const at = now().toISOString();
        const startedAgent = { agent: chat.agent, model: chat.model, choice: "chat" as const };
        const starts: ReturnType<NonNullable<TurnStartRequest>>[] = [];
        store.transaction(() => {
          const { changing: _changing, ...cleanPlan } = planCard;
          if (planCard.mode === "chain") {
            const first = planCard.items[0];
            if (!first) throw new RunnerError("invalid_input", "Empty plan.");
            const outcome = attemptStart(chat, first.flowId, "chat", {
              chatId: chat.id,
              messageId: cardMsg.id,
              chainId: cardMsg.id,
              chainIndex: 0,
              ...(first.typedValues !== undefined ? { inputs: first.typedValues } : {}),
              ...(first.outsideInputs !== undefined ? { outsideInputs: first.outsideInputs } : {}),
              agent: startedAgent,
            });
            if (!outcome) return;
            starts.push(outcome);
            if (outcome.outcome !== "started")
              postStart(
                chat,
                outcome,
                first.typedValues ?? {},
                [...(first.outsideInputs ?? [])],
                chat.language,
              );
            if (outcome.outcome === "started") {
              store.putMessage({
                ...cardMsg,
                card: {
                  ...cleanPlan,
                  state: "answered",
                  answer: { action: "start", at },
                  agent: chat.agent,
                  model: chat.model,
                  startedAgent,
                } as StoredPlanCard,
              });
              if (outcome.outcome === "started") {
                const run = store.getRun(outcome.runId);
                let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
                const linePost = startedLineMessage(chat.language);
                seq += 1;
                store.putMessage({
                  id: newId("msg"),
                  chatId: chat.id,
                  seq,
                  at,
                  role: linePost.role,
                  kind: linePost.kind,
                  outside: linePost.outside,
                  language: linePost.language,
                  line: linePost.line,
                });
                if (run) {
                  const waiting = waitingOf?.(run.id).run;
                  const head = store.getFlowHead(run.flowId);
                  const summary = toRunSummary(
                    run,
                    run.flowName ?? first.name,
                    undefined,
                    waiting,
                    undefined,
                    head?.headHash,
                    undefined,
                    runLinkage(run, store, waiting),
                  );
                  seq += 1;
                  store.putMessage({
                    id: newId("msg"),
                    chatId: chat.id,
                    seq,
                    at,
                    role: "flowdriven",
                    kind: "card",
                    outside: false,
                    language: chat.language,
                    card: {
                      type: "runs",
                      state: "open",
                      mode: "chain",
                      chainId: cardMsg.id,
                      runs: [summary],
                      notStarted: planCard.items.slice(1).map((item) => item.name),
                    } as unknown as NonNullable<MessageRow["card"]>,
                  });
                }
              }
            }
          } else {
            const startedRuns: ReturnType<typeof toRunSummary>[] = [];
            const notStarted: string[] = [];
            for (const item of planCard.items) {
              const outcome = attemptStart(chat, item.flowId, "chat", {
                chatId: chat.id,
                messageId: cardMsg.id,
                ...(item.typedValues !== undefined ? { inputs: item.typedValues } : {}),
                ...(item.outsideInputs !== undefined ? { outsideInputs: item.outsideInputs } : {}),
                agent: startedAgent,
              });
              if (!outcome) break;
              starts.push(outcome);
              if (outcome.outcome === "started") {
                const run = store.getRun(outcome.runId);
                if (run) {
                  const waiting = waitingOf?.(run.id).run;
                  const head = store.getFlowHead(run.flowId);
                  startedRuns.push(
                    toRunSummary(
                      run,
                      run.flowName ?? item.name,
                      undefined,
                      waiting,
                      undefined,
                      head?.headHash,
                      undefined,
                      runLinkage(run, store, waiting),
                    ),
                  );
                }
              } else {
                notStarted.push(item.name);
              }
            }
            for (const [index, outcome] of starts.entries()) {
              const item = planCard.items[index];
              if (outcome.outcome !== "started")
                postStart(
                  chat,
                  outcome,
                  item?.typedValues ?? {},
                  [...(item?.outsideInputs ?? [])],
                  chat.language,
                );
            }
            if (starts.some((outcome) => outcome.outcome === "started")) {
              store.putMessage({
                ...cardMsg,
                card: {
                  ...cleanPlan,
                  state: "answered",
                  answer: { action: "start", at },
                  agent: chat.agent,
                  model: chat.model,
                  startedAgent,
                } as StoredPlanCard,
              });
            }
            if (startedRuns.length > 0) {
              let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
              const linePost = startedLineMessage(chat.language);
              seq += 1;
              store.putMessage({
                id: newId("msg"),
                chatId: chat.id,
                seq,
                at,
                role: linePost.role,
                kind: linePost.kind,
                outside: linePost.outside,
                language: linePost.language,
                line: linePost.line,
              });
              seq += 1;
              store.putMessage({
                id: newId("msg"),
                chatId: chat.id,
                seq,
                at,
                ...(runsCardMessage({
                  mode: "together",
                  runs: startedRuns,
                  notStarted,
                  language: chat.language,
                }) as Pick<MessageRow, "role" | "kind" | "outside" | "language" | "card">),
              });
            }
          }
        });
        markChanged?.("chats");
        const updated = toMessageView(store.getMessage(cardMsg.id) ?? cardMsg);
        return {
          ...(updated.card ? { card: CardView.parse(updated.card) } : {}),
          posted: store
            .listMessages(chat.id)
            .filter((message) => !before.has(message.id))
            .map((message) => message.id),
          starts,
        };
      }
      if (
        (input.action === "run" ||
          input.action === "run_now" ||
          input.action === "confirm_flow" ||
          input.action === "choose") &&
        cardMsg.card &&
        startRequest
      ) {
        const action = ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        const raw = cardMsg.card as typeof cardMsg.card & {
          flowId?: string;
          name?: string;
          hash?: string;
          then?: string;
          purpose?: string;
          options?: { value: string; label: string }[];
          typedValues?: Record<string, TypedValue>;
          outsideInputs?: string[];
          questionId?: string;
          pendingValues?: Record<string, string>;
        };
        if (action.action === "choose") {
          if (
            raw.purpose !== "flow" ||
            !raw.options?.some((option) => option.value === action.values.option)
          ) {
            throw new RunnerError("invalid_input", "Unknown option.", { reason: "unknown_action" });
          }
        }
        const targetFlowId = action.action === "choose" ? action.values.option : raw.flowId;
        if (!targetFlowId) throw new RunnerError("invalid_input", "Missing flow.");
        const question =
          action.action === "confirm_flow"
            ? store.listQuestions().find((q) => q.messageId === cardMsg.id && q.state === "open")
            : undefined;
        if (action.action === "confirm_flow") {
          if (!question || (raw.then !== "start" && raw.then !== "offer")) {
            throw new RunnerError("conflict", "Question already answered.", {
              reason: "question_answered",
            });
          }
          if (action.values.hash !== raw.hash) {
            throw new RunnerError("conflict", "Flow changed.", { reason: "hash_mismatch" });
          }
        }
        const head = store.getFlowHead(targetFlowId);
        if (!head) throw new RunnerError("not_found", "Flow not found.");
        if (head.deletedAt) throw new RunnerError("not_found", "Flow deleted.", { reason: "flow_deleted" });
        if (store.getSetting("agentPermission") !== "on") {
          throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
        }
        const before = new Set(store.listMessages(chat.id).map((message) => message.id));
        const clearedNotices: string[] = [];
        const outcome = store.transaction(() => {
          let values = raw.typedValues;
          if (!values) {
            const flow = store.getFlow(targetFlowId);
            const manifest = flow?.manifest as { inputs?: ParseInputDecl[] } | undefined;
            const inputs = manifest?.inputs ?? [];
            const given =
              action.action === "confirm_flow"
                ? questionGivenToStrings(inputs, question?.given)
                : action.action === "choose"
                  ? (raw.pendingValues ?? {})
                  : {};
            values = fillInputs(inputs, {
              given,
              remembered: store.listRemembered(targetFlowId),
              ctx: inputContext(question),
            }).values;
          }
          if (action.action === "confirm_flow") {
            confirmFlow({ flowId: targetFlowId, ...action.values });
            if (raw.then === "offer") {
              const flow = store.getFlow(targetFlowId);
              if (!flow) throw new RunnerError("not_found", "Flow not found.");
              const at = now().toISOString();
              store.putMessage({
                ...cardMsg,
                card: { ...raw, state: "answered", answer: { action: "confirm_flow", at } },
              });
              if (question?.proactive) clearedNotices.push(questionNoticeId(question.id));
              store.putMessage({
                id: newId("msg"),
                chatId: chat.id,
                seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
                at,
                role: "flowdriven",
                kind: "card",
                outside: false,
                language: chat.language,
                line: { key: "chat.confirmedRunNow" },
                card: runOfferCard({
                  flowId: targetFlowId,
                  name: raw.name ?? targetFlowId,
                  schedule: toFlowSummary(flow, store).schedule,
                }),
              });
              return undefined;
            }
          }
          const linkedQuestion =
            question ??
            (action.action === "run" && raw.questionId
              ? store.listQuestions().find((q) => q.id === raw.questionId)
              : undefined);
          const effectiveOutside = [
            ...new Set([...(raw.outsideInputs ?? []), ...(linkedQuestion?.outsideInputs ?? [])]),
          ];
          const startQuestionId = question?.id ?? (action.action === "run" ? raw.questionId : undefined);
          const startSource = action.action === "run" ? "chat" : (linkedQuestion?.source ?? "chat");
          const startOutcome = attemptStart(chat, targetFlowId, startSource, {
            ...linkedQuestion?.pendingStart.request,
            chatId: chat.id,
            messageId: cardMsg.id,
            ...(startQuestionId && !linkedQuestion?.pendingStart.request.chainId
              ? { questionId: startQuestionId }
              : {}),
            inputs: values,
            outsideInputs: effectiveOutside,
            agent: linkedQuestion?.pendingStart.agent
              ? { ...linkedQuestion.pendingStart.agent, choice: "chat" }
              : { agent: chat.agent, model: chat.model, choice: "chat" },
          });
          if (!startOutcome) return undefined;
          if (startOutcome.outcome === "started") {
            const at = now().toISOString();
            const card = {
              ...raw,
              state: "answered" as const,
              answer: { action: action.action, at },
              ...(action.action === "choose" ? { chosen: action.values.option } : {}),
            };
            store.putMessage({ ...cardMsg, card });
            if (question) {
              store.putQuestion({
                ...question,
                state: "answered",
                answeredAt: at,
                updatedAt: at,
                ...(startOutcome.outcome === "started" ? { runId: startOutcome.runId } : {}),
              });
              if (question.proactive) clearedNotices.push(questionNoticeId(question.id));
            } else if (linkedQuestion && !linkedQuestion.runId && startOutcome.outcome === "started") {
              store.putQuestion({
                ...linkedQuestion,
                state: "answered",
                answeredAt: at,
                runId: startOutcome.runId,
                updatedAt: at,
              });
              if (linkedQuestion.proactive) clearedNotices.push(questionNoticeId(linkedQuestion.id));
            }
          }
          postStart(chat, startOutcome, values, effectiveOutside);
          return startOutcome;
        });
        for (const noticeId of clearedNotices) clearNotice?.(noticeId);
        markChanged?.("chats");
        const updated = toMessageView(store.getMessage(cardMsg.id) ?? cardMsg);
        return {
          ...(updated.card ? { card: CardView.parse(updated.card) } : {}),
          posted: store
            .listMessages(chat.id)
            .filter((message) => !before.has(message.id))
            .map((message) => message.id),
          starts: outcome ? [outcome] : [],
        };
      }
      if (input.action === "submit_form" || input.action === "cancel_question") {
        const action = ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        const question = store
          .listQuestions()
          .find((q) => q.messageId === cardMsg.id && q.chatId === chat.id && q.state === "open");
        if (!question)
          throw new RunnerError("conflict", "Question already answered.", { reason: "question_answered" });
        if (action.action === "cancel_question" && cardMsg.card) {
          const at = now().toISOString();
          const chainId = question.pendingStart.request.chainId;
          if (typeof chainId === "string") {
            const posted = store.transaction(() => stopWaitingChains(chat.id, at, new Set([chainId])));
            if (posted.length) {
              if (question.proactive) clearNotice?.(questionNoticeId(question.id));
              markChanged?.("chats");
              return { card: CardView.parse(store.getMessage(cardMsg.id)?.card), posted };
            }
          }
          const id = newId("msg");
          const card = { ...cardMsg.card, state: "cancelled" as const };
          store.transaction(() => {
            store.putQuestion({ ...question, state: "cancelled", updatedAt: at });
            store.putMessage({ ...cardMsg, card });
            store.putMessage({
              id,
              chatId: chat.id,
              seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.questionCancelled" },
            });
          });
          if (question.proactive) clearNotice?.(questionNoticeId(question.id));
          markChanged?.("chats");
          return { card: CardView.parse(card), posted: [id] };
        }
        if (action.action === "submit_form") {
          const flow = store.getFlow(question.flowId);
          if (!flow) throw new RunnerError("not_found", "Flow not found.");
          const inputs = (flow.manifest as { inputs?: ParseInputDecl[] }).inputs ?? [];
          const shownIds = new Set(
            cardMsg.card && "fields" in cardMsg.card && Array.isArray(cardMsg.card.fields)
              ? (cardMsg.card.fields as { inputId?: unknown }[])
                  .map((field) => field.inputId)
                  .filter((id): id is string => typeof id === "string")
              : [],
          );
          const result = fillInputs(inputs, {
            given: {
              ...questionGivenToStrings(inputs, question.given),
              ...Object.fromEntries(
                (cardMsg.card && "fields" in cardMsg.card && Array.isArray(cardMsg.card.fields)
                  ? (cardMsg.card.fields as { inputId: string; value?: string }[])
                  : []
                ).map((field) => [field.inputId, field.value ?? ""]),
              ),
              ...action.values.fields,
            },
            remembered: store.listRemembered(flow.id),
            ctx: inputContext(question),
          });
          const problems = [
            ...result.invalid,
            ...result.dropped,
            ...result.missing.map((inputId) => ({ inputId, problem: "empty" as const })),
          ];
          const fields = inputs.flatMap((decl) => problems.filter((problem) => problem.inputId === decl.id));
          if (fields.length > 0) {
            return { card: CardView.parse(cardMsg.card), posted: [], fields };
          }
          const nextGiven: Record<string, TypedValue> = {};
          for (const decl of inputs) {
            if (decl.type === "secret_ref") continue;
            const value = result.values[decl.id];
            if (!value || value.type === "secret_ref") continue;
            if (Object.hasOwn(action.values.fields, decl.id) || Object.hasOwn(question.given, decl.id)) {
              nextGiven[decl.id] = value;
            }
          }
          const nextOutsideInputs = (question.outsideInputs ?? []).filter((id) => !shownIds.has(id));
          const { outsideInputs: _oldQOutside, ...questionBase } = question;
          const { outsideInputs: _oldReqOutside, ...reqBase } = question.pendingStart.request;
          const nextPendingStart = {
            ...question.pendingStart,
            request: {
              ...reqBase,
              ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
            },
          };
          const isMultiFlow =
            question.pendingStart.request.mode === "chain" ||
            question.pendingStart.request.mode === "together";
          if (isMultiFlow) {
            const before = new Set(store.listMessages(chat.id).map((message) => message.id));
            const at = now().toISOString();
            const clearedNotices: string[] = [];
            store.transaction(() => {
              if (cardMsg.card) {
                store.putMessage({
                  ...cardMsg,
                  card: {
                    ...cardMsg.card,
                    state: "replaced" as const,
                  },
                });
              }
              store.putQuestion({
                ...questionBase,
                given: nextGiven,
                ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
                missing: [],
                updatedAt: at,
                pendingStart: nextPendingStart,
              });
              const req = question.pendingStart.request as {
                mode: "chain" | "together";
                flows?: {
                  flowId: string;
                  values: Record<string, TypedValue | string>;
                  outsideInputs?: string[];
                }[];
                replacingCardId?: string;
              };
              const sameStartQuestions = store
                .listQuestions()
                .filter(
                  (q) => q.chatId === chat.id && q.pendingStart.startId === question.pendingStart.startId,
                );
              if (sameStartQuestions.every((q) => q.missing.length === 0)) {
                const flowEntries = planTargetsFromQuestions(req.flows, sameStartQuestions, question.flowId);
                const evaluated = evaluatePlanFlows(chat.id, cardMsg.id, false, flowEntries);
                if (
                  evaluated.length > 0 &&
                  evaluated.every((e) => e.result.missing.length === 0 && e.result.invalid.length === 0)
                ) {
                  for (const q of sameStartQuestions) {
                    store.putQuestion({ ...q, state: "answered", answeredAt: at, updatedAt: at });
                    if (q.proactive) clearedNotices.push(questionNoticeId(q.id));
                    const prior = store.getMessage(q.messageId);
                    if (prior?.card)
                      store.putMessage({ ...prior, card: { ...prior.card, state: "answered" } });
                  }
                  postPlanCard(
                    chat,
                    req.mode,
                    evaluated,
                    chat.language,
                    evaluated.some((entry) => entry.outsideInputs.length > 0),
                    req.replacingCardId,
                  );
                }
              }
            });
            for (const noticeId of clearedNotices) clearNotice?.(noticeId);
            markChanged?.("chats");
            const updated = toMessageView(store.getMessage(cardMsg.id) ?? cardMsg);
            return {
              card: CardView.parse(updated.card ?? cardMsg.card),
              posted: store
                .listMessages(chat.id)
                .filter((message) => !before.has(message.id))
                .map((message) => message.id),
            };
          }
          if (!isMultiFlow && startRequest) {
            if (store.getSetting("agentPermission") !== "on") {
              throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
            }
            const before = new Set(store.listMessages(chat.id).map((message) => message.id));
            const at = now().toISOString();
            const clearedNotices: string[] = [];
            const outcome = store.transaction(() => {
              store.putQuestion({
                ...questionBase,
                given: nextGiven,
                missing: [],
                updatedAt: at,
                ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
                pendingStart: nextPendingStart,
              });
              const startOutcome = attemptStart(chat, flow.id, answerSource(question), {
                ...question.pendingStart.request,
                chatId: chat.id,
                messageId: cardMsg.id,
                questionId: question.id,
                inputs: result.values,
                listedInputs: [...shownIds],
                outsideInputs: nextOutsideInputs,
                agent: { agent: chat.agent, model: chat.model, choice: "chat" },
              });
              if (!startOutcome) return undefined;
              if (startOutcome.outcome === "started" && cardMsg.card) {
                const nextCard = {
                  ...cardMsg.card,
                  state: "answered" as const,
                  answer: { action: "submit_form" as const, at },
                };
                store.putMessage({ ...cardMsg, card: nextCard });
                if (startOutcome.outcome === "started") {
                  store.putQuestion({
                    ...questionBase,
                    given: nextGiven,
                    ...(nextOutsideInputs.length ? { outsideInputs: nextOutsideInputs } : {}),
                    missing: [],
                    state: "answered",
                    answeredAt: at,
                    updatedAt: at,
                    runId: startOutcome.runId,
                    pendingStart: nextPendingStart,
                  });
                  if (question.proactive) clearedNotices.push(questionNoticeId(question.id));
                }
              }
              postStart(chat, startOutcome, result.values, nextOutsideInputs, chat.language);
              return startOutcome;
            });
            for (const noticeId of clearedNotices) clearNotice?.(noticeId);
            markChanged?.("chats");
            const updated = toMessageView(store.getMessage(cardMsg.id) ?? cardMsg);
            return {
              card: CardView.parse(updated.card ?? cardMsg.card),
              posted: store
                .listMessages(chat.id)
                .filter((message) => !before.has(message.id))
                .map((message) => message.id),
              starts: outcome ? [outcome] : [],
            };
          }
          return { card: CardView.parse(cardMsg.card), posted: [] };
        }
      }
      if (input.action === "not_now" && cardMsg.card) {
        ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        const at = now().toISOString();
        const card = { ...cardMsg.card, state: "answered" as const, answer: { action: "not_now", at } };
        store.putMessage({ ...cardMsg, card });
        markChanged?.("chats");
        const {
          typedValues: _typedValues,
          outsideInputs: _outsideInputs,
          questionId: _questionId,
          ...view
        } = card as typeof card & { typedValues?: unknown; outsideInputs?: unknown; questionId?: unknown };
        return { card: CardView.parse(view), posted: [] };
      }
      if (input.action === "use_last_answers") {
        ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        const question = store
          .listQuestions()
          .find((q) => q.messageId === cardMsg.id && q.chatId === chat.id && q.state === "open");
        if (!question)
          throw new RunnerError("conflict", "Question already answered.", { reason: "question_answered" });
        const flow = store.getFlow(question.flowId);
        if (!flow) throw new RunnerError("not_found", "Flow not found.");
        const manifest = flow.manifest as { inputs?: ParseInputDecl[] };
        if (!canUseLast(manifest.inputs ?? [], store.listRemembered(flow.id)))
          throw new RunnerError("invalid_input", "Last answers are unavailable.", {
            reason: "unknown_action",
          });
        const isMultiFlow =
          question.pendingStart.request.mode === "chain" || question.pendingStart.request.mode === "together";
        if (!isMultiFlow && store.getSetting("agentPermission") !== "on") {
          const remembered = store.listRemembered(flow.id);
          const preview = fillInputs(manifest.inputs ?? [], {
            given: questionGivenToStrings(manifest.inputs ?? [], question.given),
            remembered,
            last: remembered,
            ctx: inputContext(question),
          });
          if (!preview.missing.length && !preview.invalid.length && !question.outsideInputs?.length) {
            throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
          }
        }
        const before = new Set(store.listMessages(chat.id).map((message) => message.id));
        const starts: ReturnType<NonNullable<TurnStartRequest>>[] = [];
        const clearedNotices: string[] = [];
        store.transaction(() => {
          const posts = inputTurn(
            chat.id,
            cardMsg.id,
            { intent: "fill_inputs", values: {}, useLast: true, reply: "", language: chat.language },
            chat.language,
            false,
            false,
            starts,
            question.id,
            clearedNotices,
          );
          if (posts.length > 0) {
            const at = now().toISOString();
            let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
            for (const post of posts) {
              seq += 1;
              store.putMessage({
                id: newId("msg"),
                chatId: chat.id,
                seq,
                at,
                ...post,
              });
            }
          }
        });
        for (const noticeId of clearedNotices) clearNotice?.(noticeId);
        markChanged?.("chats");
        return {
          card: CardView.parse(store.getMessage(cardMsg.id)?.card),
          posted: store
            .listMessages(chat.id)
            .filter((message) => !before.has(message.id))
            .map((message) => message.id),
          ...(starts.length ? { starts } : {}),
        };
      }
      if (input.action === "use_form") {
        ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        const question = store
          .listQuestions()
          .find((q) => q.messageId === cardMsg.id && q.chatId === chat.id && q.state === "open");
        if (!question)
          throw new RunnerError("conflict", "Question already answered.", { reason: "question_answered" });
        const flow = store.getFlow(question.flowId);
        if (!flow) throw new RunnerError("not_found", "Flow not found.");
        const manifest = flow.manifest as { name: string; inputs?: ParseInputDecl[] };
        const inputs = manifest.inputs ?? [];
        const filled = fillInputs(inputs, {
          given: questionGivenToStrings(inputs, question.given),
          remembered: store.listRemembered(flow.id),
          ctx: inputContext(question),
        });
        const form = buildForm(
          { id: flow.id, name: manifest.name, inputs },
          filled,
          question.id,
          question.outsideInputs,
        );
        const at = now().toISOString();
        const id = newId("msg");
        store.transaction(() => {
          if (cardMsg.card)
            store.putMessage({
              ...cardMsg,
              card: { ...cardMsg.card, state: "answered", answer: { action: "use_form", at } },
            });
          store.putMessage({
            id,
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at,
            role: "flowdriven",
            kind: "card",
            outside: (question.outsideInputs?.length ?? 0) > 0,
            language: chat.language,
            card: form,
          });
          store.putQuestion({ ...question, messageId: id, updatedAt: at });
        });
        markChanged?.("chats");
        return {
          card: CardView.parse({ ...cardMsg.card, state: "answered", answer: { action: "use_form", at } }),
          posted: [id],
        };
      }
      if (input.action === "change_draft" && cardMsg.card?.type === "draft") {
        const changeDraftId =
          "draftId" in cardMsg.card && typeof cardMsg.card.draftId === "string" ? cardMsg.card.draftId : "";
        const action = ChatAct.parse({
          action: input.action,
          ...(input.values === undefined ? {} : { values: input.values }),
        });
        if (action.action !== "change_draft") throw new RunnerError("invalid_input", "Unknown action.");
        if (!action.values?.text) {
          const id = newId("msg");
          store.putMessage({
            id,
            chatId: chat.id,
            seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
            at: now().toISOString(),
            ...tellMeWhatToChangeMessage(chat.language),
          });
          return { card: CardView.parse(toMessageView(cardMsg).card), posted: [id] };
        }
        if (store.getSetting("agentPermission") !== "on")
          throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
        if (turns.state(chat.id).queued >= 20) throw new RunnerError("unavailable", "Chat is busy.");
        const current = reconcileModel(chat);
        const agent = store.getHarnessState(current.agent);
        const need = agentNeedForState(agent?.state, agent?.problem?.code);
        const at = now().toISOString();
        const id = newId("msg");
        store.transaction(() => {
          let seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
          store.putMessage({
            id,
            chatId: chat.id,
            seq,
            at,
            role: "person",
            kind: "text",
            outside: false,
            text: action.values?.text,
            ...(need
              ? {}
              : {
                  turn: {
                    ...resetTurnForRetry(undefined, {
                      agent: current.agent,
                      model: current.model,
                      queuedAt: at,
                    }),
                    changeDraftId,
                  },
                }),
          });
          if (need)
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: ++seq,
              at,
              ...agentNeededCardMessage({
                need,
                agentId: current.agent,
                agentName: agentDisplayName(current.agent),
                language: current.language,
              }),
            });
          store.putChat({ ...current, updatedAt: at, composerText: "" });
        });
        if (!need) enqueueMessageTurn(chat.id, id);
        markChanged?.("chats");
        return { card: CardView.parse(toMessageView(cardMsg).card), posted: [id] };
      }
      if (input.action === "suggestion") {
        const act = ChatAct.parse({ action: input.action, values: input.values });
        if (act.action !== "suggestion")
          throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
        const chip = cardMsg.chips
          ?.map((item) => ChipView.safeParse(item))
          .flatMap((item) => (item.success ? [item.data] : []))
          .find((item) => item.kind === "suggestion" && item.index === act.values.chip);
        if (!chip || chip.kind !== "suggestion")
          throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
        const clicked = codexOffer(chip);
        if (clicked) {
          const draftId = cardMsg.card && "draftId" in cardMsg.card ? cardMsg.card.draftId : undefined;
          const draft = typeof draftId === "string" ? store.getDraft(draftId) : undefined;
          const isDraft = cardMsg.card?.type === "draft" || cardMsg.card?.type === "change";
          const start = isDraft
            ? undefined
            : store
                .listStarts()
                .find(
                  (row) =>
                    row.id === cardMsg.line?.params?.start &&
                    row.request.chatId === chat.id &&
                    row.reason === "agent_cannot_be_limited" &&
                    row.agent?.agent === "codex",
                );
          const flow = start && store.getFlow(start.flowId);
          const confirmation = draft?.flowId
            ? store.getConfirmation(draft.flowId)
            : start && store.getConfirmation(start.flowId);
          if (isDraft) {
            if (
              cardMsg.card?.state !== "open" ||
              draft?.state !== "drafted" ||
              draft.chatId !== chat.id ||
              draft.messageId !== cardMsg.id ||
              (draft.kind === "change" &&
                (!draft.flowId ||
                  store.getFlowHead(draft.flowId)?.deletedAt ||
                  confirmation?.hash !== draft.baseHash ||
                  store.getFlowHead(draft.flowId)?.headHash !== draft.baseHash))
            )
              throw new RunnerError("conflict", "Draft changed.", { reason: "card_stale" });
          } else if (
            !start ||
            !flow ||
            !confirmation ||
            flow.hash !== start.flowHash ||
            store.getFlowHead(start.flowId)?.deletedAt ||
            flowState(store, start.flowId, skillHash) !== "confirmed"
          ) {
            throw new RunnerError("conflict", "Flow changed.", { reason: "card_stale" });
          }
          if (resolveRunAgent(store, "chat", { chatId: chat.id }).agent !== "codex")
            throw new RunnerError("conflict", "Run agent changed.", { reason: "card_stale" });
          const parsed = parseManifest(
            draft ? parseFlowYaml(draft.files["flow.yaml"] ?? "") : flow?.manifest,
          );
          if (!parsed.ok)
            throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
          const { manifest } = parsed;
          const onItsOwn = draft?.lists.onItsOwn ?? activeTouches(store.listRules(), manifest.id);
          // The screen shows one button for these actions, so one click answers for all of them.
          const same = (cardMsg.chips ?? []).flatMap((item) => {
            const offer = codexOffer(item);
            return offer?.words === clicked.words ? [offer] : [];
          });
          const alreadyAllowed = new Set(draft ? onItsOwn : activeTouches(store.listRules(), manifest.id));
          const allowed = same
            .map(({ index, key, place }) => {
              const touch = "touches" in manifest ? manifest.touches?.[index] : undefined;
              if (!touch?.place)
                throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
              const offeredFolder = cardMsg.codexOfferedFolders?.[index];
              const offer = codexPermissionOffer(manifest, [touch.id], confirmation?.pins.folders);
              const current = offer.chips[0];
              const folder = offer.codexOfferedFolders[index];
              const draftFolderMatches =
                !draft || key !== "chat.codexAllowWrite" || draft.lists.asksFirst.includes(touch.id)
                  ? true
                  : draft.codexAcceptedFolders?.[touch.id] === folder;
              if (alreadyAllowed.has(touch.id) && draftFolderMatches) return undefined;
              if (
                !codexPermissionTouches(manifest, onItsOwn).some((item) => item.id === touch.id) ||
                current?.label.key !== key ||
                current.label.params.place !== place ||
                (key === "chat.codexAllowWrite" && folder !== offeredFolder) ||
                (draft && !draft.lists.asksFirst.includes(touch.id))
              )
                throw new RunnerError("conflict", "Permission offer changed.", { reason: "card_stale" });
              return { touchId: touch.id, folder, offeredFolder };
            })
            .filter((item): item is NonNullable<typeof item> => item !== undefined);
          if (!allowed.length)
            throw new RunnerError("conflict", "Permission offer changed.", { reason: "card_stale" });
          const allowedIds = allowed.map(({ touchId }) => touchId);
          const at = now().toISOString();
          const posted: string[] = [];
          store.transaction(() => {
            if (draft) {
              checkConfirmable(manifest, allowedIds, [
                ...(draft.fixedTouchIds ?? []),
                ...(draft.codexFileParentOfferTouchIds ?? []),
              ]);
              store.putDraft({
                ...draft,
                updatedAt: at,
                codexOfferTouchIds: [...(draft.codexOfferTouchIds ?? []), ...allowedIds],
                codexAcceptedFolders: allowed.reduce(
                  (folders, { touchId, folder }) => (folder ? { ...folders, [touchId]: folder } : folders),
                  draft.codexAcceptedFolders,
                ),
                lists: {
                  ...draft.lists,
                  onItsOwn: [...onItsOwn, ...allowedIds],
                  asksFirst: draft.lists.asksFirst.filter((id) => !allowedIds.includes(id)),
                },
              });
            } else if (start && flow && confirmation) {
              for (const { touchId, offeredFolder } of allowed)
                createRuleFromCodexOffer(store, flow, manifest, touchId, confirmation, at, {
                  start,
                  chatId: chat.id,
                  offeredFolder,
                });
            }
            const remainingChips =
              cardMsg.chips?.filter((item) => codexOffer(item)?.words !== clicked.words) ?? [];
            store.putMessage({
              ...cardMsg,
              chips: remainingChips,
            });
            if (!draft && start && flow && confirmation && !remainingChips.some((item) => codexOffer(item))) {
              const id = newId("msg");
              const currentFlow = store.getFlow(start.flowId, start.flowHash);
              if (!currentFlow) throw new RunnerError("not_found", "Flow not found.");
              store.putMessage({
                id,
                chatId: chat.id,
                seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
                at,
                role: "flowdriven",
                kind: "card",
                outside: Boolean(cardMsg.outsideInputs?.length),
                language: chat.language,
                line: { key: "chat.flowReady", params: { flow: manifest.name } },
                ...(cardMsg.values?.length ? { values: cardMsg.values } : {}),
                card: runOfferCard({
                  flowId: start.flowId,
                  name: manifest.name,
                  schedule: toFlowSummary(currentFlow, store, now(), zone?.(), skillHash).schedule,
                  ...(cardMsg.typedValues ? { typedValues: cardMsg.typedValues } : {}),
                  ...(cardMsg.outsideInputs ? { outsideInputs: cardMsg.outsideInputs } : {}),
                }),
              });
              posted.push(id);
            }
          });
          markChanged?.("chats");
          if (!draft) {
            markChanged?.("rules");
            markChanged?.("flows");
          }
          return { posted };
        }
        const chipText = "text" in chip.label ? chip.label.text : undefined;
        const selectedFlow =
          cardMsg.line?.key === "chat.whichFlow" && chipText !== undefined
            ? store.listFlowHeads().find((head) => !head.deletedAt && head.name === chipText)
            : undefined;
        if (cardMsg.line?.key === "chat.whichFlow" && "text" in chip.label && !selectedFlow)
          throw new RunnerError("not_found", "Flow not found.");
        const pendingTurn = cardMsg.turn as PendingImproveTurn | undefined;
        const pendingImproveChange = pendingTurn?.pendingImproveChange;
        if (selectedFlow && !pendingImproveChange) {
          const selected = selectedFlow;
          const at = now().toISOString();
          const personId = newId("msg");
          const replyId = newId("msg");
          store.transaction(() => {
            const seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
            store.putMessage({
              id: personId,
              chatId: chat.id,
              seq,
              at,
              role: "person",
              kind: "text",
              text: selected.name,
              outside: false,
              fromChip: true,
            });
            store.putMessage({
              id: replyId,
              chatId: chat.id,
              seq: seq + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.whatToChange", params: { flow: selected.name } },
              chips: [
                { kind: "suggestion", index: 0, label: { key: "chat.improveSummary" } },
                ...(store.getSchedule(selected.id)?.type === "weekdays" &&
                store.getSchedule(selected.id)?.time === "17:00"
                  ? []
                  : [{ kind: "suggestion" as const, index: 1, label: { key: "chat.improveWeekday" } }]),
              ],
            });
            store.putChat({ ...chat, updatedAt: at, subject: { kind: "improve", flowId: selected.id } });
          });
          markChanged?.("chats");
          return { posted: [personId, replyId] };
        }
        if (store.getSetting("agentPermission") !== "on")
          throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
        if (turns.state(chat.id).queued >= 20) throw new RunnerError("unavailable", "Chat is busy.");
        const current = reconcileModel(chat);
        const row = store.getHarnessState(current.agent);
        const need = agentNeedForState(row?.state, row?.problem?.code);
        const selectedSkill =
          (cardMsg.line?.key === "chat.whichSkill" || cardMsg.line?.key === "chat.unknownSkill") &&
          "text" in chip.label
            ? skillLibrary.resolveSkill(chip.label.text)
            : undefined;
        const at = now().toISOString();
        const id = newId("msg");
        store.transaction(() => {
          let seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
          store.putMessage({
            id,
            chatId: chat.id,
            seq,
            at,
            role: "person",
            outside: false,
            fromChip: true,
            ...("text" in chip.label ? { chipFrom: "agent" as const } : {}),
            ...("text" in chip.label
              ? { kind: "text" as const, text: chip.label.text }
              : { kind: "line" as const, line: chip.label, language: appLanguage(store, languages) }),
            ...(need
              ? {}
              : {
                  turn: {
                    ...resetTurnForRetry(undefined, {
                      agent: current.agent,
                      model: current.model,
                      queuedAt: at,
                    }),
                    ...(selectedSkill ? { skillId: selectedSkill.id, skillDraft: true } : {}),
                    ...(selectedFlow && pendingImproveChange
                      ? {
                          pendingImproveChange: true,
                          pendingFlowId: selectedFlow.id,
                          ...(pendingTurn?.pendingOutside ? { pendingOutside: true } : {}),
                          ...(pendingTurn?.pendingChange ? { pendingChange: pendingTurn.pendingChange } : {}),
                        }
                      : {}),
                  },
                }),
          });
          if (need)
            store.putMessage({
              id: newId("msg"),
              chatId: chat.id,
              seq: ++seq,
              at,
              ...agentNeededCardMessage({
                need,
                agentId: current.agent,
                agentName: agentDisplayName(current.agent),
                language: current.language,
              }),
            });
          store.putChat({
            ...current,
            updatedAt: at,
            composerText: "",
            ...(selectedFlow && pendingImproveChange
              ? { subject: { kind: "improve", flowId: selectedFlow.id } }
              : {}),
          });
        });
        if (!need) enqueueMessageTurn(chat.id, id);
        markChanged?.("chats");
        return { ...(cardMsg.card ? { card: CardView.parse(cardMsg.card) } : {}), posted: [id] };
      }
      if (!cardMsg.card) throw new RunnerError("not_found", "Card not found.");
      if (input.action !== "retry_turn" || cardMsg.card.type !== "turn_failed") {
        throw new RunnerError("invalid_input", "Unknown action.", { reason: "unknown_action" });
      }
      if (cardMsg.card.state !== "open") {
        const reason = cardMsg.card.state === "replaced" ? "card_replaced" : "card_answered";
        throw new RunnerError("conflict", "Card already answered.", { reason });
      }
      if (store.getSetting("agentPermission") !== "on") {
        throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
      }
      const forMessageId =
        "forMessageId" in cardMsg.card && typeof cardMsg.card.forMessageId === "string"
          ? cardMsg.card.forMessageId
          : undefined;
      if (!forMessageId) throw new RunnerError("not_found", "Message not found.");
      const targetMsg = store.listMessages(chat.id).find((item) => item.id === forMessageId);
      if (!targetMsg) throw new RunnerError("not_found", "Message not found.");

      if (turns.state(chat.id).queued >= 20) throw new RunnerError("unavailable", "Chat is busy.");
      const currentChat = reconcileModel(chat);
      const at = now().toISOString();
      const agentRow = store.getHarnessState(currentChat.agent);
      const need = agentNeedForState(agentRow?.state, agentRow?.problem?.code);
      if (need) {
        const id = newId("msg");
        store.putMessage({
          id,
          chatId: chat.id,
          seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
          at,
          ...agentNeededCardMessage({
            need,
            agentId: currentChat.agent,
            agentName: agentDisplayName(currentChat.agent),
            language: currentChat.language,
          }),
        });
        markChanged?.("chats");
        return { card: CardView.parse(cardMsg.card), posted: [id] };
      }
      const answeredCard = store.transaction(() => {
        const freshCardMsg = store.getMessage(cardMsg.id);
        const freshTarget = store.getMessage(forMessageId);
        if (
          !freshCardMsg?.card ||
          freshCardMsg.chatId !== chat.id ||
          !freshTarget ||
          freshTarget.chatId !== chat.id
        ) {
          throw new RunnerError("not_found", "Card not found.");
        }
        if (freshCardMsg.card.state !== "open") {
          const reason = freshCardMsg.card.state === "replaced" ? "card_replaced" : "card_answered";
          throw new RunnerError("conflict", "Card already answered.", { reason });
        }
        const updatedCard = {
          ...freshCardMsg.card,
          state: "answered" as const,
          answer: { action: "retry_turn" as const, at },
        };
        store.putMessage({ ...freshCardMsg, card: updatedCard });
        store.putMessage({
          ...freshTarget,
          turn: resetTurnForRetry(freshTarget.turn, {
            agent: currentChat.agent,
            model: currentChat.model,
            queuedAt: at,
          }),
        });
        return updatedCard;
      });
      enqueueMessageTurn(chat.id, forMessageId);
      markChanged?.("chats");
      return { card: CardView.parse(answeredCard), posted: [] };
    },
    get(input: OperationInput<"chats.get">) {
      const existing = store.getChat(input.chatId);
      if (!existing) throw new RunnerError("not_found", "Chat not found.");
      const chat = reconcileModel(existing);
      const all = store.listMessages(chat.id);
      const before = input.before;
      const filtered = before === undefined ? all : all.filter((m) => m.seq < before);
      const limit = input.limit ?? 200;
      const more = filtered.length > limit;
      const messages = filtered.slice(-limit).flatMap((row) => {
        let mapped: ReturnType<typeof toMessageView>;
        try {
          mapped = toMessageView(row);
        } catch {
          store.appendAudit({
            at: now().toISOString(),
            kind: "invalid_chat_message",
            detail: { chatId: chat.id, messageId: row.id },
          });
          return [];
        }
        const view = MessageView.safeParse(mapped);
        if (view.success && (!row.card || mapped.card)) return [view.data];
        store.appendAudit({
          at: now().toISOString(),
          kind: "invalid_chat_message",
          detail: { chatId: chat.id, messageId: row.id },
        });
        return [];
      });
      return ChatView.parse({
        chat: {
          ...toChatSummary(chat),
          ...(chat.subject
            ? {
                subject:
                  (chat.subject as { kind?: string }).kind === "skill" ? { kind: "skill" } : chat.subject,
              }
            : {}),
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
      if (catalog.find((entry) => entry.id === input.agent)?.toolFreeChat === false)
        throw new RunnerError("not_allowed", "Agent is not ready.", { reason: "agent_not_ready" });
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
      turns.cancel(input.chatId);
      store.deleteChat(input.chatId, now().toISOString());
      return { deleted: true as const };
    },
  };
}
