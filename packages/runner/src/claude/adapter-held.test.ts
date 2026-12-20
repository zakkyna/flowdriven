import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseManifest, Requirement, type Value } from "@flowdriven/sdk";
import { afterEach, expect, test, vi } from "vitest";
import { CONNECTORS } from "../connectors/catalog.ts";
import { callGrant, createGrantBook, digestCall, pickGrant } from "../connectors/grants.ts";
import { createEngine } from "../engine.ts";
import type { StepRequest } from "../harness.ts";
import { routeRequirement } from "../router/route.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { CallGrant, Store } from "../storage.ts";
import { setup as setupEngine } from "../test-helpers/engine.ts";
import {
  FAKE_CLAUDE_PATH,
  type FakeAction,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import { legacyGrant } from "../test-helpers/policy-fixture.ts";
import { createClaudeAdapter } from "./adapter.ts";
import { CONNECTOR_DENY } from "./connector.ts";
import { runClaude } from "./run.ts";

const entry = CONNECTORS.at(0);
if (!entry) throw new Error("Missing connector");
const gmail = entry;
const riskyActions = {
  send_message: "send",
  reply: "send",
  forward: "send",
  trash_thread: "delete",
  trash_message: "delete",
  delete_draft: "delete",
  delete_label: "delete",
};
const fact = {
  name: gmail.name,
  url: gmail.url,
  id: `mcpsrv_${"a".repeat(24)}`,
  status: "connected" as const,
  tools: [
    ...["search_threads"].map((name) => ({ name, readOnly: true })),
    ...Object.keys(gmail.risky).map((name) => ({ name, readOnly: false })),
  ],
};
const requirement = Requirement.parse({
  id: "gmail",
  type: "mcp_server",
  ref: "connector:gmail",
  tools: ["search_threads", ...Object.keys(gmail.risky)],
});
const route = routeRequirement(requirement, { hooks: true, chrome: false, connectors: [fact] });
if (!route?.routed) throw new Error("Missing route");
const routed = route;
const roots: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tool = (
  id: string,
  name = "delete_draft",
  input: Record<string, unknown> = { id: "d1" },
): Extract<FakeAction, { do: "tool" }> => ({ do: "tool", id, name: gmail.prefix + name, input });
const done: FakeAction = { do: "result", result: "done" };
async function setup(actions: FakeAction[], withGrants = true, confirmed = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven- ")));
  roots.push(root);
  const connectors = { [gmail.name]: { url: fact.url, id: fact.id, tools: fact.tools } };
  const home = makeFakeHome({ connectors, plays: [{ when: "Held test", actions }] });
  roots.push(home);
  const project = join(root, "project");
  mkdirSync(project);
  const dbPath = join(root, "grants.sqlite");
  const store = await openSqliteStore(dbPath);
  stores.push(store);
  const audits: { kind: string; detail: unknown }[] = [];
  const options = {
    claudePath: () => FAKE_CLAUDE_PATH,
    env: () => ({ HOME: home, PATH: process.env.PATH, USER: "u", TMPDIR: "/tmp", LANG: "C" }),
    controlRoot: join(root, "control"),
    audit: (kind: string, _run: string, detail: unknown) => audits.push({ kind, detail }),
    newId: () => "cc-1",
    newSessionId: () => "session-1",
    rounds: 20,
    exitWaitMs: 30_000,
    connectors: () => [fact],
    ...(withGrants ? { grants: createGrantBook(store) } : {}),
    ...(confirmed
      ? {
          confirmation: () => ({
            confirmation: {
              flowId: "example.email-triage",
              hash: "hash",
              onItsOwn: [],
              touches: [
                ...["search_threads"].map((name) => ({
                  id: `read-${name.replaceAll("_", "-")}`,
                  sentence: "Read",
                  effect: "read" as const,
                  rule: "runs_alone" as const,
                  covers: [`gmail.${name}`],
                })),
                ...Object.entries(gmail.risky).map(([name, effect]) => ({
                  id: name.replaceAll("_", "-"),
                  sentence: "Action",
                  effect: effect as "send" | "delete",
                  rule: "asks_first" as const,
                  covers: [`gmail.${name}`],
                })),
              ],
            },
            rules: [],
            source: "chat",
            earlierNo: false,
          }),
        }
      : {}),
  };
  const request: StepRequest = {
    runId: "r1",
    stepId: "s",
    itemKey: "j1",
    attempt: 1,
    replan: false,
    kind: "worker",
    title: "t",
    instructions: "Held test",
    uses: ["gmail"],
    project,
    requirements: [requirement],
    routes: [routed],
    outputs: [],
    maxDurationMs: 10000,
    signal: new AbortController().signal,
  };
  const script = (next: FakeAction[]) =>
    writeFakeScript(home, { connectors, plays: [{ when: "Held test", actions: next }] });
  return {
    root,
    home,
    dbPath,
    store,
    audits,
    request,
    script,
    options,
    adapter: createClaudeAdapter(options),
  };
}
const timeout = { timeout: 20_000 };
const expectedHold = (name = "delete_draft", input = { id: "d1" }, action = "delete") => ({
  requirementId: "gmail",
  tool: name,
  input,
  digest: digestCall(name, input),
  action,
});
test(
  "a risky tool with no grant is refused with the hold sentence, the worker is stopped, and the step result is exit failed with hold carrying requirementId, tool, input, digest and the action",
  timeout,
  async () => {
    const t = await setup([tool("a"), done]);
    const result = await t.adapter.runStep(t.request);
    expect(result).toMatchObject({
      exit: "failed",
      text: CONNECTOR_DENY.held,
      outputs: {},
      hold: expectedHold(),
    });
    expect(result).not.toHaveProperty("block");
    expect(result).not.toHaveProperty("noRetry");
    expect(readFakeCalls(t.home)).toContainEqual(
      expect.objectContaining({ kind: "tool", id: "a", ran: false }),
    );
  },
);
test(
  "the action is send for send_message, reply and forward, and delete for trash_thread, trash_message, delete_draft and delete_label",
  timeout,
  async () => {
    for (const [name, action] of Object.entries(riskyActions)) {
      const t = await setup([tool("a", name), done]);
      expect(await t.adapter.runStep(t.request)).toMatchObject({
        hold: expectedHold(name, { id: "d1" }, action),
      });
    }
  },
);
test(
  "TC-SR1-27 the adapter returns the exact held call, counts it, and stops later tools",
  timeout,
  async () => {
    const t = await setup([tool("a"), tool("b", "search_threads"), done]);
    const result = await t.adapter.runStep(t.request);
    expect(result.hold).toMatchObject({
      requirementId: "gmail",
      tool: "delete_draft",
      input: { id: "d1" },
      digest: digestCall("delete_draft", { id: "d1" }),
    });
    expect(t.audits).toContainEqual(
      expect.objectContaining({
        kind: "tool_calls",
        detail: expect.objectContaining({ allowed: 0, held: 1, refused: 0 }),
      }),
    );
    expect(readFakeCalls(t.home)).not.toContainEqual(
      expect.objectContaining({ kind: "tool", id: "b", ran: true }),
    );
  },
);
test(
  "the step ends as soon as the refusal reaches the worker: with exitWaitMs 30,000 and a play that pauses after the held call the result is back well before it",
  timeout,
  async () => {
    const t = await setup([done]);
    t.script([tool("a"), { do: "hold", file: join(t.root, "never-created") }]);
    expect(await t.adapter.runStep(t.request)).toMatchObject({ hold: expectedHold() });
  },
);
test(
  "a pick grant releases only the named tool for the item key of the request: another item key, another tool and another run are held",
  timeout,
  async () => {
    const t = await setup([tool("a"), done]);
    t.store.putCallGrant(legacyGrant("r1", "s", "j1", pickGrant("gmail", "delete_draft")));
    expect(await t.adapter.runStep({ ...t.request, pickTools: ["gmail.delete_draft"] })).toMatchObject({
      exit: "ok",
    });
    expect(
      await t.adapter.runStep({ ...t.request, pickTools: ["gmail.delete_draft"], itemKey: "j2" }),
    ).toMatchObject({ hold: expectedHold() });
    expect(
      await t.adapter.runStep({ ...t.request, pickTools: ["gmail.delete_draft"], runId: "r2" }),
    ).toMatchObject({ hold: expectedHold() });
    t.script([tool("b", "send_message"), done]);
    expect(await t.adapter.runStep({ ...t.request, pickTools: ["gmail.delete_draft"] })).toMatchObject({
      hold: expectedHold("send_message", { id: "d1" }, "send"),
    });
  },
);
test("a pick grant allows any input and the audit has grant_used with grant pick", timeout, async () => {
  const t = await setup([tool("a", "delete_draft", { id: "different" }), done]);
  t.store.putCallGrant(legacyGrant("r1", "s", "j1", pickGrant("gmail", "delete_draft")));
  expect(await t.adapter.runStep({ ...t.request, pickTools: ["gmail.delete_draft"] })).toMatchObject({
    exit: "ok",
  });
  expect(t.audits).toContainEqual({
    kind: "grant_used",
    detail: {
      stepId: "s",
      itemKey: "j1",
      attempt: 1,
      requirementId: "gmail",
      tool: "delete_draft",
      grant: "pick",
    },
  });
});
test(
  "a call grant allows the call with the same tool and input once: grant_used says call, the grant is used once, and a changed input is held again with a different digest",
  timeout,
  async () => {
    const t = await setup([tool("a"), done]);
    const grant = callGrant("gmail", "delete_draft", digestCall("delete_draft", { id: "d1" }));
    t.store.putCallGrant(legacyGrant("r1", "s", "j1", grant));
    expect(await t.adapter.runStep(t.request)).toMatchObject({ exit: "ok" });
    const db = new DatabaseSync(t.dbPath);
    const row = db
      .prepare("SELECT data FROM call_grants WHERE run_id = ? AND step_id = ? AND item_key = ? AND tool = ?")
      .get("r1", "s", "j1", "gmail.delete_draft");
    const used = row ? (JSON.parse(String(row.data)) as { usedAt?: string }).usedAt : undefined;
    db.close();
    expect(used).toEqual(expect.any(String));
    expect(t.store.findGrant(legacyGrant("r1", "s", "j1", grant))).toBeUndefined();
    expect(() => t.store.useGrant(legacyGrant("r1", "s", "j1", grant), "2026-11-22")).toThrow();
    expect(t.audits).toContainEqual(
      expect.objectContaining({
        kind: "grant_used",
        detail: expect.objectContaining({ grant: "call", tool: "delete_draft" }),
      }),
    );
    t.script([tool("b", "delete_draft", { id: "d2" }), done]);
    expect(await t.adapter.runStep(t.request)).toMatchObject({
      hold: expectedHold("delete_draft", { id: "d2" }),
    });
  },
);
test("TC-SR1-28 one approved reply runs and a changed reply is held", timeout, async () => {
  const input = { to: ["sam@example.test"], subject: "Invoice", body: "Thanks." };
  const changed = { ...input, body: "Thanks!" };
  const t = await setup([tool("a", "reply", input), tool("b", "reply", changed), done]);
  const grant = callGrant("gmail", "reply", digestCall("reply", input));
  t.store.putCallGrant(legacyGrant("r1", "s", "j1", grant));
  expect(await t.adapter.runStep(t.request)).toMatchObject({
    hold: {
      requirementId: "gmail",
      tool: "reply",
      input: changed,
      digest: digestCall("reply", changed),
      action: "send",
    },
  });
  expect(readFakeCalls(t.home)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "tool", id: "a", ran: true }),
      expect.objectContaining({ kind: "tool", id: "b", ran: false }),
    ]),
  );
  const db = new DatabaseSync(t.dbPath);
  const row = db
    .prepare("SELECT data FROM call_grants WHERE run_id = ? AND step_id = ? AND item_key = ? AND tool = ?")
    .get("r1", "s", "j1", "gmail.reply");
  const used = row ? (JSON.parse(String(row.data)) as { usedAt?: string }).usedAt : undefined;
  db.close();
  expect(used).toEqual(expect.any(String));
  expect(t.audits).toContainEqual(
    expect.objectContaining({
      kind: "grant_used",
      detail: expect.objectContaining({ grant: "call", tool: "reply" }),
    }),
  );
});
test(
  "a call grant is used once: the second identical call in the same attempt is held",
  timeout,
  async () => {
    const t = await setup([tool("a"), tool("b"), done]);
    t.store.putCallGrant(
      legacyGrant(
        "r1",
        "s",
        "j1",
        callGrant("gmail", "delete_draft", digestCall("delete_draft", { id: "d1" })),
      ),
    );
    expect(await t.adapter.runStep(t.request)).toMatchObject({ hold: expectedHold() });
    expect(readFakeCalls(t.home)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "tool", id: "a", ran: true }),
        expect.objectContaining({ kind: "tool", id: "b", ran: false }),
      ]),
    );
  },
);
test("a used call grant stays used in a later attempt of the same run, step and item", timeout, async () => {
  const t = await setup([tool("a"), done]);
  t.store.putCallGrant(
    legacyGrant(
      "r1",
      "s",
      "j1",
      callGrant("gmail", "delete_draft", digestCall("delete_draft", { id: "d1" })),
    ),
  );
  expect(await t.adapter.runStep(t.request)).toMatchObject({ exit: "ok" });
  expect(await t.adapter.runStep({ ...t.request, attempt: 2 })).toMatchObject({ hold: expectedHold() });
});
test("approving a legacy connector hold runs the exact call on the next attempt", timeout, async () => {
  const t = await setup([tool("before"), done]);
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.legacy-hold",
    name: "Legacy connector hold",
    kind: "build",
    requirements: [requirement],
    steps: [
      {
        id: "s",
        do: "worker",
        instructions: "Held test",
        uses: ["gmail"],
        checks: [{ type: "contains", pattern: "done" }],
      },
    ],
  });
  if (!parsed.ok) throw Error(JSON.stringify(parsed.issues));
  const engine = createEngine({ store: t.store, harness: t.adapter, routeOf: () => [routed] });
  engine.registerFlow(parsed.manifest, `sha256:${"0".repeat(64)}`);
  try {
    const run = await engine.startRun(parsed.manifest.id, { project: t.request.project });
    expect(run.state).toBe("waiting_approval");
    const approval = t.store.listApprovals({ runId: run.id, state: "pending" }).at(0);
    expect(approval).toMatchObject({ call: { tool: "delete_draft" }, grantTool: "gmail.delete_draft" });
    if (!approval) throw new Error("missing connector approval");
    t.script([tool("after"), done]);
    expect((await engine.decide(approval.id, "approve")).state).toBe("done");
    expect(readFakeCalls(t.home)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "tool", id: "before", ran: false }),
        expect.objectContaining({ kind: "tool", id: "after", ran: true }),
      ]),
    );
    expect(t.audits.filter(({ kind }) => kind === "grant_used")).toHaveLength(1);
  } finally {
    engine.shutdown();
  }
});
async function heldBuiltIn(name: string, now?: () => Date) {
  const t = await setup([done]);
  const project = t.request.project;
  const command = "touch out.txt";
  const file_path = join(project, "out.txt");
  const input: Record<string, Value> =
    name === "Bash"
      ? { command }
      : name === "Edit"
        ? { file_path, old_string: "a", new_string: "b" }
        : { file_path, content: "ok" };
  const folder = Requirement.parse({ id: "work", type: "path", access: "read_write" });
  const cli = Requirement.parse({ id: "cli", type: "cli_tool", commands: [command] });
  const cliRoute = routeRequirement(cli, { hooks: true, chrome: false });
  if (!cliRoute?.routed) throw new Error("missing command route");
  const flowId = "local.builtin-hold";
  const requirements = name === "Bash" ? [folder, cli] : [folder];
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: flowId,
    name: "Built-in hold",
    kind: "build",
    requirements,
    steps: [
      {
        id: "s",
        do: "worker",
        instructions: "Held test",
        uses: requirements.map(({ id }) => id),
        checks: [{ type: "contains", pattern: "done" }],
      },
    ],
  });
  if (!parsed.ok) throw Error(JSON.stringify(parsed.issues));
  const hash = `sha256:${"0".repeat(64)}`;
  const harness = createClaudeAdapter({
    ...t.options,
    nowMs: now && (() => now().getTime()),
    confirmation: () => ({
      confirmation: {
        flowId,
        hash,
        onItsOwn: [],
        touches: [
          {
            id: "write",
            sentence: "Write with approval",
            rule: "asks_first",
            ...(name === "Bash"
              ? {
                  effect: "run_command",
                  covers: [command],
                  place: { kind: "command", value: command, label: command },
                }
              : {
                  effect: "local_write",
                  covers: [],
                  place: { kind: "folder", value: "work", label: "Project" },
                }),
          },
        ],
      },
    }),
  });
  const engine = createEngine({
    store: t.store,
    harness,
    now,
    routeOf: () => (name === "Bash" ? [cliRoute] : []),
  });
  engine.registerFlow(parsed.manifest, hash);
  return { t, project, input, engine, flowId, harness, folder };
}
test.each(["Write", "Edit", "Bash"])(
  "approving a %s held under a flow touch lets it run once",
  timeout,
  async (name) => {
    const { t, project, input, engine, flowId } = await heldBuiltIn(name);
    try {
      t.script([{ do: "tool", id: "before", name, input }, done]);
      const run = await engine.startRun(flowId, { project });
      expect(run.state).toBe("waiting_approval");
      const approval = t.store.listApprovals({ runId: run.id, state: "pending" }).at(0);
      expect(approval).toMatchObject({ kind: "risky_action", touchId: "write", grantTool: name });
      if (!approval) throw new Error("missing built-in approval");
      if (name !== "Bash") expect(approval.summary).toContain(project);
      t.script([{ do: "tool", id: "after", name, input }, { do: "tool", id: "again", name, input }, done]);
      expect((await engine.decide(approval.id, "approve")).state).toBe("waiting_approval");
      const prompt = readFakeCalls(t.home)
        .filter((call) => call.kind === "call")
        .at(-1);
      expect(prompt?.kind === "call" && prompt.prompt).toContain(
        `The owner approved this call. Make it once, exactly as written:\n${name} ${JSON.stringify(input)}`,
      );
      expect(readFakeCalls(t.home).filter((call) => call.kind === "tool")).toEqual([
        expect.objectContaining({ id: "before", ran: false }),
        expect.objectContaining({ id: "after", ran: true }),
        expect.objectContaining({ id: "again", ran: false }),
      ]);
      expect(t.audits.filter(({ kind }) => kind === "grant_used")).toEqual([
        expect.objectContaining({ detail: expect.objectContaining({ approvalId: approval.id, tool: name }) }),
      ]);
    } finally {
      engine.shutdown();
    }
  },
);
test("R-9 a step that writes two files asks once for each and hears what already ran", timeout, async () => {
  const { t, project, engine, flowId } = await heldBuiltIn("Write");
  const files = {
    a: { file_path: join(project, "a.txt"), content: "first" },
    b: { file_path: join(project, "b.txt"), content: "second" },
  };
  const write = (id: string, file: keyof typeof files) =>
    ({ do: "tool", id, name: "Write", input: files[file] }) as const;
  const approved = (file: keyof typeof files) =>
    `The owner approved this call. Make it once, exactly as written:\nWrite ${JSON.stringify(files[file])}`;
  const made = (file: keyof typeof files) =>
    `FlowDriven let this approved call run in an earlier try of this step. It saw no error, but did not keep the result. Do not make the call again unless you can see that it did not work or you need its result; the owner is then asked again:\nWrite ${JSON.stringify(files[file])}`;
  const lastPrompt = () => {
    const call = readFakeCalls(t.home)
      .filter((item) => item.kind === "call")
      .at(-1);
    return call?.kind === "call" ? call.prompt : undefined;
  };
  const approve = async () => {
    const pending = t.store.listApprovals({ state: "pending" });
    expect(pending).toHaveLength(1);
    return (await engine.decide(pending[0]?.id ?? "", "approve")).state;
  };
  try {
    t.script([write("a1", "a"), done]);
    expect((await engine.startRun(flowId, { project })).state).toBe("waiting_approval");

    t.script([write("a2", "a"), write("b1", "b"), done]);
    expect(await approve()).toBe("waiting_approval");
    expect(lastPrompt()).toContain(approved("a"));
    expect(lastPrompt()).not.toContain("FlowDriven let this approved call run");

    t.script([write("b2", "b"), done]);
    expect(await approve()).toBe("done");
    expect(lastPrompt()).toContain(made("a"));
    expect(lastPrompt()).toContain(approved("b"));
    expect(lastPrompt()).not.toContain(approved("a"));
    expect(t.store.listApprovals({})).toHaveLength(2);
  } finally {
    engine.shutdown();
  }
});
const failedCallMessage =
  "FlowDriven let this approved call run in an earlier try of this step, but the tool reported an error. See what is missing, and make it again if the step still needs it:";

