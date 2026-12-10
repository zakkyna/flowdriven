import { expect, test } from "vitest";
import { CHILD_ENV_NAMES, childEnv } from "./env.ts";

test("the child gets exactly HOME, USER, PATH, TMPDIR and LANG, and only the ones the runner has", () => {
  const allowed = { HOME: "h", USER: "u", PATH: "p", TMPDIR: "t", LANG: "l" };
  expect(
    childEnv({
      ...allowed,
      LOGNAME: "x",
      SHELL: "x",
      ANTHROPIC_API_KEY: "x",
      CLAUDE_CONFIG_DIR: "x",
      NODE_OPTIONS: "x",
      ELECTRON_RUN_AS_NODE: "x",
    }),
  ).toEqual(allowed);
  expect(childEnv({ PATH: "p" })).toEqual({ PATH: "p" });
  expect(CHILD_ENV_NAMES.some((name) => name.startsWith("ANTHROPIC_") || name.startsWith("CLAUDE_"))).toBe(
    false,
  );
});

test.each(["step", "chat"] as const)(
  "TC-SR6-01 Codex %s receives only the five environment names",
  async (mode) => {
    const { dirname, join } = await import("node:path");
    const { rmSync } = await import("node:fs");
    const { AGENT_CATALOG } = await import("../agents/catalog.ts");
    const { createCodexAdapter } = await import("../codex/adapter.ts");
    const { AGENT_PROFILES } = await import("../test-helpers/agent-profiles.ts");
    const { FAKE_CODEX_PATH, makeFakeCodexHome, readFakeCodexCalls } = await import(
      "../test-helpers/fake-codex-script.ts"
    );
    const catalog = AGENT_CATALOG.find((entry) => entry.id === "codex");
    if (!catalog) throw new Error("Missing Codex catalog entry.");
    const model = "gpt-6.1-sol";
    const home = makeFakeCodexHome({
      profile: AGENT_PROFILES.codex,
      events: [
        {
          type: "configured",
          sandbox: "workspace-write",
          model,
          approvalPolicy: "never",
          tier: "folder_limited",
          mcpServers: [],
        },
        { type: "result", ok: true, text: "{}" },
      ],
    });
    const synthetic = ["SYNTHETIC", "SECRET"].join("_");
    try {
      const adapter = createCodexAdapter({
        catalog: { ...catalog, toolFreeChat: true },
        codexPath: () => FAKE_CODEX_PATH,
        env: () => ({
          HOME: home,
          LANG: "C",
          PATH: dirname(process.execPath),
          TMPDIR: home,
          USER: "test",
          ANTHROPIC_API_KEY: synthetic,
          OPENAI_API_KEY: synthetic,
          GITHUB_TOKEN: synthetic,
          TELEGRAM_BOT_TOKEN: synthetic,
          ELECTRON_RUN_AS_NODE: "1",
        }),
        controlRoot: join(home, "control"),
        audit: () => {},
      });
      const signal = new AbortController().signal;
      const result =
        mode === "step"
          ? await adapter.runStep({
              runId: "r",
              stepId: "s",
              itemKey: "",
              attempt: 1,
              replan: false,
              kind: "worker",
              title: "Step",
              instructions: "Test.",
              uses: [],
              project: home,
              requirements: [],
              outputs: [],
              model,
              maxDurationMs: 5000,
              signal,
            })
          : await adapter.chat?.({
              chatId: "c",
              messageId: "m",
              attempt: 1,
              model,
              schema: {},
              prompt: "Hello",
              signal,
            });
      expect(result?.exit).toBe("ok");
      const calls = readFakeCodexCalls(home);
      expect(calls.map((call) => call.env)).toEqual([["HOME", "LANG", "PATH", "TMPDIR", "USER"]]);
      expect(JSON.stringify(calls)).not.toContain(synthetic);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
