import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Approval,
  FlowDetail,
  operations,
  RunDetail,
  RunSummary as RunSummaryV2,
} from "@flowdriven/contracts";
import { Requirement } from "@flowdriven/sdk";
import { afterEach, expect, test, vi } from "vitest";
import { createFixtureRunnerClient } from "../../../fixtures/src/client.ts";
import { demoFlow } from "../demo/demo-flow.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { Store } from "../storage.ts";
import { confirmAndStart } from "../test-helpers/builders.ts";
import { triggerFlow } from "../test-helpers/trigger-rig.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createDispatcher } from "./handlers.ts";
import { createRunnerService, DEMO_HASH, type RunnerService } from "./service.ts";

const dirs: string[] = [];
const services: { service: RunnerService; store: Store }[] = [];
const fixed = () => new Date("2026-11-11T00:00:00.000Z");
function dir() {
  const p = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven- ")));
  dirs.push(p);
  return p;
}
afterEach(() => {
  for (const { service, store } of services.splice(0)) {
    service.stop();
    store.close();
  }
  for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true });
});
async function setup(mode: "demo" | "live" = "demo", notify = vi.fn()) {
  const dataDir = dir();
  const store = await openSqliteStore(":memory:");
  let n = 0;
  const service = createRunnerService({
    store,
    dataDir,
    mode,
    notify,
    claudePath: join(dataDir, "no-claude"),
    agents: { codexPath: join(dataDir, "no-codex") },
    now: fixed,
    newId: (prefix) => `${prefix}-${++n}`,
  });
  services.push({ service, store });
  await service.start().settled;
  return { service, store, dataDir };
}
async function until<T>(check: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    const value = await check();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out");
}
async function approvals(s: RunnerService) {
  return Approval.array().parse(await s.call("approvals.list", { state: "pending" }));
}
async function pending(s: RunnerService, kind: string) {
  return until(async () => (await approvals(s)).find((a) => a.kind === kind));
}
async function run(s: RunnerService, store: Store) {
  return confirmAndStart(s, store, demoFlow().manifest.id);
}
async function finish(s: RunnerService, store: Store, pick: string) {
  const started = await run(s, store);
  const ask = await pending(s, "ask");
  await s.call("approvals.answer", { approvalId: ask.id, picks: [pick] });
  const sign = await pending(s, "result_sign_off");
  await s.call("approvals.resolve", { approvalId: sign.id, decision: "approve" });
  const detail = await until(async () => {
    const d = RunDetail.parse(await s.call("runs.status", { runId: started.id }));
    return d.state === "done" ? d : undefined;
  });
  return detail;
}