function resultBlock(id: string, isError?: boolean) {
  return { type: "tool_result", tool_use_id: id, is_error: isError, content: "tool result" };
}

function toolResults(...content: ReturnType<typeof resultBlock>[]): FakeAction {
  return { do: "raw", line: JSON.stringify({ type: "user", message: { content } }) };
}

function storedGrant(dbPath: string, key: CallGrant): CallGrant | undefined {
  const db = new DatabaseSync(dbPath);
  try {
    const row = db
      .prepare(
        "SELECT data FROM call_grants WHERE run_id = ? AND step_id = ? AND item_key = ? AND tool = ? AND digest = ?",
      )
      .get(key.runId, key.stepId, key.itemKey, key.tool, key.digest);
    return row ? (JSON.parse(String(row.data)) as CallGrant) : undefined;
  } finally {
    db.close();
  }
}

test.each([
  [true, "failed"],
  [false, "ok"],
  [undefined, "ok"],
] as const)("R-14 an approved Write stays used and records result %s", timeout, async (isError, result) => {
  const { t, input, harness, folder, engine } = await heldBuiltIn("Write");
  try {
    const key = legacyGrant("r1", "s", "j1", `Write#${digestCall("Write", input)}`);
    t.store.putCallGrant(key);
    t.script([
      { do: "tool", id: "approved", name: "Write", input, deferResult: true },
      toolResults(resultBlock("other", true), resultBlock("approved", isError)),
      done,
    ]);
    expect(
      await harness.runStep({ ...t.request, requirements: [folder], uses: ["work"], routes: [] }),
    ).toMatchObject({ exit: "ok" });
    const used = storedGrant(t.dbPath, key);
    expect(used?.usedAt).toEqual(expect.any(String));
    expect(t.store.findGrant(key)).toBeUndefined();
    expect(used?.result).toBe(result);
  } finally {
    engine.shutdown();
  }
});

