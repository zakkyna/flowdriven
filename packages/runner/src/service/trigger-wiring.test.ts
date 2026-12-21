import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Notice } from "@flowdriven/contracts";
import { RunDetail } from "@flowdriven/contracts";
import { RunSummary, TriggerStatus } from "@flowdriven/contracts/v1";
import { afterEach, expect, test, vi } from "vitest";
import { scriptedHarness } from "../scripted-harness.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { createStartRule } from "../starts/start-rule.ts";
import type { Store } from "../storage.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { triggerFlow } from "../test-helpers/trigger-rig.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createRunnerService, type RunnerService } from "./service.ts";
import { wireTriggers } from "./trigger-wiring.ts";

const active: { service: RunnerService; store: Store }[] = [];
afterEach(() => {
  for (const { service, store } of active.splice(0)) {
    service.stop();
    store.close();
  }
  cleanup();
});
const hash = `sha256:${"1".repeat(64)}`;
async function rig(mode: "live" | "demo" = "live", cap = 24, start = true) {
  const dataDir = dirname(tempPath());
  const store = await openSqliteStore(":memory:");
  store.putSetting("agentPermission", "on");
  let time = Date.parse("2026-11-12T00:00:00.000Z");
  let id = 0;
  const jobs: (() => void)[] = [];
  const watchers = new Set<string>();
  const notices: Notice[] = [];
  const service = createRunnerService({
    store,
    dataDir,
    mode,
    now: () => new Date(time),
    newId: (p) => `${p}-${++id}`,
    harness: scriptedHarness({ steps: {} }),
    notify: (notice) => notices.push(notice),
    keeper: { every: () => () => {} },
    triggers: {
      every: (_ms, fn) => {
        jobs.push(fn);
        return () => {
          const i = jobs.indexOf(fn);
          if (i >= 0) jobs.splice(i, 1);
        };
      },
      watch: (path) => {
        watchers.add(path);
        return () => {
          watchers.delete(path);
        };
      },
    },
  });
  active.push({ service, store });
  mkdirSync(join(dataDir, mode === "demo" ? "demo-project" : "project", "inbox"), { recursive: true });
  const manifest = triggerFlow(
    "local.wiring",
    [
      { kind: "manual" },
      { kind: "schedule", every: "1h" },
      { kind: "file_change", path: "inbox" },
      { kind: "new_item", source: "feed", query: "jobs", key: "id", every: "1h" },
    ],
    { limits: { max_runs_per_day: cap } },
  );
  service.engine.registerFlow(manifest, hash);
  await service.call("flows.confirm", { flowId: manifest.id, hash, onItsOwn: [] });
  if (start) await service.start().settled;
  const call = (name: string, input: unknown) => service.call(name, input);
  const list = async () => TriggerStatus.array().parse(await call("triggers.list", { flowId: manifest.id }));
  const enable = (index: number, enabled = true, value = hash) =>
    call("triggers.setEnabled", { flowId: manifest.id, index, enabled, hash: value });
  const advance = async () => {
    time += 3_600_000;
    jobs.at(0)?.();
    await flush();
  };
  return {
    service,
    store,
    manifest,
    call,
    list,
    enable,
    advance,
    jobs,
    watchers,
    notices,
    dataDir,
    now: () => new Date(time),
  };
}
async function flush() {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

test("triggers.list shows each non-manual trigger of a flow with its state, its reason and its next run", async () => {
  const r = await rig();
  expect(await r.list()).toMatchObject([
    { index: 1, kind: "schedule", state: "off" },
    { index: 2, kind: "file_change", state: "off" },
    { index: 3, kind: "new_item", state: "unavailable", reason: "Not available yet." },
  ]);
  await r.enable(1);
  expect((await r.list()).at(0)).toMatchObject({ state: "on", nextAt: "2026-11-12T01:00:00.000Z" });
});
test("triggers.setEnabled switches on with the current hash, refuses a stale hash with conflict (TC-ENG-24), refuses new_item as not available yet, and switches off", async () => {
  const r = await rig();
  await expect(r.enable(1, true, `sha256:${"2".repeat(64)}`)).rejects.toMatchObject({
    code: "conflict",
    reason: "hash_mismatch",
  });
  await expect(r.enable(3)).rejects.toMatchObject({ code: "not_allowed", message: "Not available yet." });
  expect(await r.enable(1)).toMatchObject({ state: "on" });
  expect(await r.enable(1, false)).toMatchObject({ state: "off" });
});
test("in demo mode triggers.list works and setEnabled(true) is not_allowed; switching off is allowed", async () => {
  const r = await rig("demo");
  expect(await r.list()).toHaveLength(3);
  await expect(r.enable(1)).rejects.toMatchObject({
    code: "not_allowed",
    message: "Triggers stay off in the demo.",
  });
  expect(await r.enable(1, false)).toMatchObject({ state: "off" });
});
test("an unknown flow and an index that does not exist are not_found; a malformed hash is invalid_input", async () => {
  const r = await rig();
  await expect(r.call("triggers.list", { flowId: "local.missing" })).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(r.enable(99)).rejects.toMatchObject({ code: "not_found" });
  await expect(r.enable(1, true, "abc")).rejects.toMatchObject({ code: "invalid_input" });
});
test("TC-ENG-24 a fire appears in runs.list with its trigger in words, a run the owner starts has no trigger field, and runs.status carries the words too", async () => {
  const r = await rig();
  await r.enable(1);
  await r.advance();
  const triggered = RunSummary.array()
    .parse(await r.call("runs.list", {}))
    .at(0);
  expect(triggered?.trigger).toEqual({ kind: "schedule", words: "Started by its schedule" });
  if (!triggered) throw new Error("Missing triggered run");
  expect(r.store.listStarts()).toContainEqual(
    expect.objectContaining({
      flowId: r.manifest.id,
      source: "schedule",
      outcome: "started",
      runId: triggered.id,
    }),
  );
  expect(RunDetail.parse(await r.call("runs.status", { runId: triggered.id })).trigger).toEqual(
    triggered.trigger,
  );
  await r.call("flows.confirm", { flowId: r.manifest.id, hash, onItsOwn: [] });
  const started = (await r.call("flows.start", { flowId: r.manifest.id, source: "flows" })) as {
    outcome: string;
    runId: string;
  };
  expect(started.outcome).toBe("started");
  const manual = RunDetail.parse(await r.call("runs.status", { runId: started.runId }));
  expect(manual.trigger).toBeUndefined();
  expect(
    RunSummary.array()
      .parse(await r.call("runs.list", {}))
      .find((run) => run.id === manual.id)?.trigger,
  ).toBeUndefined();
});
test("a fired run that ends blocked sends one blocked notice through notify, and a flood sends one flood notice", async () => {
  const r = await rig("live", 1);
  await r.enable(1);
  await r.advance();
  await r.advance();
  expect(r.store.listRuns({ flowId: r.manifest.id })).toMatchObject([{ state: "blocked" }]);
  expect(r.notices.map((n) => n.kind)).toEqual(["run_blocked", "flood_cap"]);
});
test("start() starts the repeating job once and ticks at once; stop() cancels it and closes the watchers; demo mode never starts it", async () => {
  const r = await rig("live", 24, false);
  expect(r.jobs).toHaveLength(0);
  await r.enable(2);
  await r.service.start().settled;
  await r.service.start().settled;
  await flush();
  expect(r.jobs).toHaveLength(1);
  expect(r.watchers.size).toBe(1);
  r.service.stop();
  expect(r.jobs).toHaveLength(0);
  expect(r.watchers.size).toBe(0);
  const demo = await rig("demo");
  expect(demo.jobs).toHaveLength(0);
});
test("the audit log holds trigger_enabled with the flow id, the index and the hash and no payload text", async () => {
  const r = await rig();
  await r.enable(1);
  const audit = r.store.listAudit().find((entry) => entry.kind === "trigger_enabled");
  expect(audit?.detail).toMatchObject({ flowId: r.manifest.id, index: 1, hash });
  expect(JSON.stringify(audit?.detail)).not.toContain("payload");
});

test("a long reason is cut and triggers.list still answers", async () => {
  const r = await rig();
  const flow = triggerFlow("local.long-reason", [{ kind: "flow_done", flow: `local.${"a".repeat(350)}` }]);
  r.service.engine.registerFlow(flow, hash);
  const result = TriggerStatus.array().parse(await r.call("triggers.list", { flowId: flow.id }));
  expect(result.at(0)?.reason).toBe(
    `${`The flow "local.${"a".repeat(350)}" is not on this Mac.`.slice(0, 297)}...`,
  );
});

test("a recorded detail with supplementary characters is accepted by triggers.list", async () => {
  const r = await rig();
  await r.enable(1);
  const row = r.store.getTrigger(r.manifest.id, 1);
  if (!row) throw new Error("Missing trigger");
  r.store.putTrigger({
    ...row,
    lastFire: {
      at: "2026-11-12T00:00:00.000Z",
      outcome: "error",
      detail: String.fromCodePoint(0x1f600).repeat(200),
    },
  });
  const detail = (await r.list()).at(0)?.last?.detail;
  expect(detail).toBe(String.fromCodePoint(0x1f600).repeat(200));
});

test("TC-j12-32 automatic starts refuse unset and off permission", async () => {
  const r = await rig();
  await r.enable(1);
  for (const permission of ["unset", "off"]) {
    r.store.putSetting("agentPermission", permission);
    await r.advance();
    expect(r.store.listRuns({ flowId: r.manifest.id })).toEqual([]);
    expect((await r.list()).at(0)).toMatchObject({ last: { outcome: "refused", detail: "permission_off" } });
  }
  r.service.stop();
  const restarted = createRunnerService({
    store: r.store,
    dataDir: dirname(tempPath()),
    mode: "live",
    now: () => new Date("2026-11-12T03:00:00.000Z"),
    harness: scriptedHarness({ steps: {} }),
    keeper: { every: () => () => {} },
    triggers: { every: () => () => {} },
  });
  await restarted.start().settled;
  expect(r.store.listRuns({ flowId: r.manifest.id })).toEqual([]);
  restarted.stop();
});

test("TC-j28-03 scheduled triggers route through starts.request", async () => {
  const r = await rig();
  await r.call("flows.confirm", { flowId: r.manifest.id, hash, onItsOwn: [] });
  await r.enable(1);
  await r.advance();
  expect(
    r.store.listStarts().filter((row) => row.flowId === r.manifest.id && row.source === "schedule"),
  ).toHaveLength(1);
});

test("TC-j28-03 wiring passes scheduled slots and finished runs to starts.request", async () => {
  const r = await rig("live", 24, false);
  const upstream = triggerFlow("local.upstream", [{ kind: "manual" }]);
  r.service.engine.registerFlow(upstream, hash);
  const begun = r.service.engine.beginStart(upstream.id, { project: r.dataDir });
  await begun.settled;
  r.store.updateRun(begun.run.id, {
    state: "done",
    endedAt: r.now().toISOString(),
    start: { source: "chat", chatId: "c1" },
  });
  const target = triggerFlow(r.manifest.id, [
    { kind: "schedule", every: "1h" },
    { kind: "flow_done", flow: upstream.id },
  ]);
  r.service.engine.registerFlow(target, hash);
  const starts = createStartRule({
    store: r.store,
    engine: r.service.engine,
    projectDir: r.dataDir,
    now: r.now,
    dayOf: () => "2026-11-12",
    newId: (p) => `${p}-spy`,
  });
  const request = vi.spyOn(starts, "request").mockReturnValue({
    outcome: "needs_confirmation",
    startId: "s",
    chatId: "c",
    questionId: "q",
    reused: false,
  });
  const begin = vi.spyOn(r.service.engine, "beginStart");
  const triggers = wireTriggers({
    store: r.store,
    engine: r.service.engine,
    starts,
    now: r.now,
    projectDir: r.dataDir,
    every: () => () => {},
    watch: () => undefined,
  });
  triggers.setEnabled(target.id, 0, true, hash);
  triggers.setEnabled(target.id, 1, true, hash);
  await r.advance();
  await triggers.tick();
  expect(request).toHaveBeenCalledWith(target.id, "schedule", { slotAt: "2026-11-12T01:00:00.000Z" });
  expect(request).toHaveBeenCalledWith(target.id, "after", { afterRunId: begun.run.id, chatId: "c1" });
  expect(begin).not.toHaveBeenCalled();
});

test("TC-j21-40 scheduled slots survive repeated ticks without a duplicate run", async () => {
  const r = await rig("live", 24, false);
  await r.call("flows.confirm", { flowId: r.manifest.id, hash, onItsOwn: [] });
  await r.call("flows.setSchedule", {
    flowId: r.manifest.id,
    hash,
    schedule: { type: "daily", time: "01:00" },
  });
  await r.service.start().settled;
  await r.advance();
  expect(
    r.store.listStarts().filter((row) => row.flowId === r.manifest.id && row.source === "schedule"),
  ).toHaveLength(1);
  const run = r.store.listRuns({ flowId: r.manifest.id })[0];
  if (!run) throw new Error("Expected scheduled run");
  await vi.waitFor(() => expect(r.store.getRun(run.id)?.state).toBe("blocked"), WAIT);
  r.service.stop();
  r.store.updateRun(run.id, { state: "running" });
  r.store.upsertStep({
    runId: run.id,
    stepId: "a",
    itemKey: "",
    state: "running",
    attempts: [],
    outputs: {},
    checks: [],
  });
  const restarted = createRunnerService({
    store: r.store,
    dataDir: r.dataDir,
    mode: "live",
    now: r.now,
    harness: scriptedHarness({ steps: {} }),
    keeper: { every: () => () => {} },
    triggers: {
      every: (_ms, fn) => {
        r.jobs.push(fn);
        return () => {};
      },
      watch: () => () => {},
    },
  });
  try {
    await restarted.start().settled;
    expect(r.store.getSchedule(r.manifest.id)).toMatchObject({ type: "daily", time: "01:00" });
    expect(r.store.getRun(run.id)?.state).toBe("interrupted");
    expect(
      r.store.listStarts().filter((row) => row.flowId === r.manifest.id && row.source === "schedule"),
    ).toHaveLength(1);
    for (let i = 0; i < 24; i++) await r.advance();
    expect(
      r.store.listStarts().filter((row) => row.flowId === r.manifest.id && row.source === "schedule"),
    ).toHaveLength(2);
  } finally {
    restarted.stop();
  }
});