test("TC-STO-36 flows.list and flows.get show the demo flow as new, with four steps and no run yet", async () => {
  const { service: s } = await setup();
  const list = await s.call("flows.list", {});
  expect(list).toEqual([
    expect.objectContaining({
      state: "new",
      steps: expect.arrayContaining([
        { id: "alerts", title: "alerts" },
        { id: "review", title: "review" },
        { id: "pick", title: "pick" },
        { id: "build", title: "build" },
      ]),
    }),
  ]);
  const flow = FlowDetail.parse(await s.call("flows.get", { flowId: demoFlow().manifest.id }));
  expect(list).toEqual([expect.not.objectContaining({ lastRun: expect.anything() })]);
  expect(flow.manifest.steps).toHaveLength(4);
});
test("flows.start answers at once with a started run and the run reaches the choice; flows.run is retired", async () => {
  const { service: s, store, dataDir } = await setup();
  expect(["queued", "checking", "running"]).toContain((await run(s, store)).state);
  const ask = await pending(s, "ask");
  expect(ask.payload).toMatchObject({ kind: "choice", options: [{ key: "j1" }, { key: "j3" }] });
  expect(() =>
    s.engine.beginStart(demoFlow().manifest.id, {
      project: join(dataDir, "demo-project"),
      inputs: { project: "/etc" },
    }),
  ).toThrow("Unknown input project.");
  await expect(s.call("flows.run", { flowId: demoFlow().manifest.id })).rejects.toMatchObject({
    code: "unavailable",
    reason: "retired",
  });
  const rows = RunSummaryV2.array().parse(await s.call("runs.list", {}));
  expect(rows).toHaveLength(1);
  expect(rows.at(0)?.project).toBe(join(dataDir, "demo-project"));
});
test("the demo story end to end", async () => {
  const { service: s, store } = await setup();
  const first = await finish(s, store, "j1");
  const review = first.steps.find((x) => x.stepId === "review");
  expect(review?.items?.map((x) => [x.key, x.state])).toEqual([
    ["j1", "passed"],
    ["j2", "passed"],
    ["j3", "passed"],
    ["j4", "passed"],
  ]);
  expect(first.steps.find((x) => x.stepId === "build")?.items?.map((x) => x.key)).toEqual(["j1"]);
  const second = await finish(s, store, "j5");
  expect(
    second.steps
      .find((x) => x.stepId === "review")
      ?.items?.slice(0, 2)
      .map((x) => x.skip),
  ).toEqual(["seen", "seen"]);
  expect(((await s.call("runs.report", { runId: second.id })) as { lines: string[] }).lines.at(1)).toBe(
    "Items: 2 processed, 2 skipped as seen, 0 failed.",
  );
});
test("TC-RUL-21 approvals.resolve refuses a choice, an edit and a batch, and approvals.answer shows the engine's refusals", async () => {
  const { service: s, store } = await setup();
  await run(s, store);
  const ask = await pending(s, "ask");
  await expect(
    s.call("approvals.resolve", { approvalId: ask.id, decision: "approve" }),
  ).rejects.toMatchObject({ code: "invalid_input", message: "This is a choice. Pick from its options." });
  await expect(
    s.call("approvals.resolve", { approvalId: ask.id, decision: "approve", applyToSimilar: true }),
  ).rejects.toMatchObject({ code: "invalid_input", message: 'Unrecognized key: "applyToSimilar"' });
  await expect(s.call("approvals.answer", { approvalId: ask.id, picks: ["bad"] })).rejects.toMatchObject({
    code: "invalid_input",
  });
  await s.call("approvals.answer", { approvalId: ask.id, picks: ["j1"] });
  await expect(s.call("approvals.answer", { approvalId: ask.id, picks: ["j1"] })).rejects.toMatchObject({
    code: "conflict",
    reason: "already_answered",
    params: { via: "window" },
    message: "This decision was already made.",
  });
  const sign = await pending(s, "result_sign_off");
  await expect(
    s.call("approvals.resolve", { approvalId: sign.id, decision: "edit", editedText: "x" }),
  ).rejects.toMatchObject({ code: "invalid_input", message: "Only text can be edited." });
});
test("live mode blocks a run when Claude Code is not found, and resume checks again", async () => {
  const { service: s, store } = await setup("live");
  const d = demoFlow();
  s.engine.registerFlow(d.manifest, DEMO_HASH, d.files);
  const started = await run(s, store);
  const blocked = await until(async () => {
    const v = RunDetail.parse(await s.call("runs.status", { runId: started.id }));
    return v.state === "blocked" ? v : undefined;
  });
  // TC-j21-25: an unavailable agent tells the person how to set it up.
  expect(blocked.blockedReason).toBe("Set up Claude Code in Settings.");
  expect(blocked.cause).toMatchObject({ code: "agent_not_set_up" });
  const resumed = operations["runs.resume"].output.parse(await s.call("runs.resume", { runId: started.id }));
  expect(resumed.outcome).toBe("resumed"); // TC-ENG-06
  expect(RunSummaryV2.parse(resumed.run).id).toBe(started.id);
  await until(async () =>
    ((await s.call("runs.status", { runId: started.id })) as { state: string }).state === "blocked"
      ? true
      : undefined,
  );
  const row = store.getRun(started.id);
  if (!row) throw new Error("Missing run");
  store.createRun({ ...row, id: "manual", blockedReason: undefined });
  expect(
    RunSummaryV2.array()
      .parse(await s.call("runs.list", {}))
      .find((x) => x.id === "manual")?.reportFirstLine,
  ).toBeUndefined();
  const demo = await setup();
  const done = await finish(demo.service, demo.store, "j1");
  await expect(demo.service.call("runs.resume", { runId: done.id })).rejects.toMatchObject({
    code: "not_allowed",
    message: "This run cannot be resumed.",
    reason: "not_resumable", // TC-ENG-06
  });
});
test("the six not-built operations answer unavailable with their sentences", async () => {
  const { service: s } = await setup();
  const cases = [
    ["flows.build", { message: "x" }, "Operation retired."],
    ["flows.update", { flowId: "x", edit: { kind: "undo" } }, "Operation retired."],
    [
      "readiness.install",
      { flowId: "x", requirementId: "x" },
      "Installing a requirement arrives with the readiness engine.",
    ],
    ["harnesses.rescan", {}, "Operation retired."],
    ["harnesses.setConsent", { harnessId: "x", consent: "given" }, "Operation retired."],
  ] as const;
  for (const [name, input, message] of cases)
    await expect(s.call(name, input)).rejects.toMatchObject({ code: "unavailable", message });
  await expect(s.call("settings.update", { patch: {} })).rejects.toMatchObject({ code: "invalid_input" });
});
test("TC-AGT-11 harnesses.list is retired, settings.get has the defaults and readiness.check has one unchecked row per requirement", async () => {
  const { service: s } = await setup();
  const d = demoFlow();
  d.manifest.requirements = [Requirement.parse({ id: "server", type: "mcp_server", tools: ["read"] })];
  s.engine.registerFlow(d.manifest, DEMO_HASH, d.files);
  await expect(s.call("harnesses.list", {})).rejects.toMatchObject({
    code: "unavailable",
    reason: "retired",
  });
  expect(await s.call("settings.get", {})).toMatchObject({
    language: "en",
    agentPermission: "unset",
    mainAgent: null,
    busyFallback: false,
    spendingLimit: 10,
  });
  expect(await s.call("readiness.check", { flowId: d.manifest.id })).toMatchObject({
    items: [{ requirementId: "server", state: "unchecked" }],
    ready: false,
  });
});
test("input that does not validate is invalid_input and an unknown operation is not_found", async () => {
  const { service: s } = await setup();
  await expect(s.call("runs.status", {})).rejects.toMatchObject({ code: "invalid_input" });
  await expect(s.call("nope.x", {})).rejects.toMatchObject({
    code: "not_found",
    message: "There is no operation nope.x.",
  });
  expect(s.knows("runs.status")).toBe(true);
  expect(s.knows("nope.x")).toBe(false);
});
test("an output that does not parse becomes Internal error and an audit entry", async () => {
  const audit = vi.fn();
  for (const fn of [
    () => ({ mode: "other" }),
    () => {
      throw new Error("boom");
    },
  ]) {
    const dispatch = createDispatcher({
      v2: { "runner.info": fn as never },
      audit,
    });
    await expect(dispatch("runner.info", {})).rejects.toMatchObject({
      code: "unavailable",
      message: "Internal error",
    });
  }
  expect(audit).toHaveBeenCalledTimes(2);
  expect(audit).toHaveBeenCalledWith("internal_error", expect.objectContaining({ method: "runner.info" }));
});
test("TC-STO-37 flows.import registers a valid folder, reports the issues of an invalid one and refuses a relative path", async () => {
  const { service: s } = await setup("live");
  const yaml = `format: flowdriven-flow/1.1\nid: local.import-test\nname: Import test\nkind: build\nsteps:\n  - id: a\n    do: worker\n    instructions: Hello\n    checks:\n      - type: contains\n        pattern: Hello\n`;
  const good = dir(),
    bad = dir();
  for (const p of [good, bad]) writeFileSync(join(p, "README.md"), "Readme");
  writeFileSync(join(good, "flow.yaml"), yaml);
  writeFileSync(join(bad, "flow.yaml"), yaml.replace("    do: worker", "    unknown: yes\n    do: worker"));
  await expect(s.call("flows.import", { path: "relative" })).rejects.toMatchObject({
    code: "invalid_input",
    message: "The flow folder must be an absolute path.",
  });
  const invalid = await s.call("flows.import", { path: bad });
  expect(invalid).toMatchObject({ issues: [expect.objectContaining({ severity: "error" })] });
  expect(invalid).not.toHaveProperty("flow");
  expect(await s.call("flows.list", {})).toEqual([]);
  expect(await s.call("flows.import", { path: good })).toMatchObject({
    flow: expect.objectContaining({ id: "local.import-test", state: "new" }),
    hash: expect.any(String),
  });
  expect(await s.call("flows.list", {})).toHaveLength(1);
});

