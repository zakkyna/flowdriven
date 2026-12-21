import { Notice } from "@flowdriven/contracts";
import { createNoticePolicy, type NoticeEvent } from "../notify/policy.ts";
import type { RunState } from "../states.ts";
import type { ApprovalRow, Store, WaitingQuestion } from "../storage.ts";
import type { FloodEvent, PausedEvent } from "../triggers/service.ts";
import { appLanguage } from "./settings.ts";

type Weekly = { percent: number; resetsAtMs: number };
type Hooks = {
  onApproval(row: ApprovalRow): void;
  onRunState(runId: string, state: RunState): void;
  onWeekly(harnessId: string, info: Weekly): void;
  onSpending?(id: string): void;
};
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export function observeStore(store: Store, hooks: Hooks): Store {
  return new Proxy(store, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (
        typeof value !== "function" ||
        (key !== "createApproval" && key !== "updateRun" && key !== "putSetting")
      )
        return value;
      return (...args: unknown[]) => {
        const previous =
          key === "putSetting" && args[0] === "spending-pause"
            ? target.getSetting("spending-pause")
            : undefined;
        const result: unknown = Reflect.apply(value, target, args);
        let callback: (() => void) | undefined;
        if (key === "createApproval") callback = () => hooks.onApproval(args[0] as ApprovalRow);
        if (
          key === "updateRun" &&
          typeof args[0] === "string" &&
          object(args[1]) &&
          args[1].state !== undefined
        ) {
          const id = args[0],
            state = args[1].state as RunState;
          callback = () => hooks.onRunState(id, state);
        }
        if (key === "putSetting" && typeof args[0] === "string" && object(args[1])) {
          if (
            args[0] === "spending-pause" &&
            args[1].state === "pending" &&
            typeof args[1].id === "string" &&
            (!object(previous) || previous.id !== args[1].id)
          ) {
            const id = args[1].id;
            callback = () => hooks.onSpending?.(id);
          }
          const match = /^weekly:([a-z0-9-]{1,40})$/.exec(args[0]);
          const id = match?.[1],
            data = args[1];
          if (
            id &&
            !Object.hasOwn(data, "answer") &&
            typeof data.resetsAt === "number" &&
            Number.isFinite(data.resetsAt) &&
            typeof data.percent === "number" &&
            Number.isInteger(data.percent) &&
            data.percent >= 0 &&
            data.percent <= 100 &&
            Number.isFinite(data.resetsAt * 1000)
          ) {
            const info = { percent: data.percent, resetsAtMs: data.resetsAt * 1000 };
            callback = () => hooks.onWeekly(id, info);
          }
        }
        if (callback)
          queueMicrotask(() => {
            try {
              callback?.();
            } catch {}
          });
        return result;
      };
    },
  });
}
export function createNotifier(o: {
  store: Store;
  languages?: readonly string[];
  now: () => Date;
  send: (notice: Notice) => void;
}): Hooks & {
  onQuestion(row: WaitingQuestion): void;
  onFlood(event: FloodEvent): void;
  onPaused(event: PausedEvent): void;
} {
  const policy = createNoticePolicy({
    nowMs: () => o.now().getTime(),
    language: () => appLanguage(o.store, o.languages ?? ["en"]),
  });
  function send(event: NoticeEvent) {
    try {
      const notice = policy.decide(event);
      const parsed = Notice.safeParse(notice);
      if (parsed.success) o.send(parsed.data);
    } catch {}
  }
  function runInfo(id: string) {
    const run = o.store.getRun(id);
    if (!run) return undefined;
    const manifest = o.store.getFlow(run.flowId, run.flowHash)?.manifest;
    return {
      run,
      flowName: object(manifest) && typeof manifest.name === "string" ? manifest.name : "A flow",
    };
  }
  return {
    onSpending(id) {
      const notice = Notice.safeParse({
        id: `approval:${id}`,
        kind: "approval_waiting",
        title: { key: "notice.decisionTitle" },
        body: { key: "notice.decisionBody" },
        language: appLanguage(o.store, o.languages ?? ["en"]),
        target: { screen: "activity" },
      });
      if (notice.success) o.send(notice.data);
    },
    onQuestion(row) {
      if (row.proactive && row.state === "open")
        send({
          kind: row.kind === "inputs" ? "question_waiting" : "confirm_waiting",
          chatId: row.chatId,
          questionId: row.id,
        });
    },
    onApproval(row) {
      try {
        if (o.store.getApproval(row.id)?.state !== "pending") return;
        const info = runInfo(row.runId);
        if (info)
          send({ kind: "approval_waiting", runId: row.runId, approvalId: row.id, flowName: info.flowName });
      } catch {}
    },
    onRunState(id, state) {
      try {
        if (
          state === "blocked" &&
          o.store.listSteps(id).some((step) => step.noteLine?.key === "hold.tooLarge")
        )
          return;
        const info = runInfo(id);
        if (info?.run.state === state)
          send({ kind: "run_blocked", runId: id, flowId: info.run.flowId, flowName: info.flowName, state });
      } catch {}
    },
    onFlood(event) {
      send({ kind: "flood_cap", ...event });
    },
    onPaused(event) {
      send({ kind: "trigger_paused", ...event });
    },
    onWeekly(harnessId, info) {
      try {
        const current = o.store.getSetting(`weekly:${harnessId}`);
        if (
          object(current) &&
          !Object.hasOwn(current, "answer") &&
          typeof current.resetsAt === "number" &&
          current.resetsAt * 1000 === info.resetsAtMs
        )
          send({ kind: "weekly_limit", harnessId, ...info });
      } catch {}
    },
  };
}
