import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test } from "vitest";
import { createClaudeAdapter } from "./claude/adapter.ts";
import { createPageCounter } from "./claude/pages.ts";
import { createEngine } from "./engine.ts";
import { routeRequirement } from "./router/route.ts";
import { createNotifier, observeStore } from "./service/notify-wiring.ts";
import { createRunHandlers } from "./service/runs.ts";
import type { Store } from "./storage.ts";
import { pendingDecision } from "./test-helpers/builders.ts";
import { setup } from "./test-helpers/engine.ts";
import {
  FAKE_CLAUDE_PATH,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "./test-helpers/fake-claude-script.ts";

const stores: Store[] = [];
const folders: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

test("TC-j25-11 resume never fills in a password or passes a challenge", { timeout: 20000 }, async () => {
  const address = "https://jobs.example.test/~123";
  const prefix = "mcp__claude-in-chrome__";
  const actions = [
    { do: "tool" as const, id: "context", name: `${prefix}tabs_context_mcp`, input: { createIfEmpty: true } },
    { do: "tool" as const, id: "navigate", name: `${prefix}navigate`, input: { tabId: 1001, url: address } },
    { do: "tool" as const, id: "read", name: `${prefix}get_page_text`, input: { tabId: 1001 } },
    { do: "tool" as const, id: "close", name: `${prefix}tabs_close_mcp`, input: { tabId: 1001 } },
    { do: "result" as const, result: "done" },
  ];
  const script = (text: string) => ({
    chrome: true,
    pages: { [address]: { title: text, text } },
    plays: [{ when: "", actions }],
  });
  const home = makeFakeHome(script("Just a moment..."));
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-login-")));
  folders.push(home, root);
  const flow = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.web-login",
    name: "Web login",
    kind: "build",
    requirements: [
      {
        id: "web",
        type: "web",
        mode: "read",
        session: "own",
        url_patterns: ["https://jobs.example.test/~{id:[0-9]{1,10}}"],
        rate: { per_run: 4, per_day: 10 },
      },
    ],
    steps: [
      {
        id: "read",
        do: "worker",
        instructions: "Read the job page",
        uses: ["web"],
        checks: [{ type: "contains", pattern: "done" }],
      },
    ],
  });
  if (!flow.ok) throw new Error(JSON.stringify(flow.issues));
  const c = await setup(flow.manifest, {});
  stores.push(c.store);
  let next = 0;
  const harness = createClaudeAdapter({
    pages: createPageCounter({ store: c.store, dayOf: () => "2026-11-11", now: c.clock.now }),
    claudePath: () => FAKE_CLAUDE_PATH,
    env: () => ({ HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir() }),
    controlRoot: join(root, "control"),
    audit: (kind, runId, detail) =>
      c.store.appendAudit({ at: c.clock.now().toISOString(), kind, runId, detail }),
    newId: (p) => `${p}-${++next}`,
  });
  const engine = createEngine({
    store: c.store,
    harness,
    now: c.clock.now,
    siteCheck: () => "signed_in",
    routeOf: (requirements) =>
      requirements.flatMap((req) => {
        const route = routeRequirement(req, { hooks: true, chrome: true });
        return route ? [route] : [];
      }),
  });
  const run = await engine.startRun(flow.manifest.id, { project: root });
  expect(
    run,
    JSON.stringify({ cause: run.cause, blockedReason: run.blockedReason, audit: c.store.listAudit(run.id) }),
  ).toMatchObject({ state: "needs_login" });
  writeFakeScript(home, script("Job details"));
  expect((await engine.resumeRun(run.id)).state).toBe("done");
  const calls = readFakeCalls(home);
  const tools = calls.filter((call) => call.kind === "tool");
  expect(tools.length).toBeGreaterThan(0);
  for (const call of tools)
    expect([
      `${prefix}tabs_context_mcp`,
      `${prefix}tabs_create_mcp`,
      `${prefix}navigate`,
      `${prefix}get_page_text`,
      `${prefix}tabs_close_mcp`,
    ]).toContain(call.name);
  expect(JSON.stringify(calls).toLowerCase()).not.toContain("password");
});
const parsed = parseManifest({
  format: "flowdriven-flow/1.1",
  id: "local.login",
  name: "Login",
  kind: "build",
  steps: ["a", "b"].map((id) => ({
    id,
    do: "worker",
    instructions: "Work",
    checks: [{ type: "contains", pattern: "ok" }],
  })),
});
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
for (const [id, site, cause] of [
  ["TC-ENG-02", undefined, { code: "agent_signed_out", params: { agent: "claude-code" } }],
  ["TC-ENG-04", "timesheet.example.com", { code: "site_sign_in", params: { site: "timesheet.example.com" } }],
] as const) {
  test(`${id} auth exit waits for sign-in`, async () => {
    const c = await setup(parsed.manifest, {
      steps: {
        a: { text: "ok" },
        b: { exit: "auth", text: "untrusted agent text", ...(site ? { site } : {}) },
      },
    });
    stores.push(c.store);
    const notices: unknown[] = [];
    const notifier = createNotifier({
      store: c.store,
      now: c.clock.now,
      send: (notice) => notices.push(notice),
    });
    const engine = createEngine({
      store: observeStore(c.store, notifier),
      harness: c.harness,
      now: c.clock.now,
    });
    const run = await engine.startRun(parsed.manifest.id, { project: "/tmp" });
    expect(run).toMatchObject({ state: "needs_login", cause, needsLoginSince: "2026-11-11T09:00:00.000Z" });
    expect(run.blockedReason).toBe("The harness needs you to sign in.");
    expect(c.store.getStep(run.id, "a")?.state).toBe("passed");
    expect(c.store.getStep(run.id, "b")?.state).toBe("failed");
    expect(c.store.listAudit(run.id)).toContainEqual(
      expect.objectContaining({
        kind: "run_blocked",
        detail: { runId: run.id, state: "needs_login", cause },
      }),
    );
    expect(notices).toContainEqual(
      expect.objectContaining({ kind: "run_blocked", target: { screen: "run", runId: run.id } }),
    );
  });
}