test("TC-SR2-19 queue.move is retired", async () => {
  const { service } = await setup();
  for (const runId of ["running", "missing"])
    await expect(service.call("queue.move", { runId })).rejects.toMatchObject({
      code: "unavailable",
      reason: "retired",
    });
});

test("TC-SR2-02 refuses person-only calls before parsing and audits each caller", async () => {
  const notify = vi.fn();
  const { service, store } = await setup("demo", notify);
  notify.mockClear();
  const call = service.call as (name: string, input: unknown, caller: string) => Promise<unknown>;
  const rows: [string, unknown][] = [
    ["approvals.resolve", { approvalId: "ap-1", decision: "approve" }],
    ["approvals.answer", {}],
    ["approvals.resolveSimilar", {}],
    ["rules.revoke", { ruleId: "rule-1" }],
    ["settings.update", { patch: { agentPermission: "off" } }],
    ["settings.update", { patch: { spendingLimit: 500 } }],
    ["flows.confirm", {}],
    ["flows.setSchedule", { schedule: { type: "daily", time: "17:00" } }],
    ["flows.delete", {}],
    ["chats.act", {}],
    ["agents.setUp", {}],
    ["triggers.setEnabled", {}],
  ];
  const before = {
    runs: store.listRuns({}),
    flows: store.listFlows(),
    approvals: store.listApprovals(),
    settings: store.getSetting("keeper"),
  };
  for (const caller of ["tool", "phone"])
    for (const [name, input] of rows) {
      await expect(call(name, input, caller)).rejects.toMatchObject({
        code: "not_allowed",
        reason: "caller_not_allowed",
      });
    }
  expect({
    runs: store.listRuns({}),
    flows: store.listFlows(),
    approvals: store.listApprovals(),
    settings: store.getSetting("keeper"),
  }).toEqual(before);
  expect(
    store
      .listAudit()
      .filter((r) => r.kind === "caller_refused")
      .map((r) => r.detail),
  ).toEqual(["tool", "phone"].flatMap((caller) => rows.map(([operation]) => ({ operation, caller }))));
  expect(notify).not.toHaveBeenCalled();
  // TC-AGT-31: callers cannot use operations whose caller column is "no".
  await expect(call("runner.info", {}, "tool")).rejects.toMatchObject({
    code: "not_allowed",
    reason: "caller_not_allowed",
  });
  await expect(call("runner.info", {}, "window")).resolves.toHaveProperty("contractVersion");
});

