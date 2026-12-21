import { mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createRunnerService } from "../service/service.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import {
  FAKE_CLAUDE_PATH,
  FAKE_HELP,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import {
  codexResult,
  FAKE_CODEX_PATH,
  threadStarted,
  writeFakeCodexScript,
} from "../test-helpers/fake-codex-script.ts";
import { AGENT_CATALOG } from "./catalog.ts";
import { createAgentRegistry } from "./registry.ts";

async function fixture(installed = false, codexChats = false) {
  const home = makeFakeHome();
  const bin = join(home, "bin");
  mkdirSync(bin);
  if (installed) symlinkSync(FAKE_CLAUDE_PATH, join(bin, "claude"));
  const store = await openSqliteStore(":memory:");
  const topics: string[] = [];
  let instant = Date.parse("2026-11-23T00:00:00Z");
  const spawnInstall = vi.fn();
  const service = createRunnerService({
    store,
    dataDir: home,
    mode: "demo",
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
    now: () => new Date(instant),
    agents: {
      spawnInstall,
      extraDirs: [],
      claudePath: join(bin, "claude"),
      codexPath: join(bin, "codex"),
      ...(codexChats ? { catalog: AGENT_CATALOG.map((entry) => ({ ...entry, toolFreeChat: true })) } : {}),
    },
    markChanged: (topic) => topics.push(topic),
  });
  return {
    home,
    bin,
    store,
    service,
    topics,
    spawnInstall,
    advance(ms: number) {
      instant += ms;
    },
    close() {
      service.stop();
      store.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("TC-ENG-05 checking sign-in runs only the known agent status command", async () => {
  const f = await fixture(true);
  const registry = createAgentRegistry({
    store: f.store,
    cwd: f.home,
    env: { HOME: f.home, PATH: `${f.bin}:${process.env.PATH}` },
    now: () => new Date(),
    claudePath: join(f.bin, "claude"),
    extraDirs: [],
  });
  try {
    await registry.list();
    writeFakeScript(f.home, { auth: { loggedIn: false } });
    const before = readFakeCalls(f.home).length;
    expect(await registry.checkSignIn("claude-code")).toBe("signed_out");
    expect(readFakeCalls(f.home).slice(before)).toHaveLength(1);
  } finally {
    registry.stop();
    f.close();
  }
});

test("TC-j01-05 detection does not install or change permission", async () => {
  const f = await fixture();
  try {
    const agents = await f.service.call("agents.list", {});
    expect(agents).toMatchObject([
      { id: "claude-code", state: "not_installed" },
      { id: "codex", state: "not_installed" },
    ]);
    expect(await f.service.call("agents.list", {})).toEqual(agents);
    expect(await f.service.call("agents.rescan", {})).toMatchObject({ agents });
    expect(await f.service.call("settings.get", {})).toMatchObject({ agentPermission: "unset" });
    expect(f.spawnInstall).not.toHaveBeenCalled();
    expect(readFakeCalls(f.home)).toEqual([]);
    expect(f.store.listAudit().some((row) => row.kind === "permission_changed")).toBe(false);
  } finally {
    f.close();
  }
});

test("TC-j01-18 rescan discovers an installed agent and marks the topic", async () => {
  const f = await fixture();
  try {
    expect(await f.service.call("agents.list", {})).toMatchObject([
      { state: "not_installed" },
      { state: "not_installed" },
    ]);
    symlinkSync(FAKE_CLAUDE_PATH, join(f.bin, "claude"));
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{ state: "ready" }, { state: "not_installed" }],
    });
    expect(f.topics).toContain("agents");
    expect(await f.service.call("settings.get", {})).toMatchObject({ agentPermission: "unset" });
  } finally {
    f.close();
  }
});

