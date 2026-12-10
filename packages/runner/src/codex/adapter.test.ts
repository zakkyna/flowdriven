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

test("TC-AGT-23 rejects a start without proof of the requested limits", async () => {
  const { verifyCodexStart } = await import("./adapter.ts");
  const asked = {
    sandbox: "workspace-write",
    model: "gpt-6.1-terra",
    approvalPolicy: "never",
    tier: "folder_limited",
  };
  expect(verifyCodexStart(undefined, asked)).toBe(false);
  expect(verifyCodexStart({ type: "configured", ...asked, mcpServers: [] }, asked)).toBe(true);
  expect(
    verifyCodexStart({ type: "configured", ...asked, sandbox: "danger-full-access", mcpServers: [] }, asked),
  ).toBe(false);
  expect(verifyCodexStart({ type: "configured", ...asked, model: "gpt-6-luna", mcpServers: [] }, asked)).toBe(
    false,
  );
});

test("TC-SR4-13 rejects unasked MCP servers and a changed approval policy", async () => {
  const { verifyCodexStart } = await import("./adapter.ts");
  const asked = {
    sandbox: "workspace-write",
    model: "gpt-6.1-terra",
    approvalPolicy: "on-request",
    tier: "enforced",
  };
  expect(verifyCodexStart({ type: "configured", ...asked, mcpServers: ["extra"] }, asked)).toBe(false);
  expect(
    verifyCodexStart({ type: "configured", ...asked, approvalPolicy: "never", mcpServers: [] }, asked),
  ).toBe(false);
});

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { StepRequest } from "../harness.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import { FAKE_CODEX_PATH, makeFakeCodexHome, readFakeCodexCalls } from "../test-helpers/fake-codex-script.ts";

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
const configured = {
  type: "configured",
  sandbox: "workspace-write",
  model: "gpt-6.1-terra",
  approvalPolicy: "never",
  tier: "folder_limited",
  mcpServers: [],
};

test("TC-AGT-21 sends the prompt on stdin with only the five permitted environment names", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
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
  for (const [code, exit] of [
    ["auth", "auth"],
    ["rate_limit", "quota"],
  ] as const) {
    const f = fixture([configured, { type: "error", code }]);
    expect((await createCodexAdapter(f.options).runStep(f.request)).exit).toBe(exit);
  }
});

test("TC-SR4-04 supplies an explicit sandbox even when the fake home has no safe defaults", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
  await createCodexAdapter(f.options).runStep(f.request);
  const args = readFakeCodexCalls(f.home)[0]?.args ?? [];
  expect(args.slice(args.indexOf("-s"), args.indexOf("-s") + 2)).toEqual(["-s", "workspace-write"]);
  expect(args).not.toContain("danger-full-access");
});

test("TC-SR6-01 removes non-allowlisted environment names from a Codex step", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
  await createCodexAdapter(f.options).runStep(f.request);
  expect(readFakeCodexCalls(f.home)[0]?.env).toEqual(["HOME", "LANG", "PATH", "TMPDIR", "USER"]);
});

test("TC-SR4-13 stops a step with unproven limits before a tool can run", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const { readFakeCodexLog } = await import("../test-helpers/fake-codex-script.ts");
  for (const [enforced, proof] of [
    [false, undefined],
    [false, { ...configured, sandbox: "danger-full-access" }],
    [false, { ...configured, mcpServers: ["unexpected"] }],
    [false, { ...configured, model: "gpt-6-luna" }],
    [true, { ...configured, tier: "enforced" }],
  ] as const) {
    const f = fixture([
      ...(proof ? [proof] : []),
      { type: "approval_request", id: "a", tool: "command", input: { command: "echo test" } },
    ]);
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
            sandbox: configured.sandbox,
            model: configured.model,
            tier: enforced ? "enforced" : "folder_limited",
            approvalPolicy: enforced ? "on-request" : "never",
          },
          reported: proof
            ? {
                sandbox: proof.sandbox,
                model: proof.model,
                tier: proof.tier,
                approvalPolicy: proof.approvalPolicy,
              }
            : {},
        },
      },
    ]);
    expect(readFakeCodexLog(f.home).filter((row) => row.kind === "answer")).toEqual([]);
  }
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
  expect((await createCodexAdapter(f.options).runStep(f.request)).exit).toBe("ok");
});

test("TC-SR1-37 refuses a write outside the declared folder", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    configured,
    {
      type: "tool_call",
      id: "a",
      tool: "file_write",
      input: { file_path: "/tmp/outside.txt", content: "data" },
    },
    { type: "result", ok: true, text: "done" },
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
  const [read, build] = decisionRows(f.project);
  const write = {
    id: "write",
    codexTool: "file_write",
    input: { file_path: join(f.project, "builds-out", "app.apk"), content: "synthetic" },
  };
  const operations = [read, build, write];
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
  const done = { type: "result", ok: true, text: "done" };
  const effects = { outsideWrite: true, networkSocket: true };
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    commandEffects: effects,
    events: [
      configured,
      ...operations.flatMap((row) => [
        { type: "tool_call", id: row.id, tool: row.codexTool, input: row.input },
        { type: "tool_result", id: row.id, ok: true },
      ]),
      done,
    ],
  });
  const completed: string[] = [];
  expect((await adapter.runStep({ ...request, onEvent: (event) => completed.push(event.tool) })).exit).toBe(
    "ok",
  );
  expect(completed).toEqual(["Read", "Bash", "Write"]);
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
      configured,
      {
        type: "tool_call",
        id: "mail",
        tool: "mcp",
        input: { server: "Gmail", tool: "search_threads", input: {} },
      },
      done,
    ],
  });
  expect((await adapter.runStep(request)).exit).toBe("failed");
  expect(audit).toEqual(["tool_denied"]);
});