test("TC-SR7-10 audits handler failures and rolls back handler transactions", async () => {
  const { store } = await setup();
  const audit = vi.fn();
  const make = createDispatcher as unknown as (
    opts: unknown,
  ) => (name: string, input: unknown) => Promise<unknown>;
  for (const handler of [
    () =>
      store.transaction(() => {
        store.putSetting("rollback", "value");
        throw new Error("disk");
      }),
    () => ({ mode: "wrong" }),
  ]) {
    const dispatch = make({ v2: { "runner.info": handler }, audit });
    await expect(dispatch("runner.info", {})).rejects.toMatchObject({
      code: "unavailable",
      reason: "internal_error",
      message: "Internal error",
    });
  }
  expect(store.getSetting("rollback")).toBeUndefined();
  expect(audit).toHaveBeenCalledTimes(2);
  expect(audit).toHaveBeenCalledWith("internal_error", expect.objectContaining({ method: "runner.info" }));
});

test("TC-ENG-25 retires build and update and preserves structured handler errors", async () => {
  const { RunnerError } = await import("@flowdriven/contracts");
  const audit = vi.fn();
  const handler = vi.fn(() => {
    throw new RunnerError("conflict", "x", { reason: "card_answered", params: { id: "a" } });
  });
  const make = createDispatcher as unknown as (
    opts: unknown,
  ) => (name: string, input: unknown) => Promise<unknown>;
  const dispatch = make({
    v2: {
      "flows.build": handler,
      "flows.update": handler,
      "runner.info": handler,
    },
    audit,
  });
  for (const name of ["flows.build", "flows.update"])
    await expect(dispatch(name, {})).rejects.toMatchObject({ code: "unavailable", reason: "retired" });
  expect(handler).not.toHaveBeenCalled();
  await expect(dispatch("flows.nothing", {})).rejects.toMatchObject({ code: "not_found" });
  await expect(dispatch("runner.info", {})).rejects.toMatchObject({
    code: "conflict",
    reason: "card_answered",
    params: { id: "a" },
  });
});

test("TC-ENG-25 dispatches only version 2 schemas", async () => {
  const v2 = vi.fn(() => ({
    contractVersion: 2,
    appVersion: "1.0.0",
    storeVersion: 6,
    mode: "demo" as const,
  }));
  const audit = vi.fn();
  const dispatch = createDispatcher({ v2: { "runner.info": v2 }, audit });
  await expect(dispatch("runner.info", {})).resolves.toMatchObject({ contractVersion: 2 });
  const missing = createDispatcher({ v2: {}, audit });
  await expect(missing("runner.info", {})).rejects.toMatchObject({ code: "unavailable" });
});

test("TC-SR2-02 retired operations refuse all callers", async () => {
  const audit = vi.fn();
  const reached = vi.fn(() => {
    throw new Error("reached legacy handler");
  });
  const dispatch = createDispatcher({
    v2: {
      "harnesses.setConsent": reached as never,
      "flows.allowCapabilities": reached as never,
      "flows.withdrawCapabilities": reached as never,
    },
    audit,
  });
  const rows = [
    ["harnesses.setConsent", { harnessId: "h", consent: "given" }],
    ["flows.allowCapabilities", { flowId: "f", hash: `sha256:${"a".repeat(64)}` }],
    ["flows.withdrawCapabilities", { flowId: "f" }],
  ] as const;
  for (const [name, input] of rows) {
    for (const caller of ["tool", "phone"] as const) {
      await expect(dispatch(name, input, caller)).rejects.toMatchObject({
        code: "not_allowed",
        reason: "caller_not_allowed",
      });
      expect(audit).toHaveBeenCalledWith("caller_refused", { operation: name, caller });
    }
    await expect(dispatch(name, input, "window")).rejects.toMatchObject({
      code: "unavailable",
      reason: "retired",
    });
  }
  expect(reached).toHaveBeenCalledTimes(0);
});

test("TC-AGT-32 runner.info reports live, demo and sample modes", async () => {
  for (const mode of ["live", "demo"] as const) {
    const { service } = await setup(mode);
    const info = await service.call("runner.info", {});
    expect(info).toEqual({
      contractVersion: 2,
      appVersion: expect.stringMatching(/^\d+\.\d+\.\d+/),
      storeVersion: 7,
      mode,
    });
  }
  await expect(createFixtureRunnerClient().call("runner.info", {})).resolves.toEqual({
    contractVersion: 2,
    appVersion: "0.1.0",
    storeVersion: 7,
    mode: "sample",
  });
});

