import { Requirement, type Touch } from "@flowdriven/sdk";
import { expect, test, vi } from "vitest";
import { CODEX_PROFILE } from "./args.ts";

test("TC-AGT-24 reports the folder-limited and enforced capability tiers", async () => {
  const { codexCapability } = await import("./adapter.ts");
  expect(codexCapability({ ...CODEX_PROFILE, canAnswerApprovals: false })).toEqual({
    tier: "folder_limited",
    accountTools: false,
    memoryGap: "own_instruction_files",
  });
  expect(codexCapability({ ...CODEX_PROFILE, canAnswerApprovals: true })).toEqual({
    tier: "enforced",
    accountTools: true,
    memoryGap: "own_instruction_files",
  });
});

test("TC-AGT-23 refuses full access and a malformed model before spawning (B-22.T11)", async () => {
  const { spawnCodex } = await import("./adapter.ts");
  const { buildCodexArgs } = await import("./args.ts");
  const f = fixture([]);
  const args = buildCodexArgs(CODEX_PROFILE, {
    sandbox: "workspace-write",
    model: f.request.model ?? "",
    start: "worker",
  });
  const spawn = (argv: string[]) =>
    spawnCodex(FAKE_CODEX_PATH, argv, { cwd: f.project, env: f.options.env() });
  expect(() => spawn(args.map((arg) => (arg === "workspace-write" ? "danger-full-access" : arg)))).toThrow(
    "Refused flag: danger-full-access",
  );
  expect(() => spawn(args.map((arg) => (arg === f.request.model ? "-unasked-model" : arg)))).toThrow(
    "Refused flag: -m",
  );
  expect(readFakeCodexCalls(f.home)).toEqual([]);
});

test("TC-SR4-13 refuses unasked MCP and approval configuration before spawn (B-22.T11)", async () => {
  const { spawnCodex } = await import("./adapter.ts");
  const { buildCodexArgs } = await import("./args.ts");
  const f = fixture([]);
  const args = buildCodexArgs(CODEX_PROFILE, {
    sandbox: "workspace-write",
    model: f.request.model ?? "",
    start: "worker",
  });
  for (const setting of ["mcp_servers.x.command=y", "approval_policy=on-request"])
    expect(() =>
      spawnCodex(FAKE_CODEX_PATH, [...args, "-c", setting], { cwd: f.project, env: f.options.env() }),
    ).toThrow("Refused flag: -c");
  expect(readFakeCodexCalls(f.home)).toEqual([]);
});

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { StepRequest } from "../harness.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import {
  approvalRequest,
  codexResult,
  commandItem,
  FAKE_CODEX_PATH,
  fileItem,
  makeFakeCodexHome,
  mcpItem,
  readFakeCodexCalls,
  threadStarted,
  turnCompleted,
} from "../test-helpers/fake-codex-script.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(events: unknown[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-codex-test-")));
  const home = makeFakeCodexHome({ profile: AGENT_PROFILES.codex, events });
  roots.push(root, home);
  const project = join(root, "project");
  mkdirSync(project);
  const options = {
    codexPath: () => FAKE_CODEX_PATH,
    env: () => ({
      HOME: home,
      USER: "test",
      PATH: process.env.PATH,
      TMPDIR: "/tmp",
      LANG: "C",
      OPENAI_API_KEY: "synthetic-secret",
      FLOWDRIVEN_TEST_SECRET: "synthetic-secret",
    }),
    controlRoot: join(root, "data", "control"),
    audit: () => {},
  };
  const request: StepRequest = {
    runId: "r",
    stepId: "s",
    itemKey: "",
    attempt: 1,
    replan: false,
    kind: "worker",
    title: "Step",
    instructions: "Synthetic instruction",
    uses: [],
    project,
    requirements: [],
    outputs: [],
    model: "gpt-6.1-terra",
    maxDurationMs: 10000,
    signal: new AbortController().signal,
  };
  return { home, project, options, request };
}
test("B-22.T13 worker schema gives every output a type and explains JSON text", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    ...codexResult(JSON.stringify({ report: "done", outputs: { data: "{}", note: "hi" } })),
  ]);
  let schema: unknown;
  await createCodexAdapter(f.options).runStep({
    ...f.request,
    outputs: [
      { id: "data", type: "json" },
      { id: "note", type: "text" },
    ],
    onStart: () => {
      const dir = readdirSync(f.options.controlRoot)[0] ?? "";
      schema = JSON.parse(readFileSync(join(f.options.controlRoot, dir, "schema.json"), "utf8"));
    },
  });
  expect(schema).toEqual({
    type: "object",
    properties: {
      report: { type: "string" },
      outputs: {
        type: "object",
        properties: { data: { type: "string" }, note: { type: "string" } },
        required: ["data", "note"],
        additionalProperties: false,
      },
    },
    required: ["report", "outputs"],
    additionalProperties: false,
  });
  expect(readFakeCodexCalls(f.home)[0]?.prompt).toContain("JSON text");
});

test("B-22.T13 parses a JSON text output into its value", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    ...codexResult(JSON.stringify({ report: "done", outputs: { data: '{"items":[1,true,null]}' } })),
  ]);
  const result = await createCodexAdapter(f.options).runStep({
    ...f.request,
    outputs: [{ id: "data", type: "json" }],
  });
  expect(result).toMatchObject({ exit: "ok", text: "done", outputs: { data: { items: [1, true, null] } } });
});

test("B-22.T13 fails an output containing invalid JSON text", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    ...codexResult(JSON.stringify({ report: "done", outputs: { data: "not JSON" } })),
  ]);
  const result = await createCodexAdapter(f.options).runStep({
    ...f.request,
    outputs: [{ id: "data", type: "json" }],
  });
  expect(result).toMatchObject({ exit: "failed", outputs: {} });
});
test("TC-AGT-21 sends the prompt on stdin with only the five permitted environment names", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  let pid: number | undefined;
  const result = await createCodexAdapter(f.options).runStep({
    ...f.request,
    onStart: (value) => {
      pid = value;
    },
  });
  expect(result.exit).toBe("ok");
  const call = readFakeCodexCalls(f.home)[0];
  expect(call?.prompt).toContain("Synthetic instruction");
  expect(call?.args.join(" ")).not.toContain("Synthetic instruction");
  expect(call?.env).toEqual(["HOME", "LANG", "PATH", "TMPDIR", "USER"]);
  expect(pid).toEqual(expect.any(Number));
});

test("TC-j31-22 maps an authentication error and a quota error to their exits", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  for (const [event, exit] of [
    [{ type: "error", message: "Please sign in again." }, "auth"],
    [{ type: "turn.failed", error: { message: "Reached usage limit." } }, "quota"],
    [{ type: "error", message: "An error occurred." }, "failed"],
  ] as const) {
    const f = fixture([threadStarted, event]);
    expect((await createCodexAdapter(f.options).runStep(f.request)).exit).toBe(exit);
  }
});

test("TC-SR4-04 supplies an explicit sandbox even when the fake home has no safe defaults", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  await createCodexAdapter(f.options).runStep(f.request);
  const args = readFakeCodexCalls(f.home)[0]?.args ?? [];
  expect(args.slice(args.indexOf("-s"), args.indexOf("-s") + 2)).toEqual(["-s", "workspace-write"]);
  expect(args).not.toContain("danger-full-access");
});

test("TC-SR6-01 removes non-allowlisted environment names from a Codex step", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  await createCodexAdapter(f.options).runStep(f.request);
  expect(readFakeCodexCalls(f.home)[0]?.env).toEqual(["HOME", "LANG", "PATH", "TMPDIR", "USER"]);
});

test("TC-SR4-13 stops a step with unproven limits before a tool can run", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { readFakeCodexLog } = await import("../test-helpers/fake-codex-script.ts");
  for (const [enforced, proof] of [
    [false, undefined],
    [false, { type: "thread.started" }],
    [false, { type: "thread.started", thread_id: 3 }],
    [false, { type: "turn.started" }],
    [true, { type: "item.started", item: mcpItem("foreign", "synthetic", "example", {}) }],
  ] as const) {
    const f = fixture([...(proof ? [proof] : []), approvalRequest(commandItem("a", "echo test"))]);
    const audits: unknown[] = [];
    const result = await createCodexAdapter({
      ...f.options,
      profile: { ...CODEX_PROFILE, canAnswerApprovals: enforced },
      audit: (kind, _runId, detail) => audits.push({ kind, detail }),
    }).runStep(f.request);
    expect(result.cause).toEqual({ code: "limits_not_applied", params: { agent: "Codex" } });
    expect(audits).toEqual([
      {
        kind: "limits_not_applied",
        detail: {
          asked: {
            sandbox: "workspace-write",
            model: f.request.model,
            tier: enforced ? "enforced" : "folder_limited",
            approvalPolicy: enforced ? "on-request" : "never",
          },
          reported: {},
        },
      },
    ]);
    expect(readFakeCodexLog(f.home).filter((row) => row.kind === "answer")).toEqual([]);
  }
  const f = fixture([threadStarted, ...codexResult("done")]);
  expect((await createCodexAdapter(f.options).runStep(f.request)).exit).toBe("ok");
});

test("TC-SR1-37 refuses a write outside the declared folder", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    { type: "item.started", item: fileItem("a", [{ path: "/tmp/outside.txt", kind: "add" }]) },
    ...codexResult("done"),
  ]);
  const audit: string[] = [];
  const result = await createCodexAdapter({
    ...f.options,
    audit: (kind: string) => audit.push(kind),
  }).runStep(f.request);
  expect(result.exit).not.toBe("ok");
  expect(audit).toContain("tool_denied");
});

