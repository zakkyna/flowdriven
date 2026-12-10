import { runsCardMessage, startingLineMessage } from "../assistant/cards.ts";
import type { RunView } from "../engine.ts";
import type { TypedValue } from "../inputs/types.ts";
import { reportLines } from "../report.ts";
import { toFlowSummary } from "../service/map-flow.ts";
import { runLinkage, toRunSummary } from "../service/map-run.ts";
import type { RunState } from "../states.ts";
import type { ChatRow, MessageRow, RunRow, Store, WaitingQuestion } from "../storage.ts";
import { CATCH_UP_GRACE_MS } from "../triggers/constants.ts";
import type { StartAgent, StartContext, StartOutcome, StartSource } from "./start-rule.ts";

export type StoredPlanItem = {
  flowId: string;
  name: string;
  flowState: "new" | "confirmed" | "changed";
  values: { label: string; text: string }[];
  typedValues?: Record<string, TypedValue>;
  outsideInputs?: string[];
};

export type StoredPlanCard = NonNullable<MessageRow["card"]> & {
  type: "plan";
  mode: "chain" | "together";
  items: StoredPlanItem[];
  agent: string;
  model: string;
  startedAgent?: StartAgent;
  changing?: boolean;
  stoppedRunId?: string;
  finished?: boolean;
};

export type ChainDriverDeps = {
  store: Store;
  starts: { request: (flowId: string, source: StartSource, context: StartContext) => StartOutcome };
  now: () => Date;
  newId: (prefix: string) => string;
  waitingOf?: (runId: string) => { run?: import("../keeper/types.ts").Waiting };
  getRunView?: (runId: string) => RunView;
  markChanged?: (topic: "chats") => void;
};

const CHAIN_END_STATES = new Set<RunState>([
  "done",
  "failed",
  "blocked",
  "needs_login",
  "interrupted",
  "stopped",
]);

function isStoredPlanCard(card: MessageRow["card"] | undefined): card is StoredPlanCard {
  return (
    card !== undefined &&
    card.type === "plan" &&
    "items" in card &&
    Array.isArray((card as { items?: unknown }).items)
  );
}