test("TC-ENG-03 sign-in wait becomes blocked after twelve hours", async () => {
  const c = await setup(parsed.manifest, { steps: { a: { text: "ok" }, b: { exit: "auth" } } });
  stores.push(c.store);
  const run = await c.engine.startRun(parsed.manifest.id, { project: "/tmp" });
  c.clock.advance(12 * 60 * 60 * 1000 - 1000);
  const notices: unknown[] = [];
  const notifier = createNotifier({
    store: c.store,
    now: c.clock.now,
    send: (notice) => notices.push(notice),
  });
  const restarted = createEngine({
    store: observeStore(c.store, notifier),
    harness: c.harness,
    now: c.clock.now,
  });
  expect(c.store.getRun(run.id)?.needsLoginSince).toBe(run.needsLoginSince);
  await restarted.sweepExpired();
  expect(c.store.getRun(run.id)?.state).toBe("needs_login");
  c.clock.advance(1000);
  await restarted.sweepExpired();
  expect(c.store.getRun(run.id)).toMatchObject({ state: "blocked", cause: { code: "agent_signed_out" } });
  expect(c.store.listAudit(run.id).filter((entry) => entry.kind === "run_blocked")).toHaveLength(2);
  expect(
    notices.filter(
      (notice) =>
        typeof notice === "object" && notice !== null && "kind" in notice && notice.kind === "run_blocked",
    ),
  ).toHaveLength(1);
});

test("TC-j25-12 site sign-in wait becomes blocked once after twelve hours", async () => {
  const c = await setup(parsed.manifest, {
    steps: { a: { text: "ok" }, b: { exit: "auth", site: "Example Job Site" } },
  });
  stores.push(c.store);
  const run = await c.engine.startRun(parsed.manifest.id, { project: "/tmp" });
  const pending = pendingDecision(c.store, {
    id: "other",
    createdAt: run.startedAt,
    kind: "risky_action",
    effect: "send",
  });
  c.clock.advance(12 * 60 * 60 * 1000 - 60 * 1000);
  await c.engine.sweepExpired();
  expect(c.store.getRun(run.id)?.state).toBe("needs_login");
  c.clock.advance(60 * 1000);
  await c.engine.sweepExpired();
  const cause = { code: "site_sign_in", params: { site: "Example Job Site" } };
  expect(c.store.getRun(run.id)).toMatchObject({ state: "blocked", cause });
  await c.engine.sweepExpired();
  expect(c.store.listAudit(run.id).filter((entry) => entry.kind === "run_blocked")).toEqual([
    expect.objectContaining({ detail: { runId: run.id, state: "needs_login", cause } }),
    expect.objectContaining({ detail: { runId: run.id, state: "blocked", cause } }),
  ]);
  c.clock.advance(13 * 60 * 60 * 1000);
  await c.engine.sweepExpired();
  expect(c.store.getRun(run.id)?.state).toBe("blocked");
  expect(c.store.getApproval(pending.id)?.state).toBe("pending");
  expect(c.store.getRun(pending.runId)?.state).toBe("waiting_approval");
});