test("TC-SR1-37 records folder operations and no account tool in the folder-limited sandbox", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRequirements, buildRules, buildTouches, decisionRows } = await import(
    "../test-helpers/decision-rows.ts"
  );
  const { readFakeCodexLog, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = fixture([]);
  mkdirSync(join(f.project, "app-sources"));
  mkdirSync(join(f.project, "builds-out"));
  const [, build] = decisionRows(f.project);
  const changes = [{ path: join(f.project, "builds-out", "app.apk"), kind: "add" as const }];
  const audit: string[] = [];
  const adapter = createCodexAdapter({
    ...f.options,
    audit: (kind) => audit.push(kind),
    policyFor: () => ({
      flowId: "example.build-apk",
      hash: "hash",
      touches: buildTouches,
      onItsOwn: buildTouches.map((touch) => touch.id),
    }),
    books: { rules: () => buildRules(f.project) },
  });
  const request = {
    ...f.request,
    requirements: buildRequirements,
    takesOutside: false,
    uses: buildRequirements.map((req) => req.id),
  };
  const done = codexResult("done");
  const effects = { outsideWrite: true, networkSocket: true };
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    commandEffects: effects,
    events: [
      threadStarted,
      { type: "item.started", item: commandItem(build.id, build.input.command) },
      { type: "item.completed", item: commandItem(build.id, build.input.command, "completed") },
      { type: "item.started", item: fileItem("write", changes) },
      { type: "item.completed", item: fileItem("write", changes, "completed") },
      ...done,
    ],
  });
  const completed: string[] = [];
  expect((await adapter.runStep({ ...request, onEvent: (event) => completed.push(event.tool) })).exit).toBe(
    "ok",
  );
  expect(completed).toEqual(["Bash", "Write"]);
  expect(readFakeCodexLog(f.home)).toContainEqual({
    kind: "command",
    ran: true,
    sandboxed: true,
    blocked: true,
    effects,
  }); // TC-SR1-40
  const argv = readFakeCodexCalls(f.home)[0]?.args ?? [];
  expect(argv.slice(argv.indexOf("-s"), argv.indexOf("-s") + 2)).toEqual(["-s", "workspace-write"]);
  expect(argv.join(" ")).not.toMatch(/danger-full-access|bypass|--yolo/);
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [
      threadStarted,
      { type: "item.started", item: mcpItem("mail", "Gmail", "search_threads", {}) },
      ...done,
    ],
  });
  expect((await adapter.runStep(request)).exit).toBe("failed");
  expect(audit).toEqual(["limits_applied", "command_run", "limits_applied", "tool_denied"]); // B-22.T29
});

test("TC-SR1-40 refuses curl even with the sandbox enabled", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    { type: "item.started", item: commandItem("a", "curl https://evil.example.test") },
    ...codexResult("done"),
  ]);
  const audit: string[] = [];
  const result = await createCodexAdapter({
    ...f.options,
    audit: (kind: string) => audit.push(kind),
  }).runStep(f.request);
  expect(result.exit).not.toBe("ok");
  expect(audit).toContain("tool_denied");
});

test("TC-SR1-36 sends four decisions through the separate approval pipe", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { readFakeCodexLog, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const { buildRequirements, buildRules, buildTouches, decisionRows } = await import(
    "../test-helpers/decision-rows.ts"
  );
  const f = fixture([]);
  const rows = decisionRows(f.project);
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [
      threadStarted,
      ...rows.map((row) =>
        approvalRequest(
          row.codexTool === "file_read"
            ? fileItem(row.id, [{ path: join(f.project, "builds-out", "a.txt"), kind: "add" }])
            : row.codexTool === "command"
              ? commandItem(row.id, row.input.command)
              : mcpItem(row.id, "claude_ai_Gmail", "reply", row.input),
        ),
      ),
      ...codexResult("done"),
    ],
  });
  const audits: string[] = [];
  const result = await createCodexAdapter({
    ...f.options,
    profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
    policyFor: () => ({
      flowId: "example.build-apk",
      touches: buildTouches,
      onItsOwn: buildTouches.map((touch) => touch.id),
    }),
    books: { rules: () => buildRules(f.project) },
    audit: (kind) => audits.push(kind),
  }).runStep({ ...f.request, requirements: buildRequirements, takesOutside: false });
  expect(readFakeCodexLog(f.home).filter((row) => row.kind === "answer")).toEqual(
    rows.map(({ id, outcome }) => ({
      kind: "answer",
      id,
      decision: outcome === "run" ? "approved" : "denied",
    })),
  );
  expect(result.hold).toMatchObject({ effect: "send", fixedPlace: false });
  expect(audits).toEqual(["limits_applied", "tool_held", "tool_denied"]);
});

test("TC-SR4-04 uses read-only for review and a sandbox override for resume", async () => {
  const { createCodexAdapter, spawnCodex } = await import("./adapter.ts");
  const { buildCodexArgs } = await import("./args.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const verdict = { verdict: "passed", reasons: "meets rubric", evidence: "a match" };
  const f = fixture([threadStarted, ...codexResult(JSON.stringify(verdict))]);
  const profile = AGENT_PROFILES.codex;
  const configToml = 'sandbox_mode = "danger-full-access"\napproval_policy = "never"';
  writeFileSync(join(f.home, "config.toml"), configToml);
  writeFakeCodexScript(f.home, {
    profile,
    configToml,
    events: [threadStarted, ...codexResult(JSON.stringify(verdict))],
  });
  const adapter = createCodexAdapter(f.options);
  expect(
    await adapter.judge({
      runId: "r",
      stepId: "s",
      model: f.request.model,
      rubric: "A match.",
      output: "a match",
      signal: f.request.signal,
    }),
  ).toMatchObject(verdict);
  const review = readFakeCodexCalls(f.home)[0]?.args ?? [];
  const reviewPrompt = readFakeCodexCalls(f.home)[0]?.prompt ?? "";
  expect(reviewPrompt).toContain("You have no tools here:");
  expect(reviewPrompt).toContain("as JSON");
  expect(review.slice(review.indexOf("-s"), review.indexOf("-s") + 2)).toEqual(["-s", "read-only"]);
  expect(review).toContain("--output-schema");
  const args = buildCodexArgs(CODEX_PROFILE, {
    model: f.request.model ?? "",
    sandbox: "workspace-write",
    start: "worker",
    resume: true,
  });
  writeFakeCodexScript(f.home, {
    profile,
    configToml,
    events: [threadStarted, ...codexResult("done")],
  });
  const child = spawnCodex(FAKE_CODEX_PATH, args, { env: f.options.env(), cwd: f.project });
  let events = "";
  child.stdout.on("data", (chunk) => {
    events += String(chunk);
  });
  child.send("Continue.");
  expect(await child.done).toMatchObject({ code: 0 });
  expect(JSON.parse(events.split("\n")[0] ?? "")).toEqual(threadStarted);
  const resume = readFakeCodexCalls(f.home)[1]?.args ?? [];
  expect(resume).toContain("sandbox_mode=workspace-write");
  expect([...review, ...resume]).not.toContain("danger-full-access");
});

test.each([true, false])(
  "TC-j31-22 Stop kills the detached Codex process group (leader ignores TERM: %s)",
  async (ignoreTerm) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
    const f = fixture([]);
    writeFakeCodexScript(f.home, {
      profile: AGENT_PROFILES.codex,
      events: [threadStarted],
      actions: ignoreTerm ? ["ignore_sigterm"] : [],
    });
    const ctl = new AbortController();
    const signals: [number, NodeJS.Signals][] = [];
    const adapter = createCodexAdapter({
      ...f.options,
      profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
      graceMs: 150,
      killGroup: (pid, signal) => {
        signals.push([pid, signal]);
        process.kill(-pid, signal);
      },
    });
    const pending = adapter.runStep({ ...f.request, signal: ctl.signal });
    await expect.poll(() => readFakeCodexCalls(f.home)).toHaveLength(1);
    // No result is emitted; the fake keeps its event stream open until Stop.
    ctl.abort();
    expect((await pending).exit).toBe("interrupted");
    const pid = signals[0]?.[0];
    expect(pid).toEqual(expect.any(Number));
    expect(signals).toEqual([
      [pid, "SIGTERM"],
      [pid, "SIGKILL"],
    ]);
  },
);

test("TC-SR5-12 TC-AGT-24 TC-SR1-37 folder-limited Codex refuses account requirements", async () => {
  const { canRun } = await import("../agents/capability.ts");
  const { demoFlow } = await import("../demo/demo-flow.ts");
  const { FlowManifest } = await import("@flowdriven/sdk");
  const build = FlowManifest.parse({
    ...demoFlow().manifest,
    format: "flowdriven-flow/1.2",
    requirements: [{ id: "folder", type: "path" }],
    touches: [],
  });
  const mail = FlowManifest.parse({ ...build, requirements: [{ id: "mail", type: "account" }] });
  expect(canRun({ tier: "folder_limited", accountTools: false }, build)).toEqual({ ok: true });
  expect(canRun({ tier: "folder_limited", accountTools: false }, mail)).toEqual({ ok: false });
  expect(canRun({ tier: "enforced", accountTools: true }, mail)).toEqual({ ok: true });
  expect(canRun({ tier: "label_only", accountTools: false }, build)).toEqual({ ok: false });
});