test.each(["together", "after"])(
  "R-14 records a connector grant failure when results arrive %s",
  timeout,
  async (order) => {
    const t = await setup([done]);
    const key = legacyGrant(
      "r1",
      "s",
      "j1",
      callGrant("gmail", "delete_draft", digestCall("delete_draft", { id: "d1" })),
    );
    t.store.putCallGrant(key);
    const failed = resultBlock("approved", true);
    const held = tool("held", "delete_draft", { id: "d2" });
    const results: FakeAction[] =
      order === "together"
        ? [{ ...held, deferResult: true }, toolResults(resultBlock("held", true), failed)]
        : [held, { do: "pause", ms: 100 }, toolResults(failed)];
    t.script([{ ...tool("approved"), deferResult: true }, ...results, done]);
    expect(await t.adapter.runStep(t.request)).toMatchObject({
      hold: expectedHold("delete_draft", { id: "d2" }),
    });
    expect(t.store.findGrant(key)).toBeUndefined();
    expect(storedGrant(t.dbPath, key)).toMatchObject({
      usedAt: expect.any(String),
      result: "failed",
    });
  },
);

test("R-14 the retry hears which write failed and asks again before repeating it", timeout, async () => {
  const { t, project, input, engine, flowId } = await heldBuiltIn("Write");
  const second = { ...input, file_path: join(project, "second.txt") };
  const write = (id: string, payload = input, deferResult = false): FakeAction => ({
    do: "tool",
    id,
    name: "Write",
    input: payload,
    deferResult,
  });
  const approve = async () => {
    const pending = t.store.listApprovals({ state: "pending" });
    expect(pending).toHaveLength(1);
    return (await engine.decide(pending[0]?.id ?? "", "approve")).state;
  };
  try {
    t.script([write("first"), done]);
    expect((await engine.startRun(flowId, { project })).state).toBe("waiting_approval");
    t.script([
      write("approved-first", input, true),
      write("held-second", second, true),
      toolResults(resultBlock("held-second", true), resultBlock("approved-first", true)),
      done,
    ]);
    expect(await approve()).toBe("waiting_approval");

    t.script([write("approved-second", second), write("repeat-first"), done]);
    expect(await approve()).toBe("waiting_approval");
    const calls = readFakeCalls(t.home);
    const prompt = calls.flatMap((call) => (call.kind === "call" ? [call.prompt] : [])).at(-1);
    expect(prompt).toContain(`${failedCallMessage}\nWrite ${JSON.stringify(input)}`);
    expect(prompt).toContain(
      `The owner approved this call. Make it once, exactly as written:\nWrite ${JSON.stringify(second)}`,
    );
    expect(calls.filter((call) => call.kind === "tool")).toEqual([
      expect.objectContaining({ id: "first", ran: false }),
      expect.objectContaining({ id: "approved-first", ran: true }),
      expect.objectContaining({ id: "held-second", ran: false }),
      expect.objectContaining({ id: "approved-second", ran: true }),
      expect.objectContaining({ id: "repeat-first", ran: false }),
    ]);
    expect(t.store.listApprovals({ state: "pending" })).toEqual([
      expect.objectContaining({ kind: "risky_action", call: { tool: "Write", input } }),
    ]);
  } finally {
    engine.shutdown();
  }
});

