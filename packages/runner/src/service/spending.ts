import { randomUUID } from "node:crypto";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { localMonth, spentThisMonth } from "../agents/spend.ts";
import type { Store } from "../storage.ts";

export function createSpendingGate({ store, now, zone }: { store: Store; now: () => Date; zone: string }) {
  const waiters = new Set<() => void>();
  const pause = () =>
    store.getSetting("spending-pause") as { id: string; state: string; expiresAt: string } | undefined;
  const raised = () => {
    if (pause()?.state !== "pending") for (const done of [...waiters]) done();
  };
  const sweep = () => {
    const current = pause();
    if (current?.state === "pending" && current.expiresAt <= now().toISOString()) {
      store.putSetting("spending-pause", {
        ...current,
        state: "expired",
        resolvedVia: "expiry",
        resolvedAt: now().toISOString(),
      });
    }
    raised();
  };
  return {
    check(agentId: string): "ok" | "paused" | "no_cost" {
      sweep();
      if (store.getHarnessState(agentId)?.billing === "plan") return "ok";
      if (AGENT_CATALOG.find((entry) => entry.id === agentId)?.reportsCost === false) return "no_cost";
      const limit = Number(store.getSetting("spendingLimit") ?? 10);
      const date = now();
      if (spentThisMonth(store.listUsage(), date, zone) < limit) return "ok";
      if (pause()?.state !== "pending") {
        const month = localMonth(date, zone);
        let low = date.getTime(),
          high = low + 35 * 86400000;
        while (high - low > 1) {
          const mid = Math.floor((low + high) / 2);
          if (localMonth(new Date(mid), zone) === month) low = mid;
          else high = mid;
        }
        store.putSetting("spending-pause", {
          id: `budget-${randomUUID()}`,
          month,
          reachedAt: date.toISOString(),
          limitUsd: limit,
          expiresAt: new Date(high).toISOString(),
          state: "pending",
        });
      }
      return "paused";
    },
    opened(signal: AbortSignal): Promise<void> {
      return new Promise((resolve) => {
        const done = () => {
          waiters.delete(done);
          signal.removeEventListener("abort", done);
          resolve();
        };
        if (signal.aborted || pause()?.state !== "pending") return done();
        waiters.add(done);
        signal.addEventListener("abort", done, { once: true });
      });
    },
    sweep,
    raised,
  };
}

export type SpendingGate = ReturnType<typeof createSpendingGate>;