export function createChainDriver(deps: ChainDriverDeps) {
  const { store, starts, now, newId, waitingOf, markChanged, getRunView } = deps;

  function postChainNext(
    chat: ChatRow,
    planCard: StoredPlanCard,
    chainId: string,
    nextIndex: number,
    nextRun: RunRow,
    firstName: string,
    at: string,
  ): void {
    const nextItem = planCard.items[nextIndex];
    const nextName = nextRun.flowName ?? nextItem?.name ?? nextRun.flowId;
    const waiting = waitingOf?.(nextRun.id).run;
    const head = store.getFlowHead(nextRun.flowId);
    const summary = toRunSummary(
      nextRun,
      nextName,
      undefined,
      waiting,
      undefined,
      head?.headHash,
      undefined,
      runLinkage(nextRun, store, waiting),
    );
    store.transaction(() => {
      let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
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
        line: { key: "chat.afterNext", params: { first: firstName, flow: nextName } },
      });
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
          chainId,
          runs: [summary],
          notStarted: planCard.items.slice(nextIndex + 1).map((item) => item.name),
        } as unknown as NonNullable<MessageRow["card"]>,
      });
      store.putChat({ ...chat, updatedAt: at });
    });
    markChanged?.("chats");
  }

  function handleEndState(runId: string, state: RunState, startup = false): void {
    if (!CHAIN_END_STATES.has(state)) return;
    const run = store.getRun(runId);
    if (!run || run.state !== state) return;
    const chainId = run.start?.chainId;
    const chainIndex = run.start?.chainIndex;
    const chatId = run.start?.chatId;
    if (typeof chainId !== "string" || typeof chainIndex !== "number" || typeof chatId !== "string") return;

    const chat = store.getChat(chatId);
    const planMsg = store.getMessage(chainId);
    if (!chat || !planMsg || planMsg.chatId !== chatId || !isStoredPlanCard(planMsg.card)) return;
    if (planMsg.card.stoppedRunId) return;

    const items = planMsg.card.items;
    const remaining = items.slice(chainIndex + 1);
    if (remaining.length === 0) {
      if (state !== "done" || items.length !== 2 || planMsg.card.finished) return;
      const first = items[0];
      const second = items[1];
      if (!first || !second) return;
      const runs = store.listRuns().filter((r) => r.start?.chainId === chainId);
      if (
        runs.length !== 2 ||
        runs.some(
          (r) =>
            r.state !== "done" || store.listApprovals({ runId: r.id }).some((a) => a.state === "rejected"),
        )
      )
        return;
      const schedule = store.getSchedule(second.flowId);
      if (schedule?.type === "after" && schedule.afterFlowId === first.flowId) return;
      const flow = store.getFlow(second.flowId);
      const hash = store.getConfirmation(second.flowId)?.hash;
      if (!flow || !hash) return;
      const at = now().toISOString();
      store.transaction(() => {
        const plan = store.getMessage(chainId);
        if (!plan || !isStoredPlanCard(plan.card) || plan.card.finished) return;
        store.putMessage({ ...plan, card: { ...plan.card, finished: true } as StoredPlanCard });
        let seq = store.listMessages(chatId).at(-1)?.seq ?? 0;
        const post = (message: Omit<MessageRow, "id" | "chatId" | "seq" | "at" | "language">) =>
          store.putMessage({ id: newId("msg"), chatId, seq: ++seq, at, language: chat.language, ...message });
        post({ role: "flowdriven", kind: "line", outside: false, line: { key: "chat.chainFinished" } });
        for (const item of items) {
          const finished = runs.find((r) => r.start?.chainIndex === items.indexOf(item));
          if (finished && getRunView) {
            const view = getRunView(finished.id);
            if (!("result" in view.manifest) || view.manifest.result?.kind !== "chat") {
              const text = reportLines(view)[0];
              post({ role: "flowdriven", kind: "result", outside: false, text });
            }
          }
        }
        const replaces = toFlowSummary(flow, store, now()).schedule;
        post({
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "repeat_offer",
            state: "open",
            flowId: second.flowId,
            name: second.name,
            afterFlowId: first.flowId,
            afterName: first.name,
            confirmedHash: hash,
            ...(replaces.type === "manual" ? {} : { replaces }),
          } as MessageRow["card"],
        });
        store.putChat({ ...chat, updatedAt: at });
      });
      markChanged?.("chats");
      return;
    }

    const at = now().toISOString();
    const postStopped = () => {
      store.transaction(() => {
        const plan = store.getMessage(chainId);
        if (!plan || !isStoredPlanCard(plan.card) || plan.card.stoppedRunId) return;
        store.putMessage({ ...plan, card: { ...plan.card, stoppedRunId: runId } as StoredPlanCard });
        store.putMessage({
          id: newId("msg"),
          chatId,
          seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
          at,
          role: "flowdriven",
          kind: "line",
          outside: false,
          language: chat.language,
          line: {
            key: "chat.chainStopped",
            params: { names: remaining.map((item) => item.name).join(", ") },
          },
        });
        store.putChat({ ...chat, updatedAt: at });
      });
      markChanged?.("chats");
    };
    if (state === "done") {
      const nextIndex = chainIndex + 1;
      const nextItem = items[nextIndex];
      if (!nextItem) return;
      const key = `chain:${chainId}:${nextIndex}`;
      if (store.listStarts().some((row) => row.flowId === nextItem.flowId && row.key === key)) return;
      const endedAt = run.endedAt ? Date.parse(run.endedAt) : Number.NaN;
      if (startup && (!Number.isFinite(endedAt) || now().getTime() - endedAt > CATCH_UP_GRACE_MS)) {
        postStopped();
        return;
      }

      const startedAgent: StartAgent = planMsg.card.startedAgent ?? {
        agent: planMsg.card.agent,
        model: planMsg.card.model,
        choice: "chat",
      };
      let outcome: StartOutcome;
      try {
        outcome = store.transaction(() => {
          const result = starts.request(nextItem.flowId, "after", {
            chatId,
            chainId,
            chainIndex: nextIndex,
            afterRunId: run.id,
            ...(nextItem.typedValues !== undefined ? { inputs: nextItem.typedValues } : {}),
            ...(nextItem.outsideInputs !== undefined ? { outsideInputs: nextItem.outsideInputs } : {}),
            agent: startedAgent,
          });
          if ((result.outcome === "asked" || result.outcome === "needs_confirmation") && result.reused) {
            const question = store
              .listQuestions()
              .find((item) => item.id === result.questionId && item.state === "open");
            if (question && question.pendingStart.request.chainId === undefined) {
              store.putQuestion({
                ...question,
                pendingStart: {
                  ...question.pendingStart,
                  request: {
                    ...question.pendingStart.request,
                    chatId,
                    chainId,
                    chainIndex: nextIndex,
                    afterRunId: run.id,
                  },
                },
              });
            }
          }
          if (result.outcome === "refused") postStopped();
          if (
            (result.outcome === "asked" && !result.reused) ||
            ((result.outcome === "asked" || result.outcome === "needs_confirmation") &&
              result.reused &&
              result.chatId !== chatId)
          ) {
            store.putMessage({
              id: newId("msg"),
              chatId,
              seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.needsDetails", params: { flow: nextItem.name } },
            });
            store.putChat({ ...chat, updatedAt: at });
            markChanged?.("chats");
          }
          return result;
        });
      } catch {
        postStopped();
        return;
      }
      if (outcome.outcome !== "started") return;

      const nextRun = store.getRun(outcome.runId);
      if (!nextRun) return;
      if (!nextRun.start?.chainId && nextRun.start) {
        store.updateRun(nextRun.id, {
          start: { ...nextRun.start, chatId, chainId, chainIndex: nextIndex },
        });
      }
      const firstName = run.flowName ?? items[chainIndex]?.name ?? run.flowId;
      postChainNext(chat, planMsg.card, chainId, nextIndex, nextRun, firstName, at);
      if (CHAIN_END_STATES.has(nextRun.state)) handleEndState(nextRun.id, nextRun.state);
      return;
    }

    const flowName = run.flowName ?? items[chainIndex]?.name ?? run.flowId;
    const names = remaining.map((item) => item.name).join(", ");
    const line: { key: string; params: Record<string, string> } =
      state === "stopped"
        ? { key: "chat.chainStopped", params: { names } }
        : {
            key:
              state === "failed"
                ? "chat.chainFailed"
                : state === "blocked"
                  ? "chat.chainStuck"
                  : state === "needs_login"
                    ? "chat.chainNeedsLogin"
                    : "chat.chainInterrupted",
            params: { flow: flowName, names },
          };

    let posted = false;
    store.transaction(() => {
      const freshPlan = store.getMessage(chainId);
      if (!freshPlan || !isStoredPlanCard(freshPlan.card) || freshPlan.card.stoppedRunId) return;
      store.putMessage({
        ...freshPlan,
        card: { ...freshPlan.card, stoppedRunId: runId } as StoredPlanCard,
      });
      const seq = (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1;
      store.putMessage({
        id: newId("msg"),
        chatId,
        seq,
        at,
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: chat.language,
        line,
      });
      store.putChat({ ...chat, updatedAt: at });
      posted = true;
    });
    if (posted) markChanged?.("chats");
  }

  function continueConfirmed(
    flowId: string,
    pending: WaitingQuestion["pendingStart"],
    given?: WaitingQuestion["given"],
  ): void {
    if (pending.request.chainId === undefined || pending.request.chainIndex === undefined) return;
    const chainId = String(pending.request.chainId);
    const chainIndex = Number(pending.request.chainIndex);
    if (!Number.isFinite(chainIndex)) return;
    const key = `chain:${chainId}:${chainIndex}`;
    if (store.listStarts().some((row) => row.flowId === flowId && row.key === key)) return;
    const planMsg = store.getMessage(chainId);
    const planCard = planMsg && isStoredPlanCard(planMsg.card) ? planMsg.card : undefined;
    if (planCard?.stoppedRunId) return;
    if (chainIndex > 0) {
      const upstream =
        typeof pending.request.afterRunId === "string" ? store.getRun(pending.request.afterRunId) : undefined;
      const endedAt = upstream?.endedAt ? Date.parse(upstream.endedAt) : Number.NaN;
      if (!Number.isFinite(endedAt) || now().getTime() - endedAt > CATCH_UP_GRACE_MS) return;
    }
    const planItem = planCard?.items[chainIndex];
    const mergedInputs = { ...(planItem?.typedValues ?? {}), ...(given ?? {}) };
    const outsideInputs = Array.isArray(pending.request.outsideInputs)
      ? pending.request.outsideInputs.filter((id): id is string => typeof id === "string")
      : planItem?.outsideInputs;
    const agent: StartAgent | undefined = planCard?.startedAgent
      ? planCard.startedAgent
      : pending.agent
        ? { ...pending.agent, choice: "chat" }
        : undefined;
    const source: StartSource = pending.source === "chat" ? "chat" : "after";
    const outcome = starts.request(flowId, source, {
      ...pending.request,
      ...(Object.keys(mergedInputs).length > 0 ? { inputs: mergedInputs } : {}),
      ...(outsideInputs && outsideInputs.length > 0 ? { outsideInputs } : {}),
      ...(agent ? { agent } : {}),
    });
    const at = now().toISOString();
    if (!planMsg || !planCard) return;
    const chatId = typeof pending.request.chatId === "string" ? pending.request.chatId : planMsg.chatId;
    const chat = store.getChat(chatId);
    if (!chat) return;
    if (outcome.outcome === "started") {
      const nextRun = store.getRun(outcome.runId);
      if (!nextRun) return;
      if (chainIndex === 0) {
        const waiting = waitingOf?.(nextRun.id).run;
        const head = store.getFlowHead(nextRun.flowId);
        const summary = toRunSummary(
          nextRun,
          nextRun.flowName ?? planItem?.name ?? flowId,
          undefined,
          waiting,
          undefined,
          head?.headHash,
          undefined,
          runLinkage(nextRun, store, waiting),
        );
        store.transaction(() => {
          const freshPlan = store.getMessage(chainId);
          if (freshPlan && isStoredPlanCard(freshPlan.card) && freshPlan.card.state === "open") {
            store.putMessage({
              ...freshPlan,
              card: { ...freshPlan.card, state: "answered", answer: { action: "start", at } },
            });
          }
          let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
          const startedLine = startingLineMessage({
            flowName: nextRun.flowName ?? planItem?.name ?? flowId,
            outside: (nextRun.outsideInputs?.length ?? 0) > 0,
            language: chat.language,
          });
          seq += 1;
          store.putMessage({ id: newId("msg"), chatId: chat.id, seq, at, ...startedLine });
          seq += 1;
          store.putMessage({
            id: newId("msg"),
            chatId: chat.id,
            seq,
            at,
            ...(runsCardMessage({
              mode: "chain",
              runs: [summary],
              notStarted: planCard.items.slice(1).map((item) => item.name),
              language: chat.language,
            }) as Pick<MessageRow, "role" | "kind" | "outside" | "language" | "card">),
            card: {
              type: "runs",
              state: "open",
              mode: "chain",
              chainId,
              runs: [summary],
              notStarted: planCard.items.slice(1).map((item) => item.name),
            } as unknown as NonNullable<MessageRow["card"]>,
          });
          store.putChat({ ...chat, updatedAt: at });
        });
        markChanged?.("chats");
      } else {
        const afterRunId =
          typeof pending.request.afterRunId === "string" ? pending.request.afterRunId : undefined;
        const firstName =
          (afterRunId ? store.getRun(afterRunId)?.flowName : undefined) ??
          planCard.items[chainIndex - 1]?.name ??
          "";
        postChainNext(chat, planCard, chainId, chainIndex, nextRun, firstName, at);
      }
    } else if (outcome.outcome === "asked" && !outcome.reused && planItem) {
      store.putMessage({
        id: newId("msg"),
        chatId: chat.id,
        seq: (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1,
        at,
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: chat.language,
        line: { key: "chat.needsDetails", params: { flow: planItem.name } },
      });
      store.putChat({ ...chat, updatedAt: at });
      markChanged?.("chats");
    }
  }

  return {
    continueConfirmed,
    onRunState(runId: string, state: RunState): void {
      handleEndState(runId, state);
    },
    onStartupDone(runId: string): void {
      handleEndState(runId, "done", true);
    },
    onInterrupted(runId: string): void {
      handleEndState(runId, "interrupted");
    },
  };
}