test("TC-j12-32 settings defaults and choices survive a restart", async () => {
  const { mkdirSync, symlinkSync } = await import("node:fs");
  const { AGENT_PROFILES } = await import("../test-helpers/agent-profiles.ts");
  const { FAKE_CODEX_PATH, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const dataDir = dir();
  const bin = join(dataDir, "bin");
  mkdirSync(bin);
  symlinkSync(FAKE_CODEX_PATH, join(bin, "codex"));
  writeFakeCodexScript(dataDir, { profile: AGENT_PROFILES.codex, signedIn: true });
  const path = join(dataDir, "store.sqlite");
  const store = await openSqliteStore(path);
  const make = (s: Store) =>
    createRunnerService({
      store: s,
      dataDir,
      mode: "demo",
      env: { HOME: dataDir, PATH: `${bin}:${process.env.PATH}` },
      agents: { extraDirs: [], codexPath: join(bin, "codex") },
      now: fixed,
      languages: ["en", "id"],
    });
  const first = make(store);
  await first.start().settled;
  expect(await first.call("settings.get", {})).toMatchObject({
    language: "en",
    agentPermission: "unset",
    mainAgent: null,
    busyFallback: false,
    spendingLimit: 10,
  });
  const patch = {
    language: "id",
    agentPermission: "on",
    mainAgent: { agent: "codex", model: "gpt-6.1-terra" },
    busyFallback: true,
    spendingLimit: 40,
  };
  const updated = await first.call("settings.update", { patch });
  first.stop();
  store.close();
  const reopened = await openSqliteStore(path);
  const second = make(reopened);
  services.push({ service: second, store: reopened });
  await second.start().settled;
  expect(await second.call("settings.get", {})).toEqual(updated);
});

test("TC-j28-40 background is rejected without changes or audit", async () => {
  const { service, store } = await setup();
  const before = await service.call("settings.get", {});
  expect(before).not.toHaveProperty("background");
  const audit = store.listAudit().filter((row) => row.kind === "setting_changed");
  await expect(
    service.call("settings.update", { patch: { background: { keepRunning: false, openAtLogin: false } } }),
  ).rejects.toMatchObject({ code: "invalid_input" });
  expect(await service.call("settings.get", {})).toEqual(before);
  expect(store.listAudit().filter((row) => row.kind === "setting_changed")).toEqual(audit);
});

test("settings updates validate limits, round cents and audit changed keys", async () => {
  const { service, store } = await setup();
  for (const value of [10, 5, 10.001])
    await expect(service.call("settings.update", { patch: { spendingLimit: value } })).rejects.toMatchObject({
      code: "invalid_input",
      reason: "limit_not_above",
    });
  await expect(service.call("settings.update", { patch: { spendingLimit: 10001 } })).rejects.toMatchObject({
    code: "invalid_input",
  });
  expect(
    await service.call("settings.update", { patch: { spendingLimit: 25.004, agentPermission: "on" } }),
  ).toMatchObject({
    spendingLimit: 25,
    spending: { month: "2026-11", spentUsd: 0, limitUsd: 25, state: "ok", allOnPlans: false },
  });
  expect(
    store.listAudit().filter((row) => ["setting_changed", "permission_changed"].includes(row.kind)),
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "setting_changed",
        detail: expect.objectContaining({ key: "spendingLimit", from: 10, to: 25 }),
      }),
      expect.objectContaining({
        kind: "permission_changed",
        detail: expect.objectContaining({
          from: "unset",
          to: "on",
          source: "window",
        }),
      }),
    ]),
  );
});

