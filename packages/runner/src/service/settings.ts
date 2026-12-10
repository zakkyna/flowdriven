import { BUDGET_WARN_RATIO, Settings, type Settings as SettingsValue } from "@flowdriven/contracts";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { localMonth, spentThisMonth } from "../agents/spend.ts";
import type { Store } from "../storage.ts";
import { readKeeperSettings } from "./keeper-wiring.ts";

export function appLanguage(store: Store, registered: readonly string[]): string {
  const value = store.getSetting("language");
  return typeof value === "string" && registered.includes(value) ? value : "en";
}

export function readSettings(
  store: Store,
  now: Date,
  registered: readonly string[] = ["en"],
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): SettingsValue {
  const value = {
    language: appLanguage(store, registered),
    agentPermission: store.getSetting("agentPermission") ?? "unset",
    mainAgent: store.getSetting("mainAgent") ?? null,
    busyFallback: store.getSetting("busyFallback") ?? false,
    spendingLimit: store.getSetting("spendingLimit") ?? 10,
  };
  const month = localMonth(now, zone);
  const spentUsd = spentThisMonth(store.listUsage(), now, zone);
  const limit = Number(value.spendingLimit);
  const ready = AGENT_CATALOG.map((agent) => store.getHarnessState(agent.id)).filter(
    (agent) => agent?.state === "ready",
  );
  return Settings.parse({
    ...value,
    spending: {
      month,
      spentUsd,
      limitUsd: value.spendingLimit,
      state: spentUsd >= limit ? "reached" : spentUsd >= limit * BUDGET_WARN_RATIO ? "warning" : "ok",
      allOnPlans: ready.length > 0 && ready.every((agent) => agent?.billing === "plan"),
    },
    keeper: readKeeperSettings(store),
  });
}