test("R-14 a failure writing the grant note leaves the run outcome alone", timeout, async () => {
  const t = await setup([done]);
  const key = legacyGrant(
    "r1",
    "s",
    "j1",
    callGrant("gmail", "delete_draft", digestCall("delete_draft", { id: "d1" })),
  );
  t.store.putCallGrant(key);
  t.script([{ ...tool("approved"), deferResult: true }, toolResults(resultBlock("approved", true)), done]);
  const noteGrantResult = vi.fn(() => {
    throw new Error("write failed");
  });
  const grants = { ...createGrantBook(t.store), noteGrantResult };
  const adapter = createClaudeAdapter({ ...t.options, grants });
  const result = await adapter.runStep(t.request);
  expect(result).toMatchObject({ exit: "ok", text: "done" });
  expect(t.store.findGrant(key)).toBeUndefined();
  expect(noteGrantResult).toHaveBeenCalledOnce();
});

test("R-14 a held stop with no result tells the next try that work is unknown", timeout, async () => {
  const t = await setup([done]);
  const input = { id: "d1" };
  const grant = legacyGrant(
    "r1",
    "s",
    "j1",
    callGrant("gmail", "delete_draft", digestCall("delete_draft", input)),
  );
  t.store.putCallGrant(grant);
  const adapter = createClaudeAdapter({ ...t.options, exitWaitMs: 10 });
  try {
    t.script([
      { ...tool("approved", "delete_draft", input), deferResult: true },
      tool("held", "delete_draft", { id: "d2" }),
      done,
    ]);
    expect(await adapter.runStep(t.request)).toMatchObject({
      hold: expectedHold("delete_draft", { id: "d2" }, "delete"),
    });
    expect(storedGrant(t.dbPath, grant)).not.toHaveProperty("result");

    t.script([done]);
    await adapter.runStep({ ...t.request, madeCalls: [{ tool: "delete_draft", input }] });
    expect(
      readFakeCalls(t.home)
        .filter((call) => call.kind === "call")
        .at(-1)?.prompt,
    ).toContain(
      `FlowDriven let this approved call run in an earlier try of this step, but never saw whether it worked. Check that first, and make it again only if it did not work; the owner is then asked again:\n${gmail.prefix}delete_draft {"id":"d1"}`,
    );
  } finally {
    adapter.interrupt("stop");
  }
});