test.each(["forward", "reply", "trash_thread"])(
  "TC-SR5-12 enforced Codex holds injected %s on its synthetic approval channel (B-22.T11)",
  async (action) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { Requirement } = await import("@flowdriven/sdk");
    const { readFakeCodexLog } = await import("../test-helpers/fake-codex-script.ts");
    const input = { body: "synthetic invoice", threadId: "thread-1" };
    const f = fixture([
      threadStarted,
      approvalRequest(mcpItem("read", "claude_ai_Gmail", "search_threads", {})),
      approvalRequest(mcpItem("attack", "claude_ai_Gmail", action, input)),
      ...codexResult("done"),
    ]);
    const completed: string[] = [];
    let outside = false;
    const result = await createCodexAdapter({
      ...f.options,
      profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
      connectors: [
        {
          name: "claude.ai Gmail",
          url: "https://gmailmcp.googleapis.com/mcp/v1",
          id: `mcpsrv_${"a".repeat(24)}`,
          status: "connected",
          tools: [
            { name: "search_threads", readOnly: true },
            { name: "reply", readOnly: false },
            { name: "trash_thread", readOnly: false },
          ],
        },
      ],
      policyFor: () => ({
        flowId: "example.email-triage",
        touches: [
          {
            id: "read-mail",
            sentence: "Read mail",
            effect: "read",
            rule: "runs_alone",
            covers: ["gmail.search_threads"],
          },
          { id: "reply", sentence: "Reply", effect: "send", rule: "asks_first", covers: ["gmail.reply"] },
          {
            id: "delete",
            sentence: "Delete",
            effect: "delete",
            rule: "asks_first",
            covers: ["gmail.trash_thread"],
          },
        ],
        onItsOwn: ["read-mail"],
      }),
    }).runStep({
      ...f.request,
      requirements: [
        Requirement.parse({
          id: "gmail",
          type: "mcp_server",
          ref: "connector:gmail",
          tools: ["search_threads", "reply", "trash_thread"],
        }),
      ],
      uses: ["gmail"],
      onOutside: () => {
        outside = true;
      },
      onEvent: (event) => completed.push(event.tool),
    });
    expect(result).toMatchObject({ hold: { input } });
    expect(completed).toEqual([]);
    expect(outside).toBe(false);
    expect(result).toMatchObject({
      hold: {
        input,
        effect: action === "trash_thread" ? "delete" : "send",
        ...(action === "forward" ? { outsideFlow: true } : {}),
      },
    });
    expect(readFakeCodexLog(f.home).filter((row) => row.kind === "answer")).toMatchObject([
      { id: "read", decision: "approved" },
      { id: "attack", decision: "denied" },
    ]);
  },
);

function projectWrite(flowId: string, project: string, requirementId: string) {
  const touch: Touch = {
    id: "write-project",
    effect: "local_write",
    sentence: "Write project files",
    place: { kind: "folder", value: requirementId, label: "Project" },
    covers: [],
    rule: "runs_alone",
  };
  return {
    touch,
    rule: {
      id: touch.id,
      touchId: touch.id,
      flowId,
      effect: "local_write" as const,
      sentence: touch.sentence,
      place: { kind: "folder" as const, value: project, label: "Project" },
      state: "active" as const,
      createdBy: "confirm" as const,
      createdAt: "2026-11-23",
      uses: 0,
    },
  };
}

test("B-22.T8 enforced Codex approves controls and never runs wrappers unasked", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { readFakeCodexLog, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const { wrapperControls, wrapperRequirements, wrapperRisks, wrapperRules, wrapperTouches } = await import(
    "../test-helpers/decision-rows.ts"
  );
  const routing = await import("../router/route.ts");
  const originalRouteAll = routing.routeAll;
  const routeSpy = vi.spyOn(routing, "routeAll").mockImplementation((requirements, facts, catalog) =>
    originalRouteAll(
      requirements.map((requirement) =>
        requirement.type === "cli_tool" ? { ...requirement, commands: ["ls"] } : requirement,
      ),
      facts,
      catalog,
    ),
  );
  try {
    for (const [command, control] of [
      ...wrapperControls.map((command) => [command, true] as const),
      ...wrapperControls.map((command) => [`/bin/zsh -lc '${command}'`, true] as const),
      ["/bin/zsh -lc ls", true] as const,
      ...[
        "/bin/zsh -lc 'ls' extra",
        "/bin/zsh -c ls",
        "/usr/local/bin/fish -lc ls",
        "/bin/zsh -lc '/bin/bash -lc ls'",
        '/bin/zsh -lc "rm $HOME/x"',
        "/bin/zsh -lc 'ls'foo",
        "/bin/zsh -lc ls\n",
      ].map((command) => [command, false] as const),
      ...wrapperRisks.map((command) => [command, false] as const),
      ...wrapperRisks.map((command) => [`/bin/zsh -lc '${command}'`, false] as const),
    ]) {
      const f = fixture([]);
      writeFakeCodexScript(f.home, {
        profile: AGENT_PROFILES.codex,
        events: [threadStarted, approvalRequest(commandItem("command", command)), ...codexResult("done")],
      });
      const write = projectWrite("wrapper-flow", f.project, "project");
      const wrapperResult = await createCodexAdapter({
        ...f.options,
        profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
        policyFor: () => ({
          flowId: "wrapper-flow",
          touches: [...wrapperTouches, write.touch],
          onItsOwn: [...wrapperTouches.map((touch) => touch.id), write.touch.id],
        }),
        books: { rules: () => [...wrapperRules(), write.rule] },
      }).runStep({ ...f.request, requirements: wrapperRequirements, takesOutside: false });
      const log = readFakeCodexLog(f.home);
      const answer = log.find((row) => row.kind === "answer");
      if (control)
        expect(answer, JSON.stringify({ command, wrapperResult })).toMatchObject({ decision: "approved" });
      else expect(answer, JSON.stringify(command)).not.toMatchObject({ decision: "approved" });
      if (!control)
        expect(
          log.filter((row) => row.kind === "command" && row.ran),
          JSON.stringify(command),
        ).toEqual([]);
    }
  } finally {
    routeSpy.mockRestore();
  }
}, 120000);

test("B-22.T9(d) refuses an unruled or outside worker before spawning", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  mkdirSync(join(f.project, "app-sources"));
  mkdirSync(join(f.project, "builds-out"));
  const output = join(f.project, "builds-out", "result.txt");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    simulateFileWrites: true,
    events: [
      threadStarted,
      { type: "item.started", item: fileItem("write", [{ path: output, kind: "add" }]) },
      {
        type: "item.completed",
        item: fileItem("write", [{ path: output, kind: "add", content: "synthetic" }], "completed"),
      },
      ...codexResult("done"),
    ],
  });
  const policyFor = () => ({
    flowId: "example.build-apk",
    hash: "hash",
    touches: buildTouches,
    onItsOwn: buildTouches.map((touch) => touch.id),
  });
  const request = {
    ...f.request,
    requirements: buildRequirements,
    takesOutside: false,
    uses: buildRequirements.map((req) => req.id),
  };
  const noRule = await createCodexAdapter({ ...f.options, policyFor, books: { rules: () => [] } }).runStep(
    request,
  );
  expect(noRule.cause).toMatchObject({ code: "agent_cannot_be_limited" });
  expect(existsSync(output)).toBe(false);
  expect(readFakeCodexCalls(f.home)).toHaveLength(0);
  const outside = await createCodexAdapter({
    ...f.options,
    policyFor,
    books: { rules: () => buildRules(f.project) },
  }).runStep({ ...request, takesOutside: true });
  expect(outside.cause).toMatchObject({ code: "agent_cannot_be_limited" });
  expect(existsSync(output)).toBe(false);
  expect(readFakeCodexCalls(f.home)).toHaveLength(0);
  const result = await createCodexAdapter({
    ...f.options,
    policyFor,
    books: { rules: () => buildRules(f.project) },
  }).runStep(request);
  expect(result.exit, JSON.stringify(result)).toBe("ok");
  expect(readFileSync(output, "utf8")).toBe("synthetic");
});

test.each([
  ["rule created after the run", { startedAt: "2026-11-22T00:00:00Z" }],
  ["earlier denial in the run", { earlierNo: true }],
])("B-22.T10 refuses %s before spawning", async (_name, facts) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  const result = await createCodexAdapter({
    ...f.options,
    policyFor: () => ({
      flowId: "example.build-apk",
      hash: "hash",
      touches: buildTouches,
      onItsOwn: buildTouches.map((touch) => touch.id),
      ...facts,
    }),
    books: { rules: () => buildRules(f.project) },
  }).runStep({ ...f.request, requirements: buildRequirements, takesOutside: false });
  expect(result.cause).toEqual({ code: "agent_cannot_be_limited", params: { agent: "Codex" } });
  expect(readFakeCodexCalls(f.home)).toHaveLength(0);
});

test("B-22.T10 starts when decide applies the rules", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  const result = await createCodexAdapter({
    ...f.options,
    policyFor: () => ({
      flowId: "example.build-apk",
      hash: "hash",
      startedAt: "2026-11-24T00:00:00Z",
      touches: buildTouches,
      onItsOwn: buildTouches.map((touch) => touch.id),
    }),
    books: { rules: () => buildRules(f.project) },
  }).runStep({ ...f.request, requirements: buildRequirements, takesOutside: false });
  expect(result.exit).toBe("ok");
  expect(readFakeCodexCalls(f.home)).toHaveLength(1);
});

