import type { TypedValue } from "../inputs/types.ts";
import { runLinkage, toRunSummary } from "../service/map-run.ts";
import type { RunState } from "../states.ts";
import type { MessageRow, Store } from "../storage.ts";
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
};

export type ChainDriverDeps = {
  store: Store;
  starts: { request: (flowId: string, source: StartSource, context: StartContext) => StartOutcome };
  now: () => Date;
  newId: (prefix: string) => string;
  waitingOf?: (runId: string) => { run?: import("../keeper/types.ts").Waiting };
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
  const { store, starts, now, newId, waitingOf, markChanged } = deps;

  function handleEndState(runId: string, state: RunState): void {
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
    if (remaining.length === 0) return;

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
          if (result.outcome === "refused") postStopped();
          if (result.outcome === "asked" && !result.reused) {
            store.putMessage({
              id: newId("msg"),
              chatId,
              seq: (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
              at,
              role: "flowdriven",
              kind: "line",
              outside: false,
              language: chat.language,
              line: { key: "chat.needsDetails", params: { name: nextItem.name } },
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
      const firstName = run.flowName ?? items[chainIndex]?.name ?? run.flowId;
      const nextName = nextRun.flowName ?? nextItem.name;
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
        let seq = store.listMessages(chatId).at(-1)?.seq ?? 0;
        seq += 1;
        store.putMessage({
          id: newId("msg"),
          chatId,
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
          chatId,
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
            notStarted: items.slice(nextIndex + 1).map((item) => item.name),
          } as unknown as NonNullable<MessageRow["card"]>,
        });
        store.putChat({ ...chat, updatedAt: at });
      });
      markChanged?.("chats");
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

  return {
    onRunState(runId: string, state: RunState): void {
      handleEndState(runId, state);
    },
    onInterrupted(runId: string): void {
      handleEndState(runId, "interrupted");
    },
  };
}