test("TC-j01-25 unreadable status and missing required flag are unknown", async () => {
  const f = await fixture(true);
  try {
    writeFakeScript(f.home, { auth: { raw: "not json {" } });
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{ state: "unknown", problem: { code: "unreadable" } }, { state: "not_installed" }],
    });
    writeFakeScript(f.home, { help: FAKE_HELP.replace("--json-schema\n", "") });
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{ state: "unknown", problem: { code: "too_old" } }, { state: "not_installed" }],
    });
    writeFakeScript(f.home, {});
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{ state: "ready" }, { state: "not_installed" }],
    });
  } finally {
    f.close();
  }
});

test("TC-AGT-01 catalog has safe commands and both agents", async () => {
  const { AGENT_CATALOG } = await import("./registry.ts");
  expect(AGENT_CATALOG.map((entry) => entry.id)).toEqual(["claude-code", "codex"]);
  for (const entry of AGENT_CATALOG) {
    expect(entry).toMatchObject({
      name: expect.any(String),
      maker: expect.any(String),
      binary: expect.any(String),
      risk: expect.any(String),
      noteKey: expect.any(String),
      accountKey: expect.any(String),
      lowestVersion: expect.any(String),
      models: expect.any(Object),
    });
    if (!entry.install) throw new Error("Expected the shipped installer (TC-AGT-01).");
    for (const command of [entry.install, entry.signIn, entry.status]) {
      expect(command).toMatchObject({ program: expect.any(String), args: expect.any(Array) });
      expect([command.program, ...command.args].join(" ")).not.toMatch(
        /[;|&`]|\$\(|--yolo|--full-auto|bypass/i,
      );
    }
    expect(["sh", "bash", "zsh", "cmd", "curl", "env"]).not.toContain(entry.install.program);
  }
});

test("TC-AGT-04 Claude adapter detects before a control directory exists", async () => {
  const f = await fixture(true);
  try {
    const { createClaudeAdapter } = await import("../claude/adapter.ts");
    const adapter = createClaudeAdapter({
      controlRoot: join(f.home, "control"),
      claudePath: () => join(f.bin, "claude"),
      env: () => ({ HOME: f.home, PATH: `${f.bin}:${process.env.PATH}` }),
      audit: () => {},
      newId: (prefix) => prefix,
    });
    expect(await adapter.detect()).toMatchObject({ state: "ready", version: "2.1.318" });
    expect(await adapter.signInStatus()).toMatchObject({ state: "ready", billing: "plan" });
    adapter.stop?.();
  } finally {
    f.close();
  }
});

test("TC-j01-18 detection searches only the injected PATH", async () => {
  const f = await fixture(true);
  symlinkSync(process.execPath, join(f.bin, "node"));
  const service = createRunnerService({
    store: f.store,
    dataDir: f.home,
    mode: "demo",
    env: { HOME: f.home, PATH: f.bin },
    agents: { extraDirs: [] },
  });
  try {
    expect(await service.call("agents.list", {})).toMatchObject([
      { id: "claude-code", state: "ready" },
      { id: "codex", state: "not_installed" },
    ]);
  } finally {
    service.stop();
    f.close();
  }
});

test("TC-j01-25 a status refresh cannot make an unsupported agent ready", async () => {
  const f = await fixture(true);
  try {
    writeFakeScript(f.home, { help: FAKE_HELP.replace("--json-schema\n", "") });
    expect(await f.service.call("agents.list", {})).toMatchObject([
      { state: "unknown", problem: { code: "too_old" } },
      { state: "not_installed" },
    ]);
    await expect(
      f.service.call("settings.update", {
        patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
      }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "agent_not_ready" });
    expect(await f.service.call("settings.get", {})).toMatchObject({ mainAgent: null });
    const before = f.topics.length;
    f.advance(61000);
    await f.service.call("agents.list", {});
    await expect.poll(() => f.topics.length).toBeGreaterThan(before);
    expect(await f.service.call("agents.list", {})).toMatchObject([
      { state: "unknown", problem: { code: "too_old" } },
      { state: "not_installed" },
    ]);
  } finally {
    f.close();
  }
});

test("TC-AGT-29 main agent requires a ready agent and a listed model", async () => {
  const f = await fixture(true);
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.bin, "codex"));
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: false });
    await f.service.call("agents.rescan", {});
    await expect(
      f.service.call("settings.update", { patch: { mainAgent: { agent: "codex", model: "gpt-6.1-terra" } } }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "agent_not_ready" });
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: true });
    await f.service.call("agents.rescan", {});
    await expect(
      f.service.call("settings.update", { patch: { mainAgent: { agent: "codex", model: "gpt-6.1-nova" } } }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "model_unknown" });
    expect(
      await f.service.call("settings.update", {
        patch: { mainAgent: { agent: "claude-code", model: "claude-opus-5-5" } },
      }),
    ).toMatchObject({ mainAgent: { agent: "claude-code", model: "claude-opus-5-5" } });
    expect(await f.service.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-opus-5-5" },
    });
    await expect(f.service.call("settings.update", { patch: { busyFallback: "yes" } })).rejects.toMatchObject(
      { code: "invalid_input" },
    );
  } finally {
    f.close();
  }
});

test("TC-j12-16 a signed-out main agent stays chosen and new chats fall back to first ready", async () => {
  const f = await fixture(true, true);
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.home, "bin", "codex"));
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: true });
    await f.service.call("agents.rescan", {});
    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
    });

    writeFakeScript(f.home, { auth: { loggedIn: false } });
    await f.service.call("agents.rescan", {});
    const callsBeforeCreate = readFakeCalls(f.home).length;

    const first = (await f.service.call("chats.create", {})) as { chatId: string; reused: boolean };
    expect(readFakeCalls(f.home)).toHaveLength(callsBeforeCreate);
    expect(await f.service.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
    });
    expect(await f.service.call("chats.get", { chatId: first.chatId })).toMatchObject({
      chat: { id: first.chatId, agent: "codex", model: "gpt-6.1-sol" },
      messages: [
        {
          role: "flowdriven",
          kind: "note",
          line: { key: "chat.mainAgentNotReady", params: { main: "claude-code", agent: "codex" } },
        },
      ],
    });
    expect(f.store.getChat(first.chatId)).toMatchObject({ agentSource: "main_default" });

    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: false });
    await f.service.call("agents.rescan", {});
    await f.service.call("chats.delete", { chatId: first.chatId });
    const second = (await f.service.call("chats.create", {})) as { chatId: string; reused: boolean };
    expect(await f.service.call("chats.get", { chatId: second.chatId })).toMatchObject({
      chat: { id: second.chatId, agent: "claude-code", model: "claude-sonnet-5-5" },
      messages: [],
    });
    expect(f.store.getChat(second.chatId)).toMatchObject({ agentSource: "main_default" });
  } finally {
    f.close();
  }
});

test("TC-j25-35 checks the recorded Codex sign-in before a run and before retrying it", async () => {
  const { readFakeCodexCalls } = await import("../test-helpers/fake-codex-script.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const f = await fixture(true, true);
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.bin, "codex"));
    const profile = AGENT_PROFILES.codex;
    const model = "gpt-6.1-terra";
    const flowId = "example.build-apk";
    writeFakeCodexScript(f.home, { profile, signedIn: true });
    await f.service.start().settled;
    const write = {
      id: "write",
      sentence: "Write build output",
      effect: "local_write",
      rule: "runs_alone",
      covers: ["Write"],
      place: { kind: "folder", value: "build", label: "Build" },
    } satisfies import("@flowdriven/sdk").Touch;
    const { hash } = flowWithRules(f.store, [write], {
      id: flowId,
      requirements: [{ id: "build", type: "path", ref: "build", access: "read_write" }],
      steps: [{ id: "build", do: "worker", instructions: "Build the local project", uses: ["build"] }],
    });
    f.store.confirmFlow({
      confirmation: {
        flowId,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [write.id],
        pins: { skills: {}, folders: {} },
      },
      rules: [
        {
          flowId,
          touchId: write.id,
          effect: write.effect,
          createdAt: "2026-11-23T00:00:00.000Z",
          confirmationHash: hash,
          place: { ...write.place, value: join(realpathSync(f.home), "demo-project", "build") },
        },
      ],
    });
    await f.service.call("settings.update", {
      patch: { agentPermission: "on", mainAgent: { agent: "codex", model } },
    });
    const { chatId } = (await f.service.call("chats.create", {})) as { chatId: string };
    writeFakeCodexScript(f.home, { profile, signedIn: false });
    f.service.starts.request(flowId, "chat", { chatId });
    await expect
      .poll(() => f.store.listRuns({ flowId })[0])
      .toMatchObject({
        state: "needs_login",
        cause: { code: "agent_signed_out", params: { agent: "codex" } },
      });
    const runId = f.store.listRuns({ flowId })[0]?.id;
    const before = readFakeCodexCalls(f.home).length;
    expect(readFakeCodexCalls(f.home).filter((row) => row.args[0] === "exec")).toEqual([]);
    const steps = f.store.listSteps(runId ?? "");
    expect(await f.service.call("runs.resume", { runId })).toMatchObject({ outcome: "still_stuck" });
    expect(f.store.listSteps(runId ?? "")).toEqual(steps);
    expect(
      readFakeCodexCalls(f.home)
        .slice(before)
        .map((row) => row.args),
    ).toEqual([profile.status.args]);
    writeFakeCodexScript(f.home, {
      profile,
      signedIn: true,
      events: [threadStarted, ...codexResult("done")],
    });
    await f.service.call("agents.rescan", {});
    expect(await f.service.call("runs.resume", { runId })).toMatchObject({ outcome: "resumed" });
    await expect.poll(() => f.store.getRun(runId ?? "")?.state).toBe("done");
    expect(readFakeCodexCalls(f.home).filter((row) => row.args[0] === "exec")).toHaveLength(1);
    expect(readFakeCalls(f.home).filter((row) => row.kind === "call" && row.args.includes("-p"))).toEqual([]);
  } finally {
    f.close();
  }
});

test("TC-j25-32 agent usage reports a live quota rejection", async () => {
  const f = await fixture();
  const registry = createAgentRegistry({
    store: f.store,
    cwd: f.home,
    env: {},
    now: () => new Date("2026-11-23T00:00:00Z"),
    extraDirs: [],
    quotaOf: () => ({ rejectedUntil: Date.parse("2026-11-23T14:05:00Z") }),
  });
  try {
    expect((await registry.list())[0]?.usage).toEqual({
      status: "limited",
      resetsAt: "2026-11-23T14:05:00.000Z",
    });
  } finally {
    registry.stop();
    f.close();
  }
});

test("B-24.T6 Codex ChatGPT sign-in is billed on a plan and sign-out is unknown", async () => {
  const f = await fixture();
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.bin, "codex"));
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: true });
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{}, { state: "ready", billing: "plan" }],
    });
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: false });
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{}, { state: "needs_login", billing: "unknown" }],
    });
  } finally {
    f.close();
  }
});

test("B-22.T14 Codex signed-in status on stderr is ready with plan billing", async () => {
  const f = await fixture();
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.bin, "codex"));
    const script = { profile: AGENT_PROFILES.codex, signedIn: true, statusStream: "stderr" as const };
    writeFakeCodexScript(f.home, script);
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{}, { state: "ready", billing: "plan" }],
    });
  } finally {
    f.close();
  }
});

test("B-22.T14 Codex signed-out status on stderr needs login", async () => {
  const f = await fixture();
  try {
    symlinkSync(FAKE_CODEX_PATH, join(f.bin, "codex"));
    const script = { profile: AGENT_PROFILES.codex, signedIn: false, statusStream: "stderr" as const };
    writeFakeCodexScript(f.home, script);
    expect(await f.service.call("agents.rescan", {})).toMatchObject({
      agents: [{}, { state: "needs_login", billing: "unknown" }],
    });
  } finally {
    f.close();
  }
});