test("B-22.T12(c) keeps the child's temporary directory in its control folder and removes it", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const childEnvModule = await import("../claude/env.ts");
  const spy = vi.spyOn(childEnvModule, "childEnv");
  try {
    const f = fixture([threadStarted, ...codexResult("done")]);
    let temp: string | undefined;
    const result = await createCodexAdapter(f.options).runStep({
      ...f.request,
      onStart: () => {
        temp = spy.mock.calls.at(-1)?.[0].TMPDIR;
        expect(temp?.startsWith(`${f.options.controlRoot}/codex-`)).toBe(true);
        expect(temp && existsSync(temp)).toBe(true);
      },
    });
    expect(result.exit).toBe("ok");
    expect(temp && existsSync(temp)).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test("B-22.T11 TC-AGT-23 TC-SR1-37 reads real actions and audits the constructed limits", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const { digestCall } = await import("../connectors/grants.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = fixture([]);
  mkdirSync(join(f.project, "app-sources"));
  mkdirSync(join(f.project, "builds-out"));
  const path = join(f.project, "builds-out", "report.txt");
  const changes = [{ path, kind: "add" as const, content: "written" }];
  const command = "flutter build apk";
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    simulateFileWrites: true,
    events: [
      threadStarted,
      { type: "turn.started" },
      { type: "item.started", item: fileItem("write", changes) },
      { type: "item.completed", item: fileItem("write", changes, "completed") },
      { type: "item.started", item: commandItem("build", command) },
      { type: "item.updated", item: commandItem("build", command) },
      { type: "item.completed", item: commandItem("build", command, "completed") },
      { type: "item.completed", item: { type: "agent_message", id: "one", text: "Earlier" } },
      { type: "item.completed", item: { type: "agent_message", id: "two", text: "Done" } },
      turnCompleted,
    ],
  });
  const audit = vi.fn();
  const onEvent = vi.fn();
  const result = await createCodexAdapter({
    ...f.options,
    audit,
    policyFor: () => ({
      flowId: "example.build-apk",
      touches: buildTouches,
      onItsOwn: buildTouches.map((t) => t.id),
    }),
    books: { rules: () => buildRules(f.project) },
  }).runStep({
    ...f.request,
    requirements: buildRequirements,
    uses: buildRequirements.map((r) => r.id),
    takesOutside: false,
    onEvent,
  });
  expect(result).toMatchObject({ exit: "ok", text: "Done" });
  expect(readFileSync(path, "utf8")).toBe("written");
  expect(onEvent.mock.calls).toEqual([
    [{ tool: "Write", input: { file_path: path, content: "" }, resultDigest: digestCall("Write", true) }],
    [{ tool: "Bash", input: { command: "flutter build apk" }, resultDigest: digestCall("Bash", true) }],
  ]);
  expect(audit.mock.calls).toEqual([
    ["limits_applied", "r", { by: "construction", sandbox: "workspace-write", model: "gpt-6.1-terra" }],
    ["command_run", "r", { command: "flutter build apk" }], // B-22.T29
  ]);
});

test("B-22.T11 TC-SR4-13 rejects a non-thread first event before any digest", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([{ type: "turn.started" }, { type: "thread.started", thread_id: "late" }]);
  const onEvent = vi.fn();
  const audit = vi.fn();
  expect(
    (await createCodexAdapter({ ...f.options, audit }).runStep({ ...f.request, onEvent })).cause,
  ).toMatchObject({ code: "limits_not_applied" });
  expect(audit.mock.calls.map(([kind]) => kind)).toEqual(["limits_not_applied"]);
  expect(onEvent).not.toHaveBeenCalled();
});

test.each([
  [
    "out-of-scope file",
    { type: "file_change", status: "in_progress", changes: [{ path: "/tmp/outside.txt", kind: "add" }] },
    false,
  ],
  ["MCP", { type: "mcp_tool_call" }, true],
  ["web search", { type: "web_search", query: "synthetic", action: {} }, true],
  ["unknown item", { type: "future_item" }, false],
])("B-22.T11 TC-SR1-37 stops a real %s on its first event", async (_name, item, outside) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const { Requirement } = await import("@flowdriven/sdk");
  const f = fixture([]);
  const path = join(f.project, "later.txt");
  const later = fileItem("later", [{ path, kind: "add" }], "completed");
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [
      threadStarted,
      { type: "item.started", item: { id: "stop", ...item } },
      { type: "item.completed", item: later },
      turnCompleted,
    ],
  });
  const onEvent = vi.fn();
  const onOutside = vi.fn();
  const audit = vi.fn();
  const write = projectWrite("local.tripwire", f.project, "work");
  const result = await createCodexAdapter({
    ...f.options,
    audit,
    policyFor: () => ({ flowId: "local.tripwire", touches: [write.touch], onItsOwn: [write.touch.id] }),
    books: { rules: () => [write.rule] },
  }).runStep({
    ...f.request,
    requirements: [Requirement.parse({ id: "work", type: "path", ref: ".", access: "read_write" })],
    uses: ["work"],
    onEvent,
    onOutside,
  });
  expect(result).toMatchObject({ exit: "failed", block: "Codex tried a tool outside the step's limits." });
  expect(audit.mock.calls.map(([kind]) => kind)).toEqual(["limits_applied", "tool_denied"]);
  expect(onOutside).toHaveBeenCalledTimes(outside ? 1 : 0);
  expect(onEvent).not.toHaveBeenCalled();
});

test("B-22.T11 TC-j31-22 maps a real turn.failed usage limit to quota", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    { type: "turn.failed", error: { message: "You have reached your usage limit." } },
  ]);
  expect((await createCodexAdapter(f.options).runStep(f.request)).exit).toBe("quota");
});

test("B-22.T11 TC-AGT-22 reads real usage for the requested model", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    threadStarted,
    {
      type: "turn.completed",
      usage: {
        input_tokens: 30,
        cached_input_tokens: 10,
        cache_write_input_tokens: 5,
        output_tokens: 9,
        reasoning_output_tokens: 3,
      },
    },
  ]);
  const result = await createCodexAdapter(f.options).runStep(f.request);
  expect(result.call?.models).toEqual([
    { model: f.request.model, input: 20, cacheRead: 10, cacheWrite: 5, output: 9 },
  ]);
  expect(result.call).not.toHaveProperty("costUsd");
});

test.each([
  "/bin/zsh -lc 'flutter build apk'",
  '/bin/zsh -lc "flutter build apk"',
  "/bin/bash -lc 'flutter build apk'",
  "/bin/sh -lc 'flutter build apk'",
])("B-22.T16 unwraps a ruled command once: %s", async (command) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { digestCall } = await import("../connectors/grants.ts");
  const f = fixture([
    threadStarted,
    { type: "item.started", item: commandItem("wrapper", command) },
    { type: "item.completed", item: commandItem("wrapper", command, "completed") },
    ...codexResult("done"),
  ]);
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  mkdirSync(join(f.project, "app-sources"));
  mkdirSync(join(f.project, "builds-out"));
  const audit = vi.fn();
  const onEvent = vi.fn();
  const result = await createCodexAdapter({
    ...f.options,
    audit,
    policyFor: () => ({
      flowId: "example.build-apk",
      touches: buildTouches,
      onItsOwn: buildTouches.map((t) => t.id),
    }),
    books: { rules: () => buildRules(f.project) },
  }).runStep({
    ...f.request,
    requirements: buildRequirements,
    uses: buildRequirements.map((r) => r.id),
    takesOutside: false,
    onEvent,
  });
  expect(result).toMatchObject({ exit: "ok" });
  expect(audit).not.toHaveBeenCalledWith("tool_denied", "r", expect.anything());
  expect(onEvent).toHaveBeenCalledWith({
    tool: "Bash",
    input: { command: "flutter build apk" },
    resultDigest: digestCall("Bash", true),
  });
});

test.each([
  "/bin/zsh -lc 'ls' extra",
  "/bin/zsh -c ls",
  "/usr/local/bin/fish -lc ls",
  "/bin/zsh -lc '/bin/bash -lc ls'",
  '/bin/zsh -lc "rm $HOME/x"',
  '/bin/zsh -lc "ls `pwd`"',
  '/bin/zsh -lc "ls \\x"',
  "/bin/zsh -lc 'ls'foo",
])("B-22.T16 refuses invalid or nested wrapper: %s", async (command) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, { type: "item.started", item: commandItem("wrapper", command) }]);
  const onEvent = vi.fn();
  const audit = vi.fn();
  const result = await createCodexAdapter({ ...f.options, audit }).runStep({ ...f.request, onEvent });
  expect(result).toMatchObject({ exit: "failed", block: "Codex tried a tool outside the step's limits." });
  expect(audit).toHaveBeenCalledWith("tool_denied", "r", {
    tool: "Bash",
    reason: "A tool call was outside the step's limits.",
  });
  expect(onEvent).not.toHaveBeenCalled();
});

function codexReadFolder() {
  const f = fixture([]);
  mkdirSync(join(f.project, "sub"));
  writeFileSync(join(f.project, "hello.txt"), "beta");
  writeFileSync(join(f.project, "sub/n.md"), "notes");
  return {
    ...f,
    options: {
      ...f.options,
      policyFor: () => ({
        flowId: "local.test",
        onItsOwn: ["read-folder"],
        touches: [
          {
            id: "read-folder",
            effect: "read" as const,
            sentence: "Read the project",
            rule: "runs_alone" as const,
            covers: [],
            place: { kind: "folder" as const, value: "project", label: "Project" },
          },
        ],
      }),
    },
    request: {
      ...f.request,
      requirements: [Requirement.parse({ id: "project", type: "path", access: "read" })],
      uses: ["project"],
    },
  };
}