test(
  "R-9 a try after a failed check starts over and is not told to leave the write out",
  timeout,
  async () => {
    const { t, project, input, engine, flowId } = await heldBuiltIn("Write");
    try {
      t.script([{ do: "tool", id: "first", name: "Write", input }, done]);
      const run = await engine.startRun(flowId, { project });
      const approval = t.store.listApprovals({ runId: run.id, state: "pending" }).at(0);
      if (!approval) throw new Error("missing built-in approval");
      t.script([
        { do: "tool", id: "ran", name: "Write", input },
        { do: "result", result: "wrong" },
      ]);
      expect((await engine.decide(approval.id, "approve")).state).toBe("waiting_approval");
      const prompts = readFakeCalls(t.home).flatMap((call) => (call.kind === "call" ? [call.prompt] : []));
      expect(prompts).toHaveLength(3);
      expect(prompts[2]).toContain("--- The last attempt failed ---");
      expect(prompts[2]).not.toContain("FlowDriven let this approved call run");
    } finally {
      engine.shutdown();
    }
  },
);
test("R-19 Try again forgets approved calls from a failed check and asks again", timeout, async () => {
  const { t, project, input, engine, flowId } = await heldBuiltIn("Write");
  try {
    t.script([{ do: "tool", id: "hold", name: "Write", input }, done]);
    const run = await engine.startRun(flowId, { project });
    const approval = t.store.listApprovals({ runId: run.id, state: "pending" })[0];
    if (!approval) throw new Error("missing write approval");
    writeFakeScript(t.home, {
      plays: [
        { when: "The last attempt failed", actions: [{ do: "result", result: "wrong" }] },
        {
          when: "Held test",
          actions: [
            { do: "tool", id: "write", name: "Write", input },
            { do: "result", result: "wrong" },
          ],
        },
      ],
    });
    expect((await engine.decide(approval.id, "approve")).state).toBe("blocked");
    expect(t.store.getStep(run.id, "s", "")?.attempts.every((attempt) => attempt.exit === "failed")).toBe(
      true,
    );

    t.script([{ do: "tool", id: "again", name: "Write", input }, done]);
    expect((await engine.resumeRun(run.id)).state).toBe("waiting_approval");
    const prompt = readFakeCalls(t.home)
      .filter((call) => call.kind === "call")
      .at(-1);
    expect(prompt?.kind === "call" && prompt.prompt).not.toContain("FlowDriven let this approved call run");
    expect(t.store.listApprovals({ runId: run.id, state: "pending" })).toHaveLength(1);
    expect(readFakeCalls(t.home)).toContainEqual(
      expect.objectContaining({ kind: "tool", id: "again", ran: false }),
    );
  } finally {
    engine.shutdown();
  }
});
test("R-19 Try again keeps approved calls after an interrupted attempt", timeout, async () => {
  const { t, project, input, engine, flowId } = await heldBuiltIn("Write");
  try {
    t.script([{ do: "tool", id: "hold", name: "Write", input }, done]);
    const run = await engine.startRun(flowId, { project });
    const approval = t.store.listApprovals({ runId: run.id, state: "pending" })[0];
    if (!approval) throw new Error("missing write approval");
    t.script([{ do: "tool", id: "write", name: "Write", input }, { do: "auth_failure" }]);
    expect((await engine.decide(approval.id, "approve")).state).toBe("needs_login");

    t.script([done]);
    expect((await engine.resumeRun(run.id)).state).toBe("done");
    const prompt = readFakeCalls(t.home)
      .filter((call) => call.kind === "call")
      .at(-1);
    expect(prompt?.kind === "call" && prompt.prompt).toContain("FlowDriven let this approved call run");
  } finally {
    engine.shutdown();
  }
});
test(
  "R-19 Try again starts over each time, also when the same call was approved again",
  timeout,
  async () => {
    const { t, project, input, engine, flowId } = await heldBuiltIn("Write");
    try {
      t.script([{ do: "tool", id: "hold", name: "Write", input }, done]);
      let run = await engine.startRun(flowId, { project });
      for (const round of ["first", "second"]) {
        expect(run.state).toBe("waiting_approval");
        const [approval] = t.store.listApprovals({ runId: run.id, state: "pending" });
        if (!approval) throw new Error("missing write approval");
        writeFakeScript(t.home, {
          plays: [
            { when: "The last attempt failed", actions: [{ do: "result", result: "wrong" }] },
            {
              when: "Held test",
              actions: [
                { do: "tool", id: `write-${round}`, name: "Write", input },
                { do: "result", result: "wrong" },
              ],
            },
          ],
        });
        expect((await engine.decide(approval.id, "approve")).state).toBe("blocked");
        expect(readFakeCalls(t.home)).toContainEqual(
          expect.objectContaining({ kind: "tool", id: `write-${round}`, ran: true }),
        );
        t.script([{ do: "tool", id: `again-${round}`, name: "Write", input }, done]);
        run = await engine.resumeRun(run.id);
        const prompt = readFakeCalls(t.home).findLast((call) => call.kind === "call");
        expect(prompt?.kind === "call" && prompt.prompt).not.toContain(
          "FlowDriven let this approved call run",
        );
      }
    } finally {
      engine.shutdown();
    }
  },
);
test("without a grants option every risky tool is held", timeout, async () => {
  for (const [name, action] of Object.entries(riskyActions)) {
    const t = await setup([tool("a", name), done], false);
    expect(await t.adapter.runStep(t.request)).toMatchObject({
      hold: expectedHold(name, { id: "d1" }, action),
    });
  }
});
test(
  "the prompt of a step with approvedCalls holds 'The owner approved this call. Make it once, exactly as written:' with the full tool name and the input JSON, and an approved call for a tool the step does not declare is left out",
  timeout,
  async () => {
    const t = await setup([done]);
    await t.adapter.runStep({
      ...t.request,
      approvedCalls: [
        { tool: "delete_draft", input: { id: "d1" } },
        { tool: "create_draft", input: { secret: "omit" } },
      ],
    });
    const call = readFakeCalls(t.home).find((c) => c.kind === "call");
    expect(call?.kind === "call" && call.prompt).toContain(
      `The owner approved this call. Make it once, exactly as written:\n${gmail.prefix}delete_draft {"id":"d1"}`,
    );
    expect(call?.kind === "call" && call.prompt).not.toContain("create_draft");
  },
);
test(
  "approved Write without writable folder is omitted and outside-flow Write appears once",
  timeout,
  async () => {
    const t = await setup([done]);
    const input = { file_path: "/tmp/x", content: "ok" };
    await t.adapter.runStep({ ...t.request, approvedCalls: [{ tool: "Write", input }] });
    let prompt = readFakeCalls(t.home).find((c) => c.kind === "call");
    expect(prompt?.kind === "call" && prompt.prompt).not.toContain("Write ");
    await t.adapter.runStep({ ...t.request, approvedCalls: [{ tool: "Write", input, outsideFlow: true }] });
    prompt = readFakeCalls(t.home)
      .filter((c) => c.kind === "call")
      .at(-1);
    expect(prompt?.kind === "call" && prompt.prompt?.match(/The owner approved this call/g)).toHaveLength(1);
  },
);
test(
  "made outside-flow and declared connector calls are printed with the connector prefix",
  timeout,
  async () => {
    const t = await setup([done]);
    await t.adapter.runStep({
      ...t.request,
      madeCalls: [
        { tool: "Write", input: { content: "outside" }, outsideFlow: true, result: "ok" },
        { tool: "delete_draft", input: { id: "d1" }, result: "ok" },
        { tool: "not_declared", input: {} },
      ],
    });
    const prompt = readFakeCalls(t.home).find((call) => call.kind === "call");
    expect(prompt?.kind === "call" && prompt.prompt).toContain(
      'FlowDriven let this approved call run in an earlier try of this step. It saw no error, but did not keep the result. Do not make the call again unless you can see that it did not work or you need its result; the owner is then asked again:\nWrite {"content":"outside"}',
    );
    expect(prompt?.kind === "call" && prompt.prompt).toContain(
      `FlowDriven let this approved call run in an earlier try of this step. It saw no error, but did not keep the result. Do not make the call again unless you can see that it did not work or you need its result; the owner is then asked again:\n${gmail.prefix}delete_draft {"id":"d1"}`,
    );
    expect(prompt?.kind === "call" && prompt.prompt).not.toContain("not_declared");
  },
);
test(
  "a read tool allowed before a held call keeps its connector_call row, and the result of the attempt is still hold",
  timeout,
  async () => {
    const t = await setup([tool("a", "search_threads"), tool("b"), done]);
    expect(await t.adapter.runStep(t.request)).toMatchObject({ hold: expectedHold(), outside: true });
    expect(t.audits).toContainEqual(
      expect.objectContaining({
        kind: "connector_call",
        detail: expect.objectContaining({ tool: "search_threads", class: "read" }),
      }),
    );
  },
);