test("TC-ENG-05 still signed out does not reset or start a step", async () => {
  const c = await setup(parsed.manifest, { steps: { a: { text: "ok" }, b: { exit: "auth" } } });
  stores.push(c.store);
  const engine = createEngine({
    ...{
      store: c.store,
      harness: c.harness,
      now: c.clock.now,
      agentCheck: async () => "signed_out" as const,
    },
  });
  const run = await engine.startRun(parsed.manifest.id, { project: "/tmp" });
  const before = c.store.getStep(run.id, "b");
  for (let i = 0; i < 2; i++) {
    const begun = engine.beginResume(run.id);
    expect(await begun.ready).toMatchObject({
      outcome: "still_stuck",
      run: { state: "needs_login", cause: run.cause },
    });
    await begun.settled;
  }
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["a", "b"]);
  expect(c.store.getStep(run.id, "b")).toEqual(before);
  expect(c.store.getRun(run.id)).toMatchObject({ state: "needs_login", cause: run.cause });
  expect(c.store.listAudit(run.id).filter((entry) => entry.kind === "run_resumed")).toHaveLength(2);
});

test("TC-ENG-05 a stopped run cannot resume while an agent status check is pending", async () => {
  const c = await setup(parsed.manifest, { steps: { a: { text: "ok" }, b: { exit: "auth" } } });
  stores.push(c.store);
  let finish: (status: "signed_out") => void = () => {};
  const engine = createEngine({
    store: c.store,
    harness: c.harness,
    now: c.clock.now,
    agentCheck: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const run = await engine.startRun(parsed.manifest.id, { project: "/tmp" });
  const retry = engine.beginResume(run.id);
  c.store.updateRun(run.id, { state: "stopped" });
  finish("signed_out");
  await expect(retry.ready).rejects.toMatchObject({ code: "not_allowed", reason: "not_resumable" });
  await expect(retry.settled).rejects.toMatchObject({ code: "not_allowed", reason: "not_resumable" });
  expect(c.store.getRun(run.id)?.state).toBe("stopped");
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["a", "b"]);
});

test("TC-j25-10 a renewed site sign-in wait runs only once per retry", async () => {
  const c = await setup(parsed.manifest, {
    steps: { a: { text: "ok" }, b: { exit: "auth", site: "Example Job Site" } },
  });
  stores.push(c.store);
  const engine = createEngine({
    ...{ store: c.store, harness: c.harness, now: c.clock.now, siteCheck: () => "signed_in" as const },
  });
  const run = await engine.startRun(parsed.manifest.id, { project: "/tmp" });
  await engine.resumeRun(run.id);
  c.clock.advance(60 * 60 * 1000);
  await engine.sweepExpired();
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["a", "b", "b"]);
  expect(c.store.getRun(run.id)).toMatchObject({ state: "needs_login", cause: run.cause });
  expect(c.store.listAudit(run.id).filter((entry) => entry.kind === "run_resumed")).toHaveLength(1);
});

test("TC-j25-09 TC-ENG-06 resumes at the stopped step and records the outcome", async () => {
  const c = await setup(parsed.manifest, {
    steps: { a: { text: "ok" }, b: [{ exit: "auth", site: "Example Job Site" }, { text: "ok" }] },
  });
  stores.push(c.store);
  const engine = createEngine({
    ...{ store: c.store, harness: c.harness, now: c.clock.now, siteCheck: () => "signed_in" as const },
  });
  const run = await engine.startRun(parsed.manifest.id, { project: "/tmp" });
  const result = await engine.resumeRun(run.id);
  expect(result).toMatchObject({ state: "done", flowHash: run.flowHash, agent: run.agent });
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["a", "b", "b"]);
  expect(c.store.listAudit(run.id).filter((entry) => entry.kind === "run_resumed")).toEqual([
    expect.objectContaining({ detail: expect.objectContaining({ outcome: "resumed" }) }),
  ]);
  await expect(engine.resumeRun(run.id)).rejects.toMatchObject({
    code: "not_allowed",
    reason: "not_resumable",
  });
});