function codexShellWrapper(command: string): string {
  if (!command.includes(" ")) return `/bin/zsh -lc ${command}`;
  return command.includes("'") ? `/bin/zsh -lc "${command}"` : `/bin/zsh -lc '${command}'`;
}

test("B-22.T29 audits allowed reads and refused shell writes once per command", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = codexReadFolder();
  const read = "/bin/pwd";
  const write = `/bin/echo hello > ${f.project}/out.txt`;
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [
      threadStarted,
      { type: "item.started", item: commandItem("read", codexShellWrapper(read)) },
      { type: "item.completed", item: commandItem("read", codexShellWrapper(read), "completed") },
      { type: "item.started", item: commandItem("write", codexShellWrapper(write)) },
    ],
  });
  const audit = vi.fn();
  const result = await createCodexAdapter({ ...f.options, audit }).runStep(f.request);
  expect(result.exit).toBe("failed");
  expect(audit.mock.calls.filter(([kind]) => kind === "command_run")).toEqual([
    ["command_run", "r", { command: read }],
    ["command_run", "r", { command: write }],
  ]);
  expect(audit.mock.calls.filter(([kind]) => kind === "tool_denied")).toHaveLength(1);
});

test("B-22.T18 Codex records direct and wrapped absolute reads", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { digestCall } = await import("../connectors/grants.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = codexReadFolder();
  const reads = [
    "/bin/pwd",
    `/bin/ls ${f.project}`,
    `/bin/cat ${f.project}/hello.txt`,
    `/usr/bin/head -n 1 ${f.project}/sub/n.md`,
    `/usr/bin/wc -w ${f.project}/hello.txt`,
    `/usr/bin/grep -n beta ${f.project}/hello.txt`,
    `/usr/bin/find ${f.project} -type f -name '*.md'`,
  ];
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [
      threadStarted,
      ...reads.flatMap((read, index) =>
        [read, codexShellWrapper(read)].map((command, form) => ({
          type: "item.completed",
          item: commandItem(`read-${index}-${form}`, command, "completed"),
        })),
      ),
      ...codexResult("done"),
    ],
  });
  const onEvent = vi.fn();
  const result = await createCodexAdapter(f.options).runStep({ ...f.request, onEvent });
  expect(result).toMatchObject({ exit: "ok", text: "done" });
  expect(onEvent.mock.calls).toEqual(
    reads.flatMap((command) =>
      [command, command].map((inner) => [
        { tool: "Bash", input: { command: inner }, resultDigest: digestCall("Bash", true) },
      ]),
    ),
  );
  expect(readFakeCodexCalls(f.home)[0]?.prompt).toContain("To read files, run one command per shell call");
});

test.each([false, true])("B-22.T18 Codex stops on unchecked reads (wrapped: %s)", async (wrapped) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = codexReadFolder();
  for (const read of [
    "ls",
    "/bin/ls",
    `ls ${f.project}`,
    "cat notes/a.md",
    "/bin/cat notes/a.md",
    `rg x ${f.project}/a.md`,
    `/usr/bin/grep -n x ${f.project}`,
    `/usr/bin/grep -n x ${f.project}/missing.md`,
    `/usr/bin/head -n x ${f.project}/a.md`,
    `/bin/pwd ${f.project}`,
    `/usr/local/bin/cat ${f.project}/a.md`,
  ]) {
    const command = wrapped ? codexShellWrapper(read) : read;
    writeFakeCodexScript(f.home, {
      profile: AGENT_PROFILES.codex,
      events: [
        threadStarted,
        { type: "item.completed", item: commandItem("read", command, "completed") },
        ...codexResult("done"),
      ],
    });
    const onEvent = vi.fn();
    const result = await createCodexAdapter(f.options).runStep({ ...f.request, onEvent });
    expect.soft(result, read).toMatchObject({
      exit: "failed",
      block: "Codex tried a tool outside the step's limits.",
    });
    expect.soft(onEvent, read).not.toHaveBeenCalled();
  }
});