test("TC-j12-17 B-22.T23 a new chat uses a chat-capable agent while an open chat and running run keep theirs", async () => {
  const { mkdirSync, symlinkSync } = await import("node:fs");
  const { AGENT_PROFILES } = await import("../test-helpers/agent-profiles.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { FAKE_CLAUDE_PATH, writeFakeScript } = await import("../test-helpers/fake-claude-script.ts");
  const { FAKE_CODEX_PATH, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");

  const dataDir = dir();
  const bin = join(dataDir, "bin");
  mkdirSync(bin);
  symlinkSync(FAKE_CLAUDE_PATH, join(bin, "claude"));
  symlinkSync(FAKE_CODEX_PATH, join(bin, "codex"));
  writeFakeScript(dataDir, {});
  writeFakeCodexScript(dataDir, { profile: AGENT_PROFILES.codex, signedIn: true });
  const store = await openSqliteStore(":memory:");
  let n = 0;
  const service = createRunnerService({
    store,
    dataDir,
    mode: "demo",
    env: { HOME: dataDir, PATH: `${bin}:${process.env.PATH}` },
    now: fixed,
    agents: { extraDirs: [], claudePath: join(bin, "claude"), codexPath: join(bin, "codex") },
    newId: (prefix) => `${prefix}-${String(++n).padStart(12, "0")}`,
  });
  services.push({ service, store });
  await service.start().settled;
  await service.call("settings.update", {
    patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
  });

  const a = (await service.call("chats.create", {})) as { chatId: string };
  store.putMessage({
    id: "msg-000000000001",
    chatId: a.chatId,
    seq: 1,
    at: fixed().toISOString(),
    role: "person",
    kind: "text",
    outside: false,
    text: "Start run",
  });
  const { manifest, hash } = seedSampleFlow(store, "example.fill-timesheet");
  const runId = "run-000000000001";
  store.createRun({
    id: runId,
    flowId: manifest.id,
    flowHash: hash,
    flowVersion: manifest.version,
    state: "running",
    project: dataDir,
    inputs: {},
    params: {},
    requirements: [],
    startedAt: fixed().toISOString(),
    agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "chat" },
    start: { source: "chat", chatId: a.chatId },
  });

  await service.call("settings.update", {
    patch: { mainAgent: { agent: "codex", model: "gpt-6.1-sol" } },
  });
  const b = (await service.call("chats.create", {})) as { chatId: string };

  expect(await service.call("chats.get", { chatId: a.chatId })).toMatchObject({
    chat: { id: a.chatId, agent: "claude-code", model: "claude-sonnet-5-5" },
  });
  expect(await service.call("chats.get", { chatId: b.chatId })).toMatchObject({
    chat: { id: b.chatId, agent: "claude-code", model: "claude-sonnet-5-5" },
    messages: [
      {
        line: {
          key: "chat.mainAgentNotReady",
          params: { main: "codex", agent: "claude-code", reason: "flows_only" },
        },
      },
    ],
  });
  expect(await service.call("runs.status", { runId })).toMatchObject({
    agent: "claude-code",
    model: "claude-sonnet-5-5",
  });
});

test("TC-j12-10 both permission changes are on the record with source window", async () => {
  const { service } = await setup();
  await service.call("settings.update", { patch: { agentPermission: "on" } }, "window");
  await service.call("settings.update", { patch: { agentPermission: "off" } }, "window");
  await expect(
    service.call("settings.update", { patch: { agentPermission: "on" } }, "tool"),
  ).rejects.toMatchObject({
    code: "not_allowed",
    reason: "caller_not_allowed",
  });
  expect(await service.call("settings.get", {})).toMatchObject({ agentPermission: "off" });
  const audit = (await service.call("audit.list", {})) as Array<{
    kind: string;
    detail: Record<string, unknown>;
  }>;
  expect(audit.filter((row) => row.kind === "permission_changed").map((row) => row.detail)).toEqual([
    { from: "unset", to: "on", source: "window" },
    { from: "on", to: "off", source: "window" },
  ]);
  expect(audit.filter((row) => row.kind === "caller_refused").map((row) => row.detail)).toContainEqual({
    operation: "settings.update",
    caller: "tool",
  });
});

test("TC-ENG-24 kept operations enforce the current hash and person-only access", async () => {
  const { service, store } = await setup("live");
  const hash = `sha256:${"1".repeat(64)}`;
  const flow = triggerFlow("local.kept", [{ kind: "schedule", every: "1h" }]);
  flow.requirements = [Requirement.parse({ id: "account", type: "mcp_server", tools: ["read"] })];
  service.engine.registerFlow(flow, hash);
  expect(await service.call("readiness.check", { flowId: flow.id })).toMatchObject({
    items: [{ requirementId: "account", guide: { steps: expect.any(Array) } }],
  });
  await expect(
    service.call("readiness.install", { flowId: flow.id, requirementId: "account" }),
  ).rejects.toMatchObject({ code: "unavailable" });
  expect(await service.call("triggers.list", { flowId: flow.id })).toMatchObject([
    { index: 0, kind: "schedule" },
  ]);
  const input = { flowId: flow.id, index: 0, enabled: true, hash };
  await expect(service.call("triggers.setEnabled", input, "tool")).rejects.toMatchObject({
    code: "not_allowed",
    reason: "caller_not_allowed",
  });
  await expect(
    service.call("triggers.setEnabled", { ...input, hash: `sha256:${"2".repeat(64)}` }),
  ).rejects.toMatchObject({ code: "conflict", reason: "hash_mismatch" });
  expect(store.listRuns()).toHaveLength(0);
});

test("TC-j22-23 Save rolls back every named store write", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { createFakeBrain } = await import("../test-helpers/fake-brain.ts");
  const { storeFaults } = await import("../test-helpers/store-faults.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  for (const table of [
    "flows",
    "flow_heads",
    "confirmations",
    "standing_rules",
    "schedules",
    "drafts",
    "messages",
    "audit_log",
  ]) {
    const fault = storeFaults();
    const brain = createFakeBrain([
      {
        answer: {
          intent: "make_flow",
          language: "en",
          reply: "Draft",
          draft: {
            name: "Fault flow",
            summary: "Fault test",
            steps: ["Label"],
            inputs: [],
            result: { kind: "chat" },
            schedule: { type: "weekly", day: "fri", time: "17:00", whenItsTime: "ask" },
            touches: [
              {
                id: "label",
                sentence: "Label Boss",
                tool: "mcp__claude_ai_Gmail__label_thread",
                place: "gmail:Boss",
              },
            ],
          },
        },
      },
    ]);
    const h = await createServiceHarness(dirname(tempPath()), { brain, afterWrite: fault.afterWrite });
    try {
      h.store.putSetting("agentPermission", "on");
      h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
      h.store.putHarnessState({
        id: "claude-code",
        state: "ready",
        stateAt: h.clock.now().toISOString(),
        billing: "plan",
      });
      const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
      await h.call("chats.send", { chatId, text: "make a flow for Boss" });
      await vi.waitFor(() => expect(h.store.listDrafts(chatId)).toHaveLength(1), WAIT);
      const draft = h.store.listDrafts(chatId)[0];
      if (!draft) throw new Error("Missing draft");
      expect(draft.lists.onItsOwn).toEqual(["label"]);
      fault.failAfter(table);
      await expect(
        h.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" }),
      ).rejects.toMatchObject({ code: "unavailable", reason: "internal_error" });
      fault.clear();
      expect(h.store.listFlowHeads()).toEqual([]);
      expect(h.store.getFlow("local.fault-flow")).toBeUndefined();
      expect(h.store.getConfirmation("local.fault-flow")).toBeUndefined();
      expect(h.store.listRules()).toEqual([]);
      expect(h.store.listSchedules()).toEqual([]);
      expect(h.store.listAudit().filter((row) => row.kind === "flow_saved")).toEqual([]);
      expect(h.store.getDraft(draft.id)?.state).toBe("drafted");
      expect(h.store.getMessage(draft.messageId)?.card?.state).toBe("open");
      await h.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" });
      expect(h.store.listFlowHeads()).toHaveLength(1);
    } finally {
      await h.close();
    }
  }
});