test("TC-j25-13 missing requirement remains blocked until it is ready", async () => {
  let ready = true;
  const c = await setup(
    parsed.manifest,
    { steps: { a: { text: "ok" }, b: { text: "ok" } } },
    {
      readiness: () => ({ ready, reason: "Supplier reports folder is missing." }),
    },
  );
  stores.push(c.store);
  const run = await c.engine.startRun(parsed.manifest.id, { project: "/tmp" });
  c.store.updateRun(run.id, { state: "blocked", cause: { code: "requirement_missing" } });
  ready = false;
  const before = c.harness.calls.length;
  const result = await c.engine.resumeRun(run.id);
  expect(result).toMatchObject({ state: "blocked", cause: { code: "requirement_missing" } });
  expect(c.harness.calls).toHaveLength(before);
  expect(c.store.listAudit(run.id)).toContainEqual(
    expect.objectContaining({
      kind: "run_resumed",
      detail: expect.objectContaining({ outcome: "still_stuck" }),
    }),
  );
  const again = c.engine.beginResume(run.id);
  expect(await again.ready).toMatchObject({
    outcome: "still_stuck",
    run: { state: "blocked", cause: { code: "requirement_missing" } },
  });
  expect(c.harness.calls).toHaveLength(before);
  ready = true;
  expect((await c.engine.resumeRun(run.id)).state).toBe("done");
});

test("TC-j25-42 a pending decision does not expire after 25 hours", async () => {
  const flow = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.decision",
    name: "Decision",
    kind: "build",
    steps: [{ id: "a", do: "worker", instructions: "Work", checks: [{ type: "user" }] }],
  });
  if (!flow.ok) throw new Error(JSON.stringify(flow.issues));
  const c = await setup(flow.manifest, { steps: { a: { text: "ok" } } });
  stores.push(c.store);
  const run = await c.engine.startRun(flow.manifest.id, { project: "/tmp" });
  const approvals = c.store.listApprovals({ runId: run.id, state: "pending" });
  expect(approvals).toHaveLength(1);
  c.clock.advance(25 * 60 * 60 * 1000);
  await c.engine.sweepExpired();
  expect(c.store.getRun(run.id)?.state).toBe("waiting_approval");
  expect(c.store.listApprovals({ runId: run.id, state: "pending" })).toHaveLength(1);
});

test("TC-j25-09 read count and state history survive sign-in", async () => {
  const flow = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.job-review",
    name: "Job review",
    kind: "build",
    steps: ["collect", "read", "rank"].map((id) => ({
      id,
      do: "worker",
      instructions: "Work",
      checks: [{ type: "contains", pattern: "ok" }],
    })),
  });
  if (!flow.ok) throw new Error(JSON.stringify(flow.issues));
  let reads = 0;
  let store: Store;
  const c = await setup(flow.manifest, {
    steps: {
      collect: { text: "ok" },
      read: (request) => {
        if (++reads === 1) return { exit: "auth", site: "Example Job Site" };
        for (let i = 0; i < 4; i++)
          store.appendAudit({
            at: "2026-11-11T09:00:00.000Z",
            kind: "page_read",
            runId: request.runId,
            detail: { stepId: "read", itemKey: "" },
          });
        return { exit: "ok", text: "ok" };
      },
      rank: { text: "ok" },
    },
  });
  store = c.store;
  stores.push(store);
  const states: string[] = [];
  const engine = createEngine({
    store: observeStore(store, {
      onApproval: () => {},
      onRunState: (_id, state) => states.push(state),
      onWeekly: () => {},
    }),
    harness: c.harness,
    now: c.clock.now,
    siteCheck: () => "signed_in",
  });
  const run = await engine.startRun(flow.manifest.id, { project: "/tmp" });
  const result = await engine.resumeRun(run.id);
  await Promise.resolve();
  const transitions = states.slice(states.indexOf("needs_login")).filter((state) => state !== "checking");
  expect(transitions.filter((state, index) => index === 0 || state !== transitions[index - 1])).toEqual([
    "needs_login",
    "running",
    "done",
  ]);
  expect(result.state).toBe("done");
  expect(c.harness.calls.map((call) => call.stepId)).toEqual(["collect", "read", "read", "rank"]);
  expect(createRunHandlers(store, engine, () => "scripted").status({ runId: run.id }).steps).toContainEqual(
    expect.objectContaining({ stepId: "read", pagesRead: 4 }),
  );
  expect(store.listAudit(run.id).filter((entry) => entry.kind === "run_resumed")).toEqual([
    expect.objectContaining({ detail: expect.objectContaining({ outcome: "resumed" }) }),
  ]);
});