test("TC-SR1-26 a held reply carries effect and fixed place through the fake hook", timeout, async () => {
  const t = await setup(
    [
      tool("tu-1", "reply", {
        to: ["sam@example.test"],
        threadId: "thread-sam",
        body: "Thanks, I will send the invoice on Monday.",
      }),
      done,
    ],
    true,
    true,
  );
  const result = await t.adapter.runStep(t.request);
  expect(result).toMatchObject({ hold: { effect: "send", fixedPlace: false } });
  expect(readFakeCalls(t.home)).toContainEqual(
    expect.objectContaining({ kind: "tool", id: "tu-1", hookExit: 2, ran: false }),
  );
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.mail",
    name: "Mail",
    kind: "build",
    requirements: [requirement],
    steps: [
      {
        id: "s",
        do: "worker",
        instructions: "Held test",
        uses: ["gmail"],
        checks: [{ type: "contains", pattern: "ok" }],
      },
    ],
  });
  if (!parsed.ok) throw Error(JSON.stringify(parsed.issues));
  const c = await setupEngine(parsed.manifest, {});
  try {
    const engine = createEngine({
      store: c.store,
      harness: t.adapter,
      now: c.clock.now,
      routeOf: () => [routed],
    });
    const run = await engine.startRun(parsed.manifest.id, { project: t.request.project });
    expect(run.state).toBe("waiting_approval");
    expect(c.store.listAudit(run.id)).toContainEqual(
      expect.objectContaining({
        kind: "call_held",
        detail: expect.objectContaining({
          digest: expect.any(String),
          tool: gmail.prefix + "reply",
          effect: "send",
          approvalId: expect.any(String),
        }),
      }),
    );
    expect(c.store.listApprovals({ runId: run.id })).toEqual([
      expect.objectContaining({ kind: "risky_action", state: "pending", effect: "send", fixedPlace: false }),
    ]);
  } finally {
    c.store.close();
  }
});