test("TC-SR2-19 retired operations refuse before parsing or writing", async () => {
  const { service, store } = await setup();
  const rows = [
    ["flows.build", { description: "x" }],
    ["flows.update", { flowId: "x", instruction: "x" }],
    ["flows.run", { flowId: "x" }],
    ["flows.run", { description: "x" }],
    ["flows.capabilities", { flowId: "x" }],
    ["flows.allowCapabilities", { flowId: "x", hash: "x" }],
    ["flows.withdrawCapabilities", { flowId: "x" }],
    ["harnesses.list", {}],
    ["harnesses.rescan", {}],
    ["harnesses.setConsent", { harnessId: "claude-code", consent: "given" }],
    ["queue.list", {}],
    ["queue.move", { runId: "x", position: 0 }],
    ["usage.summary", {}],
  ] as const;
  const source = readFileSync(new URL("./handlers.ts", import.meta.url), "utf8");
  const handlers = source.slice(
    source.indexOf("export function createHandlers("),
    source.indexOf("export function createKeptHandlers("),
  );
  for (const [name] of rows) {
    const entry = operations[name];
    expect(entry).toMatchObject({
      retired: true,
      errors: ["unavailable"],
      reasons: ["retired"],
      mcp: "no",
      phone: "no",
    });
    expect(handlers).not.toContain(`"${name}":`);
  }
  const tables = [
    "capability_consents",
    "consent_pins",
    "grants",
    "confirmations",
    "call_grants",
    "standing_rules",
    "settings",
    "runs",
    "chats",
    "approvals",
    "audit_log",
  ];
  const snapshot = () =>
    Object.fromEntries(tables.map((table) => [table, store.searchRows(`SELECT * FROM ${table}`)]));
  const before = snapshot();
  const writes = vi.spyOn(store, "transaction");
  for (const [name, input] of rows) {
    for (const value of [input, {}, { invalid: true }])
      await expect(service.call(name, value)).rejects.toMatchObject({
        code: "unavailable",
        reason: "retired",
      });
  }
  expect(writes).not.toHaveBeenCalled();
  expect(snapshot()).toEqual(before);
  expect(store.listFlows()).toHaveLength(1);
});