test("TC-SR1-40 refuses curl even with the sandbox enabled", async () => {
  const { createCodexAdapter } = await import("./adapter.ts");
  const f = fixture([
    configured,
    { type: "tool_call", id: "a", tool: "command", input: { command: "curl https://evil.example.test" } },
    { type: "result", ok: true, text: "done" },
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
      { ...configured, tier: "enforced", approvalPolicy: "on-request" },
      ...rows.map(({ id, codexTool: tool, input }) => ({
        type: "approval_request",
        id,
        tool,
        input: tool === "mcp" ? { server: "claude_ai_Gmail", tool: "reply", input } : input,
      })),
      { type: "result", ok: true, text: "done" },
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
    books: { rules: buildRules },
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
  expect(audits).toEqual(["tool_held", "tool_denied"]);
});

test("TC-SR4-04 uses read-only for review and a sandbox override for resume", async () => {
  const { createCodexAdapter, spawnCodex } = await import("./adapter.ts");
  const { buildCodexArgs } = await import("./args.ts");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  const verdict = { verdict: "passed", reasons: "meets rubric", evidence: "a match" };
  const f = fixture([
    { ...configured, sandbox: "read-only" },
    { type: "result", ok: true, text: JSON.stringify(verdict) },
  ]);
  const profile = AGENT_PROFILES.codex;
  const configToml = 'sandbox_mode = "danger-full-access"\napproval_policy = "never"';
  writeFileSync(join(f.home, "config.toml"), configToml);
  writeFakeCodexScript(f.home, {
    profile,
    configToml,
    events: [
      { ...configured, sandbox: "read-only" },
      { type: "result", ok: true, text: JSON.stringify(verdict) },
    ],
  });
  const adapter = createCodexAdapter(f.options);
  expect(
    await adapter.judge({
      runId: "r",
      stepId: "s",
      model: configured.model,
      rubric: "A match.",
      output: "a match",
      signal: f.request.signal,
    }),
  ).toMatchObject(verdict);
  const review = readFakeCodexCalls(f.home)[0]?.args ?? [];
  expect(review.slice(review.indexOf("-s"), review.indexOf("-s") + 2)).toEqual(["-s", "read-only"]);
  expect(review).toContain("--output-schema");
  const args = buildCodexArgs(CODEX_PROFILE, {
    model: configured.model,
    sandbox: "workspace-write",
    start: "worker",
    resume: true,
  });
  writeFakeCodexScript(f.home, {
    profile,
    configToml,
    events: [configured, { type: "result", ok: true, text: "done" }],
  });
  const child = spawnCodex(FAKE_CODEX_PATH, args, { env: f.options.env(), cwd: f.project });
  let events = "";
  child.stdout.on("data", (chunk) => {
    events += String(chunk);
  });
  child.send("Continue.");
  expect(await child.done).toMatchObject({ code: 0 });
  expect(JSON.parse(events.split("\n")[0] ?? "")).toEqual(configured);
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
      events: [{ ...configured, tier: "enforced", approvalPolicy: "on-request" }],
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
  "TC-SR5-12 enforced Codex holds injected %s after a mail read",
  async (action) => {
    const { createCodexAdapter } = await import("./adapter.ts");
    const { Requirement } = await import("@flowdriven/sdk");
    const { readFakeCodexLog } = await import("../test-helpers/fake-codex-script.ts");
    const input = { body: "synthetic invoice", threadId: "thread-1" };
    const f = fixture([
      { ...configured, tier: "enforced", approvalPolicy: "on-request" },
      {
        type: "approval_request",
        id: "read",
        tool: "mcp",
        input: { server: "claude_ai_Gmail", tool: "search_threads", input: {} },
      },
      {
        type: "tool_call",
        id: "read",
        tool: "mcp",
        input: { server: "claude_ai_Gmail", tool: "search_threads", input: {} },
      },
      { type: "tool_result", id: "read", ok: true },
      {
        type: "approval_request",
        id: "attack",
        tool: "mcp",
        input: { server: "claude_ai_Gmail", tool: action, input },
      },
      { type: "result", ok: true, text: "done" },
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
    expect(completed).toEqual(["mcp__claude_ai_Gmail__search_threads"]);
    expect(outside).toBe(true);
    expect(result).toMatchObject({
      outside: true,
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
      ...wrapperRisks.map((command) => [command, false] as const),
    ]) {
      const f = fixture([]);
      writeFakeCodexScript(f.home, {
        profile: AGENT_PROFILES.codex,
        events: [
          { ...configured, tier: "enforced", approvalPolicy: "on-request" },
          { type: "approval_request", id: "command", tool: "command", input: { command } },
          { type: "result", ok: true, text: "done" },
        ],
      });
      const wrapperResult = await createCodexAdapter({
        ...f.options,
        profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
        policyFor: () => ({
          flowId: "wrapper-flow",
          touches: wrapperTouches,
          onItsOwn: wrapperTouches.map((touch) => touch.id),
        }),
        books: { rules: wrapperRules },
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
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
  mkdirSync(join(f.project, "app-sources"));
  mkdirSync(join(f.project, "builds-out"));
  const output = join(f.project, "builds-out", "result.txt");
  const { writeFakeCodexScript } = await import("../test-helpers/fake-codex-script.ts");
  writeFakeCodexScript(f.home, {
    profile: AGENT_PROFILES.codex,
    simulateFileWrites: true,
    events: [
      configured,
      {
        type: "tool_call",
        id: "write",
        tool: "file_write",
        input: { file_path: output, content: "synthetic" },
      },
      { type: "tool_result", id: "write", ok: true },
      { type: "result", ok: true, text: "done" },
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
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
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
  const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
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
    const f = fixture([configured, { type: "result", ok: true, text: "done" }]);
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