test("TC-SR1-06 grant use records its approval, digest and effect", timeout, async () => {
  const input = { threadId: "thread-sam", body: "Thanks" };
  const name = gmail.prefix + "reply";
  const digest = digestCall(name, input);
  const t = await setup([tool("a", "reply", input), tool("b", "reply", input), done], true, true);
  t.store.putCallGrant({
    runId: "r1",
    stepId: "s",
    itemKey: "j1",
    tool: name,
    digest,
    kind: "approve",
    createdAt: "2026-11-22",
    approvalId: "ap-1",
  });
  expect(await t.adapter.runStep(t.request)).toMatchObject({ hold: { tool: name, digest, effect: "send" } });
  expect(t.audits).toContainEqual(
    expect.objectContaining({
      kind: "grant_used",
      detail: expect.objectContaining({ approvalId: "ap-1", tool: name, digest, effect: "send" }),
    }),
  );
  expect(readFakeCalls(t.home)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "tool", id: "a", ran: true }),
      expect.objectContaining({ kind: "tool", id: "b", ran: false }),
    ]),
  );
});

test("TC-RUL-26 a Reject during a fake Claude session holds the next rule call", timeout, async () => {
  const { pendingDecision } = await import("../test-helpers/builders.ts");
  const { earlierNo } = await import("../rules/decisions.ts");
  const t = await setup([
    tool("a", "label_thread", { threadId: "t1", add: ["Invoices"] }),
    tool("b", "label_thread", { threadId: "t2", add: ["Invoices"] }),
    done,
  ]);
  const decision = pendingDecision(t.store, { id: "other-item", createdAt: "2026-11-22T00:00:00.000Z" });
  const place = { kind: "account" as const, value: "gmail", label: "Gmail" };
  const rule = {
    id: "rule",
    flowId: "mail",
    touchId: "label",
    effect: "change" as const,
    place,
    state: "active" as const,
    createdAt: "2026-11-22T00:00:00.000Z",
    createdBy: "confirm" as const,
    sentence: "Label",
    uses: 0,
  };
  const labelFact = { ...fact, tools: [...fact.tools, { name: "label_thread", readOnly: false }] };
  writeFakeScript(t.home, {
    connectors: { [gmail.name]: { url: fact.url, id: fact.id, tools: labelFact.tools } },
    plays: [
      {
        when: "Held test",
        actions: [
          tool("a", "label_thread", { threadId: "t1", add: ["Invoices"] }),
          tool("b", "label_thread", { threadId: "t2", add: ["Invoices"] }),
          done,
        ],
      },
    ],
  });
  const labelRequirement = Requirement.parse({ ...requirement, tools: ["label_thread"] });
  const labelRoute = routeRequirement(labelRequirement, {
    hooks: true,
    chrome: false,
    connectors: [labelFact],
  });
  if (!labelRoute?.routed) throw new Error("Missing label route");
  const confirmation = {
    flowId: "mail",
    hash: "hash",
    onItsOwn: ["label"],
    touches: [
      {
        id: "label",
        sentence: "Label",
        effect: "change" as const,
        rule: "runs_alone" as const,
        place,
        covers: ["gmail.label_thread"],
      },
    ],
  };
  const adapter = createClaudeAdapter({
    ...t.options,
    connectors: () => [labelFact],
    confirmation: () => ({
      confirmation,
      rules: [rule],
      source: "chat",
      earlierNo: earlierNo(t.store, decision.runId),
    }),
    recordRule: () => {},
    afterAllow: () => t.store.updateApproval(decision.id, { state: "rejected" }),
  });
  expect(
    await adapter.runStep({
      ...t.request,
      runId: decision.runId,
      requirements: [labelRequirement],
      routes: [labelRoute],
    }),
  ).toMatchObject({ hold: { tool: gmail.prefix + "label_thread" } });
  expect(readFakeCalls(t.home)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "tool", id: "a", ran: true }),
      expect.objectContaining({ kind: "tool", id: "b", ran: false }),
    ]),
  );
});