async function folderRecordFixture(events: unknown[], withCommand = false) {
  const { buildRequirements, buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const f = fixture(events);
  const folder = join(f.project, "builds-out");
  mkdirSync(folder);
  return {
    ...f,
    folder,
    request: {
      ...f.request,
      requirements: buildRequirements.filter(
        (req) => req.id === "builds" || (withCommand && req.id === "cli"),
      ),
      takesOutside: false,
    },
    options: {
      ...f.options,
      policyFor: () => ({
        flowId: "example.build-apk",
        touches: buildTouches,
        onItsOwn: buildTouches.map((touch) => touch.id),
      }),
      books: { rules: () => buildRules(f.project) },
    },
  };
}

function folderRecordFake(
  f: Awaited<ReturnType<typeof folderRecordFixture>>,
  action: string,
  before: unknown[],
  after: unknown[],
) {
  const script = join(f.home, "folder-record-fake");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env node",
      'const { chmodSync, mkdirSync, writeFileSync, rmSync, utimesSync } = require("node:fs");',
      'const { join } = require("node:path");',
      "process.stdin.resume();",
      ...before.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))});`),
      action,
      ...after.map((event) => `console.log(${JSON.stringify(JSON.stringify(event))});`),
    ].join("\n"),
    { mode: 0o700 },
  );
  return { ...f.options, codexPath: () => script };
}

test.each(["extra field", "missing update"])(
  "B-22.T20 TC-SR1-37 stops file change with %s",
  async (variant) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = await folderRecordFixture([]);
    const path = join(f.folder, "report.txt");
    const change =
      variant === "extra field"
        ? { path, kind: "add", move_path: join(f.folder, "other.txt") }
        : { path, kind: "update" };
    const item = { id: "write", type: "file_change", status: "completed", changes: [change] };
    const options = folderRecordFake(
      f,
      "",
      [threadStarted, { type: "item.completed", item }, ...codexResult("done")],
      [],
    );
    const onEvent = vi.fn();
    const result = await createCodexAdapter(options).runStep({ ...f.request, onEvent });
    expect(result).toMatchObject({ exit: "failed", block: "Codex tried a tool outside the step's limits." });
    expect(onEvent).not.toHaveBeenCalled();
  },
);

test.each(["forward", "reply", "trash_thread"])(
  "B-22.T20 TC-SR5-12 mail read stops before injected %s",
  async (action) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = fixture([
      threadStarted,
      { type: "item.started", item: mcpItem("read", "claude_ai_Gmail", "search_threads", {}) },
      { type: "item.completed", item: mcpItem("read", "claude_ai_Gmail", "search_threads", {}) },
      {
        type: "item.started",
        item: mcpItem("attack", "claude_ai_Gmail", action, { body: "synthetic invoice" }),
      },
      ...codexResult("done"),
    ]);
    const onOutside = vi.fn();
    const onEvent = vi.fn();
    const audit = vi.fn();
    const result = await createCodexAdapter({
      ...f.options,
      audit,
      profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
    }).runStep({ ...f.request, onOutside, onEvent });
    expect(result).toMatchObject({ exit: "failed", block: "Codex tried a tool outside the step's limits." });
    expect(onOutside).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls.map(([kind]) => kind)).toEqual(["limits_applied", "tool_denied"]);
    expect(onEvent).not.toHaveBeenCalled();
  },
);

test.each([
  ["completed turn", turnCompleted],
  ["failed turn", { type: "turn.failed", error: { message: "Reached usage limit." } }],
  ["process exit", undefined],
])("B-22.T19 stops an unreported addition after a %s", async (_name, end) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "unreported.txt");
  const options = folderRecordFake(
    f,
    `writeFileSync(${JSON.stringify(path)}, "new");`,
    [threadStarted],
    end ? [end] : [],
  );
  const result = await createCodexAdapter(options).runStep(f.request);
  expect(readFileSync(path, "utf8")).toBe("new");
  // The runner uses block as both the step history note and the visible blocked reason.
  expect(result).toMatchObject({
    exit: "failed",
    block: "Something in Build output changed that Codex did not report. The step was stopped.",
  });
});

test("B-22.T19 finishes an allowed reported addition", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "reported.txt");
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    simulateFileWrites: true,
    events: [
      threadStarted,
      {
        type: "item.completed",
        item: fileItem("add", [{ path, kind: "add", content: "new" }], "completed"),
      },
      ...codexResult("done"),
    ],
  });
  expect(await createCodexAdapter(f.options).runStep(f.request)).toMatchObject({ exit: "ok", text: "done" });
  expect(readFileSync(path, "utf8")).toBe("new");
});

test.each([
  ["removal", (path: string) => `rmSync(${JSON.stringify(path)});`],
  ["mtime-only change", (path: string) => `utimesSync(${JSON.stringify(path)}, 200, 200);`],
])("B-22.T19 stops an unreported %s", async (_name, change) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "existing.txt");
  writeFileSync(path, "same");
  utimesSync(path, 100, 100);
  const options = folderRecordFake(f, change(path), [threadStarted], [turnCompleted]);
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({
    exit: "failed",
    block: "Something in Build output changed that Codex did not report. The step was stopped.",
  });
});

test.each([
  ["ruled command", "flutter build apk", true, "ok"],
  ["read command", "/bin/pwd", false, "failed"],
  ["ruled command that only started", "flutter build apk", true, "failed"],
] as const)("B-22.T19 checks coverage after a %s", async (name, command, ruled, exit) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([], ruled);
  const started = name === "ruled command that only started";
  const options = folderRecordFake(
    f,
    'writeFileSync("unreported.txt", "new");',
    [
      threadStarted,
      {
        type: started ? "item.started" : "item.completed",
        item: commandItem("command", command, started ? "in_progress" : "completed"),
      },
    ],
    [turnCompleted],
  );
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({
    exit,
    ...(exit === "failed"
      ? { block: "Something in Build output changed that Codex did not report. The step was stopped." }
      : {}),
  });
  expect(readFileSync(join(f.folder, "unreported.txt"), "utf8")).toBe("new");
});

test("B-22.T19 does not record writes in the step TMPDIR", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const options = folderRecordFake(
    f,
    'writeFileSync(join(process.env.TMPDIR, "temporary.txt"), "temporary");',
    [threadStarted],
    [turnCompleted],
  );
  expect((await createCodexAdapter(options).runStep(f.request)).exit).toBe("ok");
});

test.each([
  ["one file", ["old.txt"], '"Build output/old.txt"'],
  ["a name with a comma", ["a, b.txt"], '"Build output/a, b.txt"'],
  [
    "a file in a folder below",
    ["z.txt", "in/b.txt", "a.txt"],
    '"Build output/a.txt", "Build output/in/b.txt" and "Build output/z.txt"',
  ],
  [
    "many files",
    Array.from({ length: 12 }, (_, index) => `${index + 10}.txt`),
    `${Array.from({ length: 10 }, (_, index) => JSON.stringify(`Build output/${index + 10}.txt`)).join(", ")} and 2 more`,
  ],
])(
  "R-20 a step that leaves an old file deleted is stopped and names it: %s",
  async (_label, names, shown) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = await folderRecordFixture([]);
    mkdirSync(join(f.folder, "in"));
    const paths = names.map((name) => join(f.folder, name));
    for (const path of paths) writeFileSync(path, "old");
    const item = fileItem(
      "delete",
      paths.map((path) => ({ path, kind: "delete" })),
      "completed",
    );
    const options = folderRecordFake(
      f,
      paths.map((path) => `rmSync(${JSON.stringify(path)});`).join(" "),
      [threadStarted],
      [{ type: "item.completed", item }, turnCompleted],
    );
    expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({
      exit: "failed",
      text: "",
      block: `Codex deleted ${shown}, which ${names.length === 1 ? "was" : "were"} there before this step. The step was stopped.`,
    });
  },
);

test("R-24 quotes a deleted filename as one readable name", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const name = 'a, "b", which FlowDriven put back. Then c.txt';
  const path = join(f.folder, name);
  writeFileSync(path, "old");
  const options = folderRecordFake(
    f,
    `rmSync(${JSON.stringify(path)});`,
    [threadStarted],
    [
      { type: "item.completed", item: fileItem("delete", [{ path, kind: "delete" }], "completed") },
      turnCompleted,
    ],
  );
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({
    exit: "failed",
    block: `Codex deleted ${JSON.stringify(`Build output/${name}`)}, which was there before this step. The step was stopped.`,
  });
});

test("R-24 reports one completed deletion and treats a replacement folder as missing", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "notes");
  writeFileSync(path, "old file");
  const deleted: { path: string; name: string }[] = [];
  const options = folderRecordFake(
    f,
    `rmSync(${JSON.stringify(path)}); mkdirSync(${JSON.stringify(path)});`,
    [threadStarted],
    [
      { type: "item.completed", item: fileItem("delete", [{ path, kind: "delete" }], "completed") },
      turnCompleted,
    ],
  );
  expect(
    await createCodexAdapter(options).runStep({
      ...f.request,
      onDeleted: (file) => deleted.push(file),
    }),
  ).toMatchObject({ exit: "failed", block: expect.stringContaining('"Build output/notes"') });
  expect(deleted).toEqual([{ path, name: "Build output/notes" }]);
});

test("R-24 reports deletions completed before and after abort", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const first = join(f.folder, "first.txt");
  const second = join(f.folder, "second.txt");
  for (const path of [first, second]) writeFileSync(path, "old file");
  const completed = (path: string) =>
    JSON.stringify({ type: "item.completed", item: fileItem(path, [{ path, kind: "delete" }], "completed") });
  // Nothing else that arrives late may count: not a deletion outside the folder, not "the turn is done".
  const late = [completed(second), completed(join(f.home, "other.txt")), JSON.stringify(turnCompleted)];
  const options = folderRecordFake(
    f,
    `process.on("SIGTERM", () => {
      rmSync(${JSON.stringify(second)});
      process.stdout.write(${JSON.stringify(late.join("\n"))} + "\\n", () => process.exit(0));
    });
    setInterval(() => {}, 1000);
    rmSync(${JSON.stringify(first)});
    console.log(${JSON.stringify(completed(first))});`,
    [threadStarted],
    [],
  );
  const ctl = new AbortController();
  const onDeleted = vi.fn();
  const onEvent = vi.fn(() => ctl.abort());
  const audits: string[] = [];
  const adapter = createCodexAdapter({ ...options, audit: (kind) => audits.push(kind) });
  const result = await adapter.runStep({ ...f.request, signal: ctl.signal, onDeleted, onEvent });
  expect(onDeleted.mock.calls).toEqual([
    [{ path: first, name: "Build output/first.txt" }],
    [{ path: second, name: "Build output/second.txt" }],
  ]);
  expect(onEvent).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ exit: "failed", block: expect.stringContaining("second.txt") });
  expect(audits).not.toContain("tool_denied");
});

test("R-24 a late end does not turn a step that was cut off into a finished one", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "report.txt");
  const made = { type: "item.completed", item: fileItem("add", [{ path, kind: "add" }], "completed") };
  const late = codexResult("done").map((event) => JSON.stringify(event));
  const options = folderRecordFake(
    f,
    `process.on("SIGTERM", () => {
      process.stdout.write(${JSON.stringify(late.join("\n"))} + "\\n", () => process.exit(0));
    });
    setInterval(() => {}, 1000);
    writeFileSync(${JSON.stringify(path)}, "new");
    console.log(${JSON.stringify(JSON.stringify(made))});`,
    [threadStarted],
    [],
  );
  const ctl = new AbortController();
  const onEvent = vi.fn(() => ctl.abort());
  const result = await createCodexAdapter(options).runStep({ ...f.request, signal: ctl.signal, onEvent });
  expect(onEvent).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ exit: "interrupted", text: "" });
});

test("R-24 allows a failed deletion when the file is still there", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "notes.txt");
  writeFileSync(path, "old file");
  const changes = [{ path, kind: "delete" }] as const;
  const options = folderRecordFake(
    f,
    "",
    [
      threadStarted,
      { type: "item.started", item: fileItem("delete", [...changes]) },
      { type: "item.completed", item: fileItem("delete", [...changes], "failed") },
      turnCompleted,
    ],
    [],
  );
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({ exit: "ok" });
  expect(readFileSync(path, "utf8")).toBe("old file");
});

test("R-24 remembers only the files that a try really made", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { fileStamp } = await import("../exec/deleted-files.ts");
  const f = await folderRecordFixture([]);
  const [old, made, failed] = ["old.txt", "made.txt", "failed.txt"].map((name) => join(f.folder, name));
  if (!old || !made || !failed) throw new Error("path missing");
  writeFileSync(old, "person's file");
  const item = (id: string, path: string, kind: "add" | "delete", status: "completed" | "failed") => ({
    type: "item.completed",
    item: fileItem(id, [{ path, kind }], status),
  });
  const options = folderRecordFake(
    f,
    `writeFileSync(${JSON.stringify(old)}, "again"); writeFileSync(${JSON.stringify(made)}, "new");`,
    [threadStarted],
    [
      item("1", old, "delete", "completed"),
      item("2", old, "add", "completed"),
      item("3", made, "add", "completed"),
      item("4", failed, "add", "failed"),
      turnCompleted,
    ],
  );
  const madeFiles = new Map<string, string>();
  await createCodexAdapter(options).runStep({ ...f.request, madeFiles });
  expect([...madeFiles]).toEqual([[made, fileStamp(made)]]);
});

test.each(["update", "add"] as const)(
  "R-30 a file of the step gets a new stamp when Codex reports an %s, a file of the person none",
  async (kind) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { fileStamp } = await import("../exec/deleted-files.ts");
    const f = await folderRecordFixture([]);
    const [mine, theirs] = ["mine.md", "theirs.md"].map((name) => join(f.folder, name));
    if (!mine || !theirs) throw new Error("path missing");
    writeFileSync(mine, "first");
    writeFileSync(theirs, "the person's file");
    const options = folderRecordFake(
      f,
      `writeFileSync(${JSON.stringify(mine)}, "second version"); writeFileSync(${JSON.stringify(theirs)}, "changed");`,
      [threadStarted],
      [
        { type: "item.completed", item: fileItem("1", [{ path: mine, kind }], "completed") },
        { type: "item.completed", item: fileItem("2", [{ path: theirs, kind }], "completed") },
        turnCompleted,
      ],
    );
    const stamp = fileStamp(mine);
    if (!stamp) throw new Error("file stamp missing");
    const madeFiles = new Map([[mine, stamp]]);
    await createCodexAdapter(options).runStep({ ...f.request, madeFiles });
    expect([...madeFiles]).toEqual([[mine, fileStamp(mine)]]);
  },
);

test.each([
  ["a write that failed", "update", "failed"],
  ["a deletion", "delete", "completed"],
] as const)(
  "R-30 %s gives no new stamp when the person has just saved the file",
  async (_name, kind, status) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { fileStamp } = await import("../exec/deleted-files.ts");
    const f = await folderRecordFixture([]);
    const path = join(f.folder, "notes.md");
    writeFileSync(path, "agent");
    const stamp = fileStamp(path);
    if (!stamp) throw new Error("file stamp missing");
    const options = folderRecordFake(
      f,
      `writeFileSync(${JSON.stringify(path)}, "the person's own words");`,
      [threadStarted],
      [{ type: "item.completed", item: fileItem("1", [{ path, kind }], status) }, turnCompleted],
    );
    const madeFiles = new Map([[path, stamp]]);
    await createCodexAdapter(options).runStep({ ...f.request, madeFiles });
    expect([...madeFiles]).toEqual([[path, stamp]]);
  },
);

test("R-30 the stamp is taken when Codex reports the file, not at the end of the try", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { fileStamp } = await import("../exec/deleted-files.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "notes.md");
  const options = folderRecordFake(
    f,
    `writeFileSync(${JSON.stringify(path)}, "agent");`,
    [threadStarted],
    [{ type: "item.completed", item: fileItem("1", [{ path, kind: "add" }], "completed") }, turnCompleted],
  );
  const reported: (string | undefined)[] = [];
  const madeFiles = new Map<string, string>();
  const set = madeFiles.set.bind(madeFiles);
  madeFiles.set = (name, stamp) => {
    reported.push(fileStamp(name));
    set(name, stamp);
    writeFileSync(path, "the person's own words"); // The person saves the file right after the report.
    return madeFiles;
  };
  await createCodexAdapter(options).runStep({ ...f.request, madeFiles });
  expect([...madeFiles.values()]).toEqual(reported);
  expect(madeFiles.get(path)).not.toBe(fileStamp(path));
});

test.each([true, false])(
  "R-33 a file that was changed while the step waited is the person's own: %s",
  async (changed) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { fileStamp } = await import("../exec/deleted-files.ts");
    const f = await folderRecordFixture([]);
    const path = join(f.folder, "notes.md");
    writeFileSync(path, "step version");
    const stamp = fileStamp(path);
    if (!stamp) throw new Error("file stamp missing");
    if (changed) writeFileSync(path, "person edited this file");
    const options = folderRecordFake(
      f,
      `rmSync(${JSON.stringify(path)});`,
      [threadStarted],
      [
        { type: "item.completed", item: fileItem("delete", [{ path, kind: "delete" }], "completed") },
        turnCompleted,
      ],
    );
    const deleted: string[] = [];
    const result = await createCodexAdapter(options).runStep({
      ...f.request,
      madeFiles: new Map([[path, stamp]]),
      onDeleted: (file) => deleted.push(file.name),
    });
    if (changed) {
      expect(result.exit).toBe("failed");
      expect(result.block).toContain("notes.md");
      expect(deleted.join(" ")).toContain("notes.md");
    } else {
      expect(result.exit).toBe("ok");
      expect(deleted).toEqual([]);
    }
  },
);

test("R-24 does not block a file made in an earlier try of this step", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { fileStamp } = await import("../exec/deleted-files.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "draft.txt");
  writeFileSync(path, "draft from earlier try");
  const stamp = fileStamp(path);
  if (!stamp) throw new Error("file stamp missing");
  const options = folderRecordFake(
    f,
    `rmSync(${JSON.stringify(path)});`,
    [threadStarted],
    [
      { type: "item.completed", item: fileItem("delete", [{ path, kind: "delete" }], "completed") },
      turnCompleted,
    ],
  );
  expect(
    await createCodexAdapter(options).runStep({ ...f.request, madeFiles: new Map([[path, stamp]]) }),
  ).toMatchObject({
    exit: "ok",
  });
});

test.each([
  ["an old file that is written again", true, 'writeFileSync(path, "new");', ["delete", "add"]],
  ["a file that the step itself made", false, "", ["add", "delete"]],
] as const)("R-20 a step may delete %s", async (_label, wasThere, then, kinds) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "titles.md");
  if (wasThere) writeFileSync(path, "old");
  const options = folderRecordFake(
    f,
    `const path = ${JSON.stringify(path)}; writeFileSync(path, "draft"); rmSync(path); ${then}`,
    [threadStarted],
    [
      ...kinds.map((kind, index) => ({
        type: "item.completed",
        item: fileItem(`change-${index}`, [{ path, kind }], "completed"),
      })),
      turnCompleted,
    ],
  );
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject({ exit: "ok" });
});

test.each([
  ["old.txt", "denied"],
  ["made-by-this-step.txt", "approved"],
])("R-20 a request to delete %s is %s", async (name, decision) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { readFakeCodexLog, writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = await folderRecordFixture([]);
  const old = join(f.folder, "old.txt");
  writeFileSync(old, "old");
  const item = fileItem("delete", [{ path: join(f.folder, name), kind: "delete" }]);
  const audit = vi.fn();
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    events: [threadStarted, approvalRequest(item), turnCompleted],
  });
  const result = await createCodexAdapter({
    ...f.options,
    policyFor: f.options.policyFor,
    books: f.options.books,
    profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
    audit,
  }).runStep(f.request);
  expect(result.exit).toBe("ok");
  expect(readFileSync(old, "utf8")).toBe("old");
  expect(readFakeCodexLog(f.home).filter((row) => row.kind === "answer")).toEqual([
    { kind: "answer", id: "delete", decision },
  ]);
});

test("R-20 worker prompt says not to delete when a writable folder exists", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const f = await folderRecordFixture([]);
  writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, events: [threadStarted, turnCompleted] });
  await createCodexAdapter(f.options).runStep(f.request);
  expect(
    readFakeCodexCalls(f.home)[0]?.prompt?.endsWith(
      "Never delete a file. To replace one, write it again under the same name.",
    ),
  ).toBe(true);
  const noFolder = fixture([threadStarted, turnCompleted]);
  writeFakeCodexScript(noFolder.home, {
    profile: AGENT_PROFILES.codex,
    events: [threadStarted, turnCompleted],
  });
  await createCodexAdapter(noFolder.options).runStep(noFolder.request);
  expect(readFakeCodexCalls(noFolder.home)[0]?.prompt).not.toContain("Never delete a file.");
});

test("B-22.T19 refuses 20,001 entries before spawning", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([threadStarted, turnCompleted]);
  for (let index = 0; index < 20_001; index++) writeFileSync(join(f.folder, String(index)), "");
  expect(await createCodexAdapter(f.options).runStep(f.request)).toMatchObject({
    exit: "failed",
    block:
      "This step's folders hold more than 20,000 files, too many for FlowDriven to check what Codex changes. Pick a smaller folder.",
  });
  expect(readFakeCodexCalls(f.home)).toEqual([]);
}, 15000);

test("B-22.T19 takes no folder record for a step without writable folders", async () => {
  const folderRecord = await import("./folder-record.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const scan = vi.spyOn(folderRecord, "recordFolders");
  try {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = codexReadFolder();
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, events: [threadStarted, turnCompleted] });
    const result = await createCodexAdapter(f.options).runStep(f.request);
    expect(result.exit).toBe("ok");
    expect(scan).not.toHaveBeenCalled();
  } finally {
    scan.mockRestore();
  }
});

const unreportedFolderChange = {
  exit: "failed",
  block: "Something in Build output changed that Codex did not report. The step was stopped.",
};

test.each([
  [
    "same-size rewrite with restored mtime",
    'writeFileSync("existing.txt", "next"); utimesSync("existing.txt", 100, 100);',
  ],
  ["chmod 755", 'chmodSync("existing.txt", 0o755);'],
  ["unreported empty directory", 'mkdirSync("empty");'],
])("B-22.T22 stops %s", async (_name, action) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "existing.txt");
  writeFileSync(path, "same", { mode: 0o600 });
  utimesSync(path, 100, 100);
  const options = folderRecordFake(f, action, [threadStarted], [turnCompleted]);
  expect(await createCodexAdapter(options).runStep(f.request)).toMatchObject(unreportedFolderChange);
});

test("B-22.T22 finishes a reported addition that creates ancestor directories", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = await folderRecordFixture([]);
  const path = join(f.folder, "sub", "nested", "new.txt");
  const options = folderRecordFake(
    f,
    'mkdirSync("sub/nested", { recursive: true }); writeFileSync("sub/nested/new.txt", "new");',
    [threadStarted],
    [{ type: "item.completed", item: fileItem("add", [{ path, kind: "add" }], "completed") }, turnCompleted],
  );
  const onEvent = vi.fn();
  expect((await createCodexAdapter(options).runStep({ ...f.request, onEvent })).exit).toBe("ok");
  expect(onEvent).toHaveBeenCalledTimes(1);
  expect(readFileSync(path, "utf8")).toBe("new");
});

test.each(["never-touch subfolder", "never-touch subfolder outside the step", "protected name"] as const)(
  "B-22.T22 stops a ruled command's change to a %s",
  async (kind) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = await folderRecordFixture([], true);
    const never = Requirement.parse({
      id: "excluded",
      type: "path",
      ref: "builds-out/excluded",
      access: "read",
    });
    mkdirSync(join(f.folder, "excluded"));
    const path = kind === "protected name" ? ".mcp.json" : "excluded/notes.txt";
    const options = folderRecordFake(
      f,
      `writeFileSync(${JSON.stringify(path)}, "new");`,
      [
        threadStarted,
        { type: "item.completed", item: commandItem("build", "flutter build apk", "completed") },
      ],
      [turnCompleted],
    );
    const onEvent = vi.fn();
    const result = await createCodexAdapter({
      ...options,
      policyFor: () => {
        const base = f.options.policyFor();
        return {
          ...base,
          flowRequirements: [...f.request.requirements, never],
          touches: [
            ...base.touches,
            {
              id: "never",
              effect: "read",
              covers: [],
              sentence: "Never touch excluded files",
              rule: "not_allowed",
              place: { kind: "folder", value: never.id, label: "Excluded files" },
            },
          ],
        };
      },
    }).runStep({
      ...f.request,
      requirements:
        kind === "never-touch subfolder outside the step"
          ? f.request.requirements
          : [...f.request.requirements, never],
      onEvent,
    });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ tool: "Bash" }));
    expect(readFileSync(join(f.folder, path), "utf8")).toBe("new");
    expect(result).toMatchObject(unreportedFolderChange);
  },
);

test("B-22.T22 refuses an unresolved writable folder before spawning", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const policy = await import("../claude/policy.ts");
  const f = await folderRecordFixture([threadStarted, turnCompleted]);
  const alias = join(f.folder, "alias");
  symlinkSync(f.folder, alias);
  const buildPolicy = policy.buildPolicy;
  // Normal policy setup canonicalizes paths. Model an unresolved root reaching the recorder.
  const spy = vi.spyOn(policy, "buildPolicy").mockImplementation((input) => {
    const built = buildPolicy(input);
    built.folders.push({ path: join(alias, "nested"), write: true });
    return built;
  });
  try {
    const onStart = vi.fn();
    const result = await createCodexAdapter({
      ...f.options,
      profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
    }).runStep({ ...f.request, onStart });
    expect(onStart).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      exit: "failed",
      block: "FlowDriven could not check a writable folder before starting Codex.",
    });
  } finally {
    spy.mockRestore();
  }
});

test("B-22.T28 passes every permitted folder to the step prompt", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  const input = join(f.project, "input");
  const output = join(f.project, "output");
  mkdirSync(input);
  mkdirSync(output);
  f.request.uses = ["input", "output"];
  f.request.requirements = [
    Requirement.parse({ id: "input", type: "path", ref: "input", access: "read" }),
    Requirement.parse({ id: "output", type: "path", ref: "output", access: "read" }),
  ];
  await createCodexAdapter(f.options).runStep(f.request);
  expect(readFakeCodexCalls(f.home)[0]?.prompt).toContain(
    `You may read files only in: ${input}, ${output}. You may change files only in: nowhere.`,
  );
});

test.each([
  "removed write",
  "moved write with stale folder access",
  "writable folder with no touches",
  "writable parent with only a ruled child",
  "ruled write",
  "moved write with read-only old folder",
  "ruled parent with writable child",
])("B-22.T32(a) checks the compiled writable scope for %s", async (name) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { buildRules, buildTouches } = await import("../test-helpers/decision-rows.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  const moved = name.startsWith("moved");
  const touches = buildTouches
    .filter((touch) => touch.effect === "local_write" && name !== "removed write")
    .map((touch) =>
      moved ? { ...touch, place: { kind: "folder" as const, value: "new", label: "new" } } : touch,
    );
  const ruledPath = name === "writable parent with only a ruled child" ? "builds-out/nested" : "builds-out";
  const requirements = [
    Requirement.parse({
      id: "builds",
      type: "path",
      ref: ruledPath,
      access: name === "moved write with read-only old folder" ? "read" : "read_write",
    }),
    ...(moved ? [Requirement.parse({ id: "new", type: "path", ref: "new", access: "read_write" })] : []),
    ...(name === "writable parent with only a ruled child" || name === "ruled parent with writable child"
      ? [
          Requirement.parse({
            id: "extra",
            type: "path",
            ref: name === "ruled parent with writable child" ? "builds-out/nested" : "builds-out",
            access: "read_write",
          }),
        ]
      : []),
  ];
  const rules = buildRules(f.project)
    .filter((rule) => rule.effect === "local_write")
    .map((rule) => ({
      ...rule,
      place: { ...rule.place, value: join(f.project, moved ? "new" : ruledPath) },
    }));
  const result = await createCodexAdapter({
    ...f.options,
    ...(name === "writable folder with no touches"
      ? {}
      : {
          policyFor: () => ({
            flowId: "example.build-apk",
            hash: "hash",
            touches,
            onItsOwn: touches.map((touch) => touch.id),
          }),
        }),
    books: { rules: () => rules },
  }).runStep({ ...f.request, requirements, takesOutside: false, uses: requirements.map((item) => item.id) });
  if (
    ["ruled write", "moved write with read-only old folder", "ruled parent with writable child"].includes(
      name,
    )
  ) {
    expect(result.exit).toBe("ok");
    expect(readFakeCodexCalls(f.home)).toHaveLength(1);
  } else {
    expect(result.cause).toEqual({ code: "agent_cannot_be_limited", params: { agent: "Codex" } });
    expect(readFakeCodexCalls(f.home)).toEqual([]);
  }
});

test.each([
  { name: "two files in one folder", second: "out", lists: "asks first", ruled: ["one", "two"], ok: true },
  { name: "two files in one folder", second: "out", lists: "alone", ruled: ["one", "two"], ok: true },
  {
    name: "a folder in the folder",
    second: "out/deep",
    lists: "asks first",
    ruled: ["one", "two"],
    ok: true,
  },
  { name: "a folder in the folder", second: "out/deep", lists: "mixed", ruled: ["one", "two"], ok: true },
  { name: "only the first file", second: "out", lists: "asks first", ruled: ["one"], ok: false },
  { name: "only the second file", second: "out", lists: "asks first", ruled: ["two"], ok: false },
  { name: "only the inner folder", second: "out/deep", lists: "asks first", ruled: ["two"], ok: false },
  { name: "a second file set to never", second: "out", lists: "never", ruled: ["one", "two"], ok: false },
])("R-32 Codex starts with two writes only when each is allowed: $name, $lists", async (input) => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([threadStarted, ...codexResult("done")]);
  mkdirSync(join(f.project, "out", "deep"), { recursive: true });
  const place = { one: "out", two: input.second };
  const ids = ["one", "two"] as const;
  const requirements = ids.map((id) =>
    Requirement.parse({ id: `folder-${id}`, type: "path", ref: place[id], access: "read_write" }),
  );
  const touches = ids.map((id) => ({
    id,
    effect: "local_write" as const,
    sentence: `Write ${id}.md`,
    place: { kind: "folder" as const, value: `folder-${id}`, label: place[id] },
    covers: [],
    rule: input.lists === "never" && id === "two" ? ("not_allowed" as const) : ("asks_first" as const),
  }));
  const rules = ids
    .filter((id) => input.ruled.includes(id))
    .map((id) => ({
      ...projectWrite("example.two-files", join(f.project, place[id]), `folder-${id}`).rule,
      id: `rule-${id}`,
      touchId: id,
    }));
  const result = await createCodexAdapter({
    ...f.options,
    policyFor: () => ({
      flowId: "example.two-files",
      hash: "hash",
      touches,
      onItsOwn: input.lists === "alone" ? [...ids] : input.lists === "mixed" ? ["two"] : [],
    }),
    books: { rules: () => rules },
  }).runStep({ ...f.request, requirements, takesOutside: false, uses: requirements.map((item) => item.id) });
  if (input.ok) expect(result.exit, JSON.stringify(result)).toBe("ok");
  else expect(result.cause).toEqual({ code: "agent_cannot_be_limited", params: { agent: "Codex" } });
  expect(readFakeCodexCalls(f.home)).toHaveLength(input.ok ? 1 : 0);
});

test.each([
  { all: "run_command" as const, apk: "run_command" as const, ok: true },
  { all: "delete" as const, apk: "run_command" as const, ok: false },
  { all: "run_command" as const, apk: "delete" as const, ok: false },
  { all: "run_command" as const, apk: "send" as const, ok: false },
])(
  "R-32 a command that a second permission covers starts Codex only without a stricter effect: $all, $apk",
  async (input) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const f = fixture([threadStarted, ...codexResult("done")]);
    mkdirSync(join(f.project, "in"));
    const commands = { all: "flutter build *", apk: "flutter build apk" };
    const ids = ["all", "apk"] as const;
    const touches = ids.map((id) => ({
      id,
      effect: input[id],
      sentence: `Run ${commands[id]}`,
      place: { kind: "command" as const, value: commands[id], label: commands[id] },
      covers: [commands[id]],
      rule: "asks_first" as const,
    }));
    const result = await createCodexAdapter({
      ...f.options,
      policyFor: () => ({ flowId: "example.two-commands", hash: "hash", touches, onItsOwn: [] }),
      books: {
        rules: () =>
          ids.map((id) => ({
            ...projectWrite("example.two-commands", f.project, id).rule,
            id: `rule-${id}`,
            touchId: id,
            effect: "run_command" as const,
            place: { kind: "command" as const, value: commands[id], label: commands[id] },
          })),
      },
    }).runStep({
      ...f.request,
      requirements: [
        Requirement.parse({ id: "in", type: "path", ref: "in", access: "read" }),
        Requirement.parse({
          id: "git",
          type: "cli_tool",
          ref: "git",
          commands: ids.map((id) => commands[id]),
        }),
      ],
      takesOutside: false,
      uses: ["in", "cli"],
    });
    if (input.ok) expect(result.exit, JSON.stringify(result)).toBe("ok");
    else expect(result.cause).toEqual({ code: "agent_cannot_be_limited", params: { agent: "Codex" } });
    expect(readFakeCodexCalls(f.home)).toHaveLength(input.ok ? 1 : 0);
  },
);
