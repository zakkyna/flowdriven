import { expect, test } from "vitest";

test("TC-SR4-08 model changes only the model value", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const input = { sandbox: "workspace-write", start: "worker" as const, cd: "/work", addDirs: ["/build"] };
  const a = buildCodexArgs(CODEX_PROFILE, { ...input, model: "gpt-6.1-sol" });
  const b = buildCodexArgs(CODEX_PROFILE, { ...input, model: "gpt-6-luna" });
  const i = a.indexOf("-m") + 1;
  expect(a[i]).toBe("gpt-6.1-sol");
  expect(b[i]).toBe("gpt-6-luna");
  expect(a.filter((_, n) => n !== i)).toEqual(b.filter((_, n) => n !== i));
  expect(a[a.indexOf("-s") + 1]).toBe("workspace-write");
});

test("TC-SR4-08 live fake policies and approval answers are the same for both models", async () => {
  const { mkdirSync, rmSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { vi } = await import("vitest");
  const policyModule = await import("../claude/policy.ts");
  const { createCodexAdapter } = await import("./adapter.ts");
  const { CODEX_PROFILE } = await import("./args.ts");
  const { AGENT_PROFILES } = await import("../test-helpers/agent-profiles.ts");
  const { buildRequirements, buildRules, buildTouches, decisionRows } = await import(
    "../test-helpers/decision-rows.ts"
  );
  const { FAKE_CODEX_PATH, makeFakeCodexHome, readFakeCodexLog, writeFakeCodexScript } = await import(
    "../test-helpers/fake-codex-script.ts"
  );
  const profile = AGENT_PROFILES.codex;
  const home = makeFakeCodexHome({ profile });
  const build = vi.spyOn(policyModule, "buildPolicy");
  try {
    const project = join(home, "project");
    mkdirSync(project);
    const adapter = createCodexAdapter({
      profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
      codexPath: () => FAKE_CODEX_PATH,
      controlRoot: join(home, "data", "control"),
      env: () => ({ HOME: home, PATH: dirname(process.execPath) }),
      audit: () => {},
      policyFor: () => ({
        flowId: "example.build-apk",
        touches: buildTouches,
        onItsOwn: buildTouches.map((touch) => touch.id),
      }),
      books: { rules: () => buildRules(project) },
    });
    for (const model of ["gpt-6.1-sol", "gpt-6-luna"]) {
      const [read, command, reply] = decisionRows(project);
      writeFakeCodexScript(home, {
        profile,
        events: [
          {
            type: "configured",
            sandbox: "workspace-write",
            model,
            approvalPolicy: "on-request",
            mcpServers: [],
            tier: "enforced",
          },
          { type: "approval_request", id: read.id, tool: read.codexTool, input: read.input },
          {
            type: "approval_request",
            id: "write",
            tool: "file_write",
            input: { file_path: join(project, "builds-out", "app.apk"), content: "example" },
          },
          { type: "approval_request", id: command.id, tool: command.codexTool, input: command.input },
          {
            type: "approval_request",
            id: "outside",
            tool: "file_write",
            input: { file_path: join(home, "outside.txt"), content: "example" },
          },
          {
            type: "approval_request",
            id: reply.id,
            tool: reply.codexTool,
            input: { server: "claude_ai_Gmail", tool: "reply", input: reply.input },
          },
          { type: "result", ok: true, text: "done" },
        ],
      });
      const result = await adapter.runStep({
        runId: "r",
        stepId: "s",
        itemKey: "",
        attempt: 1,
        kind: "worker",
        replan: false,
        model,
        instructions: "Build.",
        title: "Build",
        uses: buildRequirements.map((req) => req.id),
        project,
        requirements: buildRequirements,
        takesOutside: false,
        outputs: [],
        maxDurationMs: 5000,
        signal: new AbortController().signal,
      });
      expect(result.hold).toMatchObject({ effect: "send" });
    }
    const logs = readFakeCodexLog(home);
    const args = logs.filter((row) => row.kind === "call").map(({ args }) => args);
    expect(args).toHaveLength(2);
    const masked = args.map((argv) => argv.filter((_, index) => argv[index - 1] !== "-m"));
    expect(masked[0]).toEqual(masked[1]);
    expect(args.map((argv) => argv[argv.indexOf("-s") + 1])).toEqual(["workspace-write", "workspace-write"]);
    expect(build.mock.results[0]?.value).toEqual(build.mock.results[1]?.value);
    const answers = ["approved", "approved", "approved", "denied", "denied"];
    expect(logs.filter((row) => row.kind === "answer").map((row) => row.decision)).toEqual([
      ...answers,
      ...answers,
    ]);
  } finally {
    build.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});