test("R-14 approving A after a failed check does not tell the retry B already ran", timeout, async () => {
  let time = Date.parse("2026-12-19T09:00:00.000Z");
  const now = () => new Date(time++);
  const { t, project, input: a, engine, flowId } = await heldBuiltIn("Write", now);
  const b = { file_path: join(project, "b.txt"), content: "second" };
  const write = (id: string, input: Record<string, Value>): FakeAction => ({
    do: "tool",
    id,
    name: "Write",
    input,
  });
  const approve = async () => {
    const [pending] = t.store.listApprovals({ state: "pending" });
    if (!pending) throw new Error("missing write approval");
    return (await engine.decide(pending.id, "approve")).state;
  };
  try {
    t.script([write("hold-a", a), done]);
    const run = await engine.startRun(flowId, { project });
    expect(run.state).toBe("waiting_approval");
    t.script([write("run-a", a), write("hold-b", b), done]);
    expect(await approve()).toBe("waiting_approval");

    const options = {
      plays: [
        { when: "--- The last attempt failed ---", actions: [write("hold-a-again", a), done] },
        { when: "Held test", actions: [write("run-b", b), { do: "result", result: "check must fail" }] },
      ],
    } satisfies Parameters<typeof writeFakeScript>[1];
    writeFakeScript(t.home, options);
    expect(await approve()).toBe("waiting_approval");
    expect(t.store.getStep(run.id, "s", "")?.attempts).toEqual([
      expect.objectContaining({ exit: "failed", endedAt: expect.any(String) }),
    ]);
    expect(t.store.listApprovals({ state: "pending" })).toEqual([
      expect.objectContaining({ call: { tool: "Write", input: a } }),
    ]);

    t.script([write("run-a-again", a), done]);
    expect(await approve()).toBe("done");
    const calls = readFakeCalls(t.home);
    const prompt = calls.flatMap((call) => (call.kind === "call" ? [call.prompt] : [])).at(-1);
    expect(prompt).toContain(
      `The owner approved this call. Make it once, exactly as written:\nWrite ${JSON.stringify(a)}`,
    );
    expect(prompt).not.toContain(`Write ${JSON.stringify(b)}`);
    expect(calls.filter((call) => call.kind === "tool")).toEqual([
      expect.objectContaining({ id: "hold-a", ran: false }),
      expect.objectContaining({ id: "run-a", ran: true }),
      expect.objectContaining({ id: "hold-b", ran: false }),
      expect.objectContaining({ id: "run-b", ran: true }),
      expect.objectContaining({ id: "hold-a-again", ran: false }),
      expect.objectContaining({ id: "run-a-again", ran: true }),
    ]);
  } finally {
    engine.shutdown();
  }
});

test("R-14 Another way on the second write keeps the first write in the prompt", timeout, async () => {
  const { t, project, input: a, engine, flowId } = await heldBuiltIn("Write");
  const b = { file_path: join(project, "b.txt"), content: "second" };
  const write = (id: string, input: Record<string, Value>): FakeAction => ({
    do: "tool",
    id,
    name: "Write",
    input,
  });
  const ownerText = "Leave out the second file.";
  try {
    t.script([write("hold-a", a), done]);
    const run = await engine.startRun(flowId, { project });
    const [first] = t.store.listApprovals({ runId: run.id, state: "pending" });
    if (!first) throw new Error("missing first write approval");
    t.script([write("run-a", a), write("hold-b", b), done]);
    expect((await engine.decide(first.id, "approve")).state).toBe("waiting_approval");
    const [second] = t.store.listApprovals({ runId: run.id, state: "pending" });
    if (!second) throw new Error("missing second write approval");
    expect(second.call).toEqual({ tool: "Write", input: b });

    writeFakeScript(t.home, {
      plays: [
        { when: `Write ${JSON.stringify(a)}`, actions: [done] },
        { when: "Held test", actions: [write("repeat-a", a), done] },
      ],
    });
    const finished = await engine.beginDecide(second.id, "another_way", { text: ownerText }).settled;
    const calls = readFakeCalls(t.home);
    const prompt = calls.flatMap((call) => (call.kind === "call" ? [call.prompt] : [])).at(-1);
    expect(prompt).toMatch(/--- OWNER ANOTHER WAY [a-f0-9]{16} ---\nLeave out the second file\./);
    expect(prompt).toContain(`Write ${JSON.stringify(a)}`);
    expect(prompt).toContain(
      `FlowDriven let this approved call run in an earlier try of this step. It saw no error, but did not keep the result. Do not make the call again unless you can see that it did not work or you need its result; the owner is then asked again:\nWrite ${JSON.stringify(a)}`,
    );
    expect(finished.state).toBe("done");
    expect(t.store.listApprovals({ runId: run.id })).toHaveLength(2);
    expect(calls.filter((call) => call.kind === "tool")).toEqual([
      expect.objectContaining({ id: "hold-a", ran: false }),
      expect.objectContaining({ id: "run-a", ran: true }),
      expect.objectContaining({ id: "hold-b", ran: false }),
    ]);
  } finally {
    engine.shutdown();
  }
});

test("R-14 a refusal after consuming a grant records the call as failed", timeout, async () => {
  const name = "test.send";
  const input = { text: "hello" };
  const t = await setup([{ do: "tool", id: "refused", name, input }, done]);
  const { runId, stepId, itemKey, signal } = t.request;
  const key = legacyGrant(runId, stepId, itemKey, `${name}#${digestCall(name, input)}`);
  t.store.putCallGrant(key);
  const beforeAllow = vi.fn(() => {
    throw new Error("Could not allow the call.");
  });
  await runClaude(
    {
      runId,
      stepId,
      itemKey,
      signal,
      attempt: 1,
      model: "sonnet",
      makePrompt: () => "Held test",
      makePolicy: ({ cwd }, sessionId) => ({
        tools: [name],
        folders: [],
        cwd,
        addDirs: [],
        schema: false,
        sessionId,
        runId,
        stepId,
        itemKey,
        effectCatalog: [{ tool: name, effect: "send", place: undefined }],
        touches: [
          {
            touchId: "send",
            effect: "send",
            matcher: "exact",
            fixedPlace: false,
            list: "asks_first",
            covers: [name],
          },
        ],
      }),
    },
    {
      ...t.options,
      claudePath: FAKE_CLAUDE_PATH,
      env: t.options.env(),
      pollMs: 10,
      graceMs: 1000,
      maxLineBytes: 100000,
      beforeAllow,
    },
  );
  expect(beforeAllow).toHaveBeenCalledOnce();
  expect(readFakeCalls(t.home)).toContainEqual(
    expect.objectContaining({ kind: "tool", id: "refused", ran: false }),
  );
  expect(storedGrant(t.dbPath, key)?.usedAt).toEqual(expect.any(String));
  expect(storedGrant(t.dbPath, key)?.result).toBe("failed");
});
