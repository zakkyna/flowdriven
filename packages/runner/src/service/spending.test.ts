import { expect, test } from "vitest";
import { spentThisMonth } from "../agents/spend.ts";

test("TC-j12-27 TC-SR9-02 counts per-use and unknown costs in the local month", () => {
  const rows = [
    { at: "2026-11-30T16:00:00Z", billing: "per_use" as const, costUsd: 2 },
    { at: "2026-11-30T17:10:00Z", billing: "per_use" as const, costUsd: 3 },
    { at: "2026-12-01T01:00:00Z", costUsd: 1.5 },
    { at: "2026-12-01T02:00:00Z", billing: "plan" as const, costUsd: 12 },
  ];
  expect(spentThisMonth(rows, new Date("2026-11-30T17:30:00Z"), "Asia/Bangkok")).toBe(4.5);
  expect(spentThisMonth(rows, new Date("2026-12-02T03:00:00Z"), "UTC")).toBe(1.5);
});

import type { Store } from "../storage.ts";
import { createSpendingGate } from "./spending.ts";

test("TC-SR9-04 TC-AGT-27 shares one pending pause, exempts plans and releases waiters at month end", async () => {
  let instant = new Date("2026-11-20T03:00:00Z");
  const settings = new Map<string, unknown>();
  const store = {
    getSetting: (key: string) => settings.get(key),
    putSetting: (key: string, value: unknown) => settings.set(key, value),
    getHarnessState: (id: string) => ({ id, billing: id === "plan" ? "plan" : "per_use" }),
    listUsage: () => [{ at: "2026-11-19T00:00:00Z", billing: "per_use", costUsd: 10 }],
  } as unknown as Store;
  const gate = createSpendingGate({ store, now: () => instant, zone: "Asia/Bangkok" });
  expect(gate.check("plan")).toBe("ok");
  expect(gate.check("other")).toBe("paused");
  const pause = settings.get("spending-pause");
  expect(gate.check("other")).toBe("paused");
  expect(settings.get("spending-pause")).toEqual(pause);
  const abort = new AbortController();
  const aborted = gate.opened(abort.signal);
  abort.abort();
  await aborted;
  let opened = false;
  const waiting = gate.opened(new AbortController().signal).then(() => {
    opened = true;
  });
  instant = new Date("2026-11-21T03:00:00Z");
  gate.sweep();
  expect(opened).toBe(false);
  instant = new Date("2026-11-30T17:00:00Z");
  gate.sweep();
  await waiting;
  expect(settings.get("spending-pause")).toMatchObject({ state: "expired", resolvedVia: "expiry" });
});