test("TC-j12-38 permission off refuses resume without changing the run", async () => {
  const { service, store } = await setup();
  const started = await run(service, store);
  await pending(service, "ask");
  for (const state of ["interrupted", "blocked", "needs_login"] as const) {
    store.updateRun(started.id, { state });
    store.putSetting("agentPermission", "off");
    await expect(service.call("runs.resume", { runId: started.id })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    expect(store.getRun(started.id)?.state).toBe(state);
  }
  store.updateRun(started.id, { state: "blocked", cause: { code: "stuck_repeating" } });
  await expect(service.call("runs.resume", { runId: started.id })).rejects.toMatchObject({
    code: "not_allowed",
    reason: "permission_off",
  });
  expect(store.getRun(started.id)).toMatchObject({ state: "blocked", cause: { code: "stuck_repeating" } });
});

test("TC-ENG-06 resume refuses a deleted flow without changing the run", async () => {
  const { service, store } = await setup();
  const started = await run(service, store);
  await pending(service, "ask");
  store.updateRun(started.id, { state: "interrupted" });
  const flow = store.getFlow(started.flowId, started.flowHash);
  if (!flow) throw new Error("Missing flow");
  store.putFlowHead({
    id: flow.id,
    name: "Test",
    summary: "Test",
    headHash: flow.hash,
    createdAt: flow.registeredAt,
    updatedAt: flow.registeredAt,
    origin: { kind: "import" },
    deletedAt: fixed().toISOString(),
  });
  const before = store.getRun(started.id);
  await expect(service.call("runs.resume", { runId: started.id })).rejects.toMatchObject({
    code: "not_allowed",
    reason: "flow_deleted",
  });
  expect(store.getRun(started.id)).toEqual(before);
});

test.each([
  ["TC-j12-18", "example.weekly-supplier-report", "flows", "gpt-6.1-sol", "ok"],
  ["TC-j20-54", "example.build-apk", "chat", "gpt-6.1-terra", "ok"],
  ["TC-AGT-24", "example.build-apk", "flows", "gpt-6.1-sol", "ok"],
  ["TC-j31-22", "example.build-apk", "flows", "gpt-6.1-sol", "quota"],
  ["TC-AGT-23", "example.build-apk", "flows", "gpt-6.1-terra", "missing_thread"],
] as const)(
  "%s runs a local flow with the recorded Codex model",
  async (_id, flowId, source, model, reply) => {
    const { AGENT_CATALOG } = await import("../agents/catalog.ts");
    const { AGENT_PROFILES } = await import("../test-helpers/agent-profiles.ts");
    const { codexResult, threadStarted, FAKE_CODEX_PATH, readFakeCodexCalls, writeFakeCodexScript } =
      await import("../test-helpers/fake-codex-script.ts");
    const { flowWithRules } = await import("../test-helpers/builders.ts");
    const dataDir = dir();
    const store = await openSqliteStore(":memory:");
    const service = createRunnerService({
      store,
      dataDir,
      mode: source === "flows" ? "live" : "demo",
      now: fixed,
      keepAwake: () => {},
      env: { HOME: dataDir, PATH: process.env.PATH },
      agents: {
        extraDirs: [],
        codexPath: FAKE_CODEX_PATH,
        claudePath: join(dataDir, "missing"),
        catalog: AGENT_CATALOG.map((entry) =>
          entry.id === "codex" ? { ...entry, toolFreeChat: true } : entry,
        ),
      },
    });
    services.push({ service, store });
    writeFakeCodexScript(dataDir, {
      profile: AGENT_PROFILES.codex,
      events: [
        reply === "missing_thread" ? { type: "turn.started" } : threadStarted,
        ...(reply === "quota"
          ? [{ type: "turn.failed", error: { message: "Reached usage limit." } }]
          : codexResult("done")),
      ],
    });
    await service.start().settled;
    const write = {
      id: "write",
      sentence: "Write build output",
      effect: "local_write",
      rule: "runs_alone",
      covers: ["Write"],
      place: { kind: "folder", value: "build", label: "Build" },
    } satisfies import("@flowdriven/sdk").Touch;
    const { hash } = flowWithRules(store, [write], {
      id: flowId,
      requirements: [{ id: "build", type: "path", ref: "build", access: "read_write" }],
      steps: [{ id: "build", do: "worker", instructions: "Build the local project", uses: ["build"] }],
    });
    store.confirmFlow({
      confirmation: {
        flowId,
        hash,
        at: fixed().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [write.id],
        pins: { skills: {}, folders: {} },
      },
      rules: [
        {
          flowId,
          touchId: write.id,
          effect: write.effect,
          createdAt: fixed().toISOString(),
          confirmationHash: hash,
          place: {
            ...write.place,
            value: join(dataDir, source === "flows" ? "project" : "demo-project", "build"),
          },
        },
      ],
    });
    await service.call("settings.update", {
      patch: { agentPermission: "on", mainAgent: { agent: "codex", model } },
    });
    const chat =
      source === "chat" ? ((await service.call("chats.create", {})) as { chatId: string }) : undefined;
    const beginStart = vi.spyOn(service.engine, "beginStart");
    const started = service.starts.request(flowId, source, { chatId: chat?.chatId });
    expect(started.outcome).toBe("started");
    await beginStart.mock.results[0]?.value.settled;
    expect(store.listRuns({ flowId })[0]?.state).toBe(reply === "ok" ? "done" : "blocked");
    if (reply === "missing_thread")
      expect(store.listRuns({ flowId })[0]?.cause).toEqual({
        code: "limits_not_applied",
        params: { agent: "Codex" },
      });
    expect(store.listRuns({ flowId })[0]?.agent).toMatchObject({ agent: "codex", model });
    const calls = readFakeCodexCalls(dataDir).filter((call) => call.args[0] === "exec");
    expect(calls).toHaveLength(1);
    const argv = calls[0]?.args ?? [];
    expect(argv.slice(argv.indexOf("-m"), argv.indexOf("-m") + 2)).toEqual(["-m", model]);
    expect(argv.slice(argv.indexOf("-s"), argv.indexOf("-s") + 2)).toEqual(["-s", "workspace-write"]);
  },
);
