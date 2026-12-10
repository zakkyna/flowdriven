import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChatView } from "@flowdriven/contracts";
import { expect, test, vi } from "vitest";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { createClaudeAdapter } from "../claude/adapter.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import { seedSampleFlow } from "../test-helpers/builders.ts";
import {
  FAKE_CLAUDE_PATH,
  FAKE_HELP,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import {
  FAKE_CODEX_PATH,
  readFakeCodexCalls,
  writeFakeCodexScript,
} from "../test-helpers/fake-codex-script.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createRunnerService } from "./service.ts";

async function fixture() {
  const home = makeFakeHome();
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(FAKE_CLAUDE_PATH, join(bin, "claude"));
  symlinkSync(FAKE_CODEX_PATH, join(bin, "codex"));
  writeFakeCodexScript(home, { profile: AGENT_PROFILES.codex, signedIn: true });
  const store = await openSqliteStore(":memory:");
  let n = 0;
  let ms = Date.parse("2026-11-23T00:00:00.000Z");
  const catalog = AGENT_CATALOG.map((entry) => ({ ...structuredClone(entry), toolFreeChat: true }));
  const service = createRunnerService({
    store,
    dataDir: home,
    mode: "demo",
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
    now: () => new Date(++ms),
    agents: {
      catalog,
      extraDirs: [],
      claudePath: join(bin, "claude"),
      codexPath: join(bin, "codex"),
    },
    newId: (prefix) => `${prefix}-${String(++n).padStart(12, "0")}`,
  });
  await service.start().settled;
  await service.call("settings.update", {
    patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
  });
  return {
    home,
    store,
    catalog,
    service,
    create: () => service.call("chats.create", {}) as Promise<{ chatId: string; reused: boolean }>,
    get: (chatId: string) => service.call("chats.get", { chatId }) as Promise<ChatView>,
    addPersonMessage(chatId: string, text = "hello") {
      const seq = (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1;
      store.putMessage({
        id: `msg-${String(++n).padStart(12, "0")}`,
        chatId,
        seq,
        at: new Date(++ms).toISOString(),
        role: "person",
        kind: "text",
        outside: false,
        text,
      });
    },
    close() {
      service.stop();
      store.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("TC-j31-01 a new chat starts with the main agent's default model and empty chats reuse with current main", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    expect(a.reused).toBe(false);
    f.addPersonMessage(a.chatId);
    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "codex", model: "gpt-6.1-sol" } },
    });
    const b = await f.create();
    expect(b.reused).toBe(false);
    expect((await f.get(a.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect((await f.get(b.chatId)).chat).toMatchObject({ agent: "codex", model: "gpt-6.1-sol" });
    expect(f.store.getChat(a.chatId)).toMatchObject({ agentSource: "main_default" });
    expect(f.store.getChat(b.chatId)).toMatchObject({ agentSource: "main_default" });
    const claudeModels = (await f.service.call("agents.models", { agentId: "claude-code" })) as {
      id: string;
      isDefault: boolean;
    }[];
    expect(claudeModels.filter((m) => m.isDefault).map((m) => m.id)).toEqual(["claude-sonnet-5-5"]);

    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
    });
    const reused = await f.create();
    expect(reused).toEqual({ chatId: b.chatId, reused: true });
    expect((await f.get(b.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
  } finally {
    f.close();
  }
});

test("TC-j31-06 a choice changes only that chat with note and audit", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    f.addPersonMessage(a.chatId, "Example chat");
    const b = await f.create();
    f.addPersonMessage(b.chatId, "Second chat");
    await f.service.call("chats.setAgent", {
      chatId: a.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    const c = await f.create();
    expect((await f.get(a.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-opus-5-5" });
    expect(f.store.getChat(a.chatId)).toMatchObject({ agentSource: "person" });
    expect((await f.get(b.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect((await f.get(c.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect(await f.service.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
    });
    expect((await f.get(a.chatId)).messages).toMatchObject([
      { kind: "text", text: "Example chat" },
      {
        role: "flowdriven",
        kind: "note",
        line: { key: "chat.agentChanged", params: { agent: "claude-code", model: "claude-opus-5-5" } },
      },
    ]);
    expect((await f.get(b.chatId)).messages).toHaveLength(1);
    expect((await f.get(c.chatId)).messages).toHaveLength(0);
    expect(
      (
        (await f.service.call("audit.list", {})) as { kind: string; detail: Record<string, unknown> }[]
      ).filter((row) => row.kind === "chat_agent_changed"),
    ).toMatchObject([{ detail: { chatId: a.chatId, agent: "claude-code", model: "claude-opus-5-5" } }]);
  } finally {
    f.close();
  }
});

test("TC-j31-23 an unlisted or malformed model id is refused and the choice stays", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    await expect(
      f.service.call("chats.setAgent", { chatId: a.chatId, agent: "claude-code", model: "opus-9" }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "model_unknown" });
    for (const model of [
      "--dangerously-skip-permissions",
      "claude-opus-5-5 --yolo",
      "Opus",
      "a".repeat(65),
    ]) {
      await expect(
        f.service.call("chats.setAgent", { chatId: a.chatId, agent: "claude-code", model }),
      ).rejects.toMatchObject({ code: "invalid_input" });
    }
    await expect(
      f.service.call("chats.setAgent", { chatId: a.chatId, agent: "nope", model: "claude-opus-5-5" }),
    ).rejects.toMatchObject({ code: "not_found", reason: "agent_unknown" });
    await expect(
      f.service.call("settings.update", {
        patch: { mainAgent: { agent: "claude-code", model: "opus-9" } },
      }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "model_unknown" });
    expect((await f.get(a.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect(f.store.getChat(a.chatId)).toMatchObject({ agentSource: "main_default" });
    expect((await f.get(a.chatId)).messages).toHaveLength(0);
    expect(f.store.listAudit().filter((row) => row.kind === "chat_agent_changed")).toHaveLength(0);
  } finally {
    f.close();
  }
});

test("TC-j31-28 a model that went away falls back to the default once", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    const claude = f.catalog.find((entry) => entry.id === "claude-code");
    if (!claude) throw new Error("missing catalog");
    claude.models["2.1.318"] = (claude.models["2.1.318"] ?? [])
      .filter((m) => m.id !== "claude-sonnet-5-5")
      .map((m) => ({ ...m, isDefault: m.id === "claude-opus-5-5" }));
    await f.service.call("agents.rescan", {});
    const first = await f.get(a.chatId);
    const second = await f.get(a.chatId);
    expect(first.chat.model).toBe("claude-opus-5-5");
    expect(second.chat.model).toBe("claude-opus-5-5");
    expect(f.store.getChat(a.chatId)).toMatchObject({ model: "claude-opus-5-5", agentSource: "model_gone" });
    expect(second.messages).toMatchObject([
      {
        role: "flowdriven",
        kind: "note",
        line: {
          key: "chat.modelGone",
          params: { old: "Sonnet 5.5", agent: "claude-code", model: "claude-opus-5-5" },
        },
      },
    ]);
  } finally {
    f.close();
  }
});

test("TC-j31-35 run agent, model and chat_agent_changed audit are recorded", async () => {
  const f = await fixture();
  try {
    const chat = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: chat.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    const { manifest, hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const at = "2026-11-23T00:00:10.000Z";
    const chatRunId = "run-000000000001";
    const schedRunId = "run-000000000002";
    f.store.createRun({
      id: chatRunId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "done",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
      endedAt: at,
      agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" },
      start: { source: "chat", chatId: chat.chatId },
    });
    f.store.claimStart({
      id: "start-000000000001",
      flowId: manifest.id,
      at,
      source: "chat",
      outcome: "started",
      runId: chatRunId,
      chatId: chat.chatId,
      request: { chatId: chat.chatId },
      agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" },
      flowHash: hash,
    });
    f.store.appendAudit({
      at,
      kind: "start_requested",
      runId: chatRunId,
      detail: {
        flowId: manifest.id,
        source: "chat",
        outcome: "started",
        startId: "start-000000000001",
        runId: chatRunId,
      },
    });
    f.store.createRun({
      id: schedRunId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "done",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
      endedAt: at,
      agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "main" },
      start: { source: "schedule" },
    });
    f.store.claimStart({
      id: "start-000000000002",
      flowId: manifest.id,
      at,
      source: "schedule",
      outcome: "started",
      runId: schedRunId,
      request: {},
      agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "main" },
      flowHash: hash,
    });
    f.store.appendAudit({
      at,
      kind: "start_requested",
      runId: schedRunId,
      detail: {
        flowId: manifest.id,
        source: "schedule",
        outcome: "started",
        startId: "start-000000000002",
        runId: schedRunId,
      },
    });

    expect(await f.service.call("runs.status", { runId: chatRunId })).toMatchObject({
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    expect(await f.service.call("runs.status", { runId: schedRunId })).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(f.store.listStarts()).toMatchObject([
      { runId: chatRunId, agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" } },
      { runId: schedRunId, agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "main" } },
    ]);
    expect(await f.service.call("audit.list", { runId: chatRunId })).toMatchObject([
      {
        kind: "start_requested",
        runId: chatRunId,
        detail: { source: "chat", outcome: "started", flowName: "Fill timesheet" },
      },
    ]);
    expect(await f.service.call("audit.list", { runId: schedRunId })).toMatchObject([
      {
        kind: "start_requested",
        runId: schedRunId,
        detail: { source: "schedule", outcome: "started", flowName: "Fill timesheet" },
      },
    ]);
    expect(await f.service.call("audit.list", {})).toContainEqual(
      expect.objectContaining({
        kind: "chat_agent_changed",
        detail: { chatId: chat.chatId, agent: "claude-code", model: "claude-opus-5-5" },
      }),
    );
  } finally {
    f.close();
  }
});

test("chats.delete during a held first scan makes setAgent answer not_found and leaves no row, note or message", async () => {
  const home = makeFakeHome();
  const bin = join(home, "bin");
  mkdirSync(bin);
  const startedFile = join(home, "scan-started");
  const releaseFile = join(home, "scan-release");
  const claudeScript = join(bin, "claude");
  writeFileSync(
    claudeScript,
    `#!/usr/bin/env node
const { existsSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2).join(" ");
if (args === "--version") {
  writeFileSync(${JSON.stringify(startedFile)}, "1");
  const timer = setInterval(() => {
    if (existsSync(${JSON.stringify(releaseFile)})) {
      clearInterval(timer);
      console.log("2.1.318");
      process.exit(0);
    }
  }, 10);
} else if (args === "--help") {
  console.log(${JSON.stringify(FAKE_HELP)});
} else if (args === "auth status --json") {
  console.log('{"loggedIn":true,"authMethod":"subscription"}');
}
`,
  );
  chmodSync(claudeScript, 0o755);
  const store = await openSqliteStore(":memory:");
  let n = 0;
  let ms = Date.parse("2026-11-23T00:00:00.000Z");
  const service = createRunnerService({
    store,
    dataDir: home,
    mode: "demo",
    env: { HOME: home, PATH: `${bin}:${dirname(process.execPath)}` },
    now: () => new Date(++ms),
    agents: {
      extraDirs: [],
      catalog: AGENT_CATALOG.map((entry) => ({ ...entry, toolFreeChat: true })),
      claudePath: claudeScript,
      codexPath: join(bin, "codex"),
    },
    newId: (prefix) => `${prefix}-${String(++n).padStart(12, "0")}`,
  });
  try {
    const created = (await service.call("chats.create", {})) as { chatId: string };
    const pending = service.call("chats.setAgent", {
      chatId: created.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    await expect.poll(() => existsSync(startedFile)).toBe(true);
    await service.call("chats.delete", { chatId: created.chatId });
    writeFileSync(releaseFile, "go");
    await expect(pending).rejects.toMatchObject({ code: "not_found" });
    expect(store.getChat(created.chatId)).toBeUndefined();
    expect(store.listMessages(created.chatId)).toEqual([]);
    expect(store.listAudit().filter((row) => row.kind === "chat_agent_changed")).toEqual([]);
  } finally {
    if (!existsSync(releaseFile)) writeFileSync(releaseFile, "go");
    service.stop();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("TC-j31-17 an agent that is not ready cannot be chosen and nothing is sent to it", async () => {
  const f = await fixture();
  try {
    f.store.putSetting("agentPermission", "on");
    const c1 = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: c1.chatId,
      agent: "codex",
      model: "gpt-6.1-sol",
    });
    const other = await f.create();
    expect((await f.get(other.chatId)).chat.agent).toBe("claude-code");

    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: false });
    await f.service.call("agents.rescan", {});
    expect(f.store.getHarnessState("codex")?.state).toBe("needs_login");

    const claudeCallsBefore = readFakeCalls(f.home).length;
    const codexCallsBefore = readFakeCodexCalls(f.home).length;

    await expect(
      f.service.call("chats.setAgent", {
        chatId: other.chatId,
        agent: "codex",
        model: "gpt-6.1-sol",
      }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "agent_not_ready" });
    expect((await f.get(other.chatId)).chat).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });

    const sent = (await f.service.call("chats.send", {
      chatId: c1.chatId,
      text: "run fill timesheet",
    })) as { messageId: string; turn: string };
    expect(sent.turn).toBe("not_ready");

    const personMsg = f.store.getMessage(sent.messageId);
    expect(personMsg).toMatchObject({ role: "person", kind: "text", text: "run fill timesheet" });
    expect(personMsg?.turn).toBeUndefined();

    const view = await f.get(c1.chatId);
    expect(view.messages.at(-1)?.card).toMatchObject({
      type: "agent_needed",
      state: "open",
      need: "sign_in",
      agentId: "codex",
      agentName: "Codex",
    });

    expect(readFakeCalls(f.home)).toHaveLength(claudeCallsBefore);
    expect(readFakeCodexCalls(f.home)).toHaveLength(codexCallsBefore);
    expect(await f.service.call("runs.list", {})).toEqual([]);
    expect(f.store.listStarts()).toEqual([]);
  } finally {
    f.close();
  }
});

test("TC-j31-18 permission off allows agent listing but refuses chats.send without calling agents", async () => {
  const f = await fixture();
  try {
    f.store.putSetting("agentPermission", "off");
    expect(await f.service.call("agents.list", {})).toMatchObject([
      { id: "claude-code", state: "ready" },
      { id: "codex", state: "ready" },
    ]);
    expect(await f.service.call("agents.models", { agentId: "claude-code" })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "claude-sonnet-5-5" })]),
    );
    expect(await f.service.call("agents.models", { agentId: "codex" })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "gpt-6.1-sol" })]),
    );

    const claudeCallsBefore = readFakeCalls(f.home).length;
    const codexCallsBefore = readFakeCodexCalls(f.home).length;

    const { chatId } = await f.create();
    await expect(f.service.call("chats.send", { chatId, text: "hello" })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    expect(f.store.listMessages(chatId)).toEqual([]);
    expect(readFakeCalls(f.home)).toHaveLength(claudeCallsBefore);
    expect(readFakeCodexCalls(f.home)).toHaveLength(codexCallsBefore);
    expect(await f.service.call("runs.list", {})).toEqual([]);
    expect(f.store.listStarts()).toEqual([]);
  } finally {
    f.close();
  }
});

test("TC-j31-31 retry keeps the recorded agent and model after a restart", async () => {
  const f = await fixture();
  try {
    const chat = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: chat.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    f.addPersonMessage(chat.chatId);
    const otherChat = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: otherChat.chatId,
      agent: "codex",
      model: "gpt-6.1-sol",
    });
    const { parseManifest } = await import("@flowdriven/sdk");
    const { scriptedHarness } = await import("../scripted-harness.ts");
    const parsed = parseManifest({
      format: "flowdriven-flow/1.1",
      id: "local.retry-agent",
      name: "Retry",
      kind: "build",
      steps: [{ id: "a", do: "worker", instructions: "Work", checks: [{ type: "contains", pattern: "ok" }] }],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const harness = scriptedHarness({ steps: { a: [{ exit: "quota" }, { text: "ok" }] } });
    const first = createRunnerService({ store: f.store, dataDir: f.home, mode: "demo", harness });
    first.engine.registerFlow(parsed.manifest, `sha256:${"0".repeat(64)}`);
    const run = await first.engine.startRun(parsed.manifest.id, {
      project: f.home,
      agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" },
      start: { source: "chat", chatId: chat.chatId },
    });
    f.store.updateRun(run.id, { state: "interrupted" });
    first.stop();
    await f.service.call("chats.setAgent", {
      chatId: chat.chatId,
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });
    f.store.putSetting("agentPermission", "on");
    writeFakeScript(f.home, { plays: [{ when: "", actions: [{ do: "result", result: "ok" }] }] });
    let adapterId = 0;
    const adapter = createClaudeAdapter({
      claudePath: () => FAKE_CLAUDE_PATH,
      env: () => ({ HOME: f.home, PATH: process.env.PATH }),
      controlRoot: join(f.home, "control"),
      audit: (kind, runId, detail) =>
        f.store.appendAudit({ at: new Date().toISOString(), kind, runId, detail }),
      newId: (prefix) => `${prefix}-${++adapterId}`,
    });
    const before = readFakeCalls(f.home).length;
    const second = createRunnerService({ store: f.store, dataDir: f.home, mode: "demo", harness: adapter });
    try {
      expect((await f.get(chat.chatId)).chat).toMatchObject({
        agent: "claude-code",
        model: "claude-sonnet-5-5",
      });
      expect((await f.get(otherChat.chatId)).chat).toMatchObject({ agent: "codex", model: "gpt-6.1-sol" });
      expect(await second.call("runs.resume", { runId: run.id })).toMatchObject({
        outcome: "resumed",
        run: { agent: "claude-code", model: "claude-opus-5-5" },
      });
      await vi.waitFor(() => expect(f.store.getRun(run.id)?.state).toBe("done"), WAIT);
      const calls = readFakeCalls(f.home)
        .slice(before)
        .filter((call) => call.kind === "call");
      expect(calls).toHaveLength(1);
      const args = calls[0]?.args ?? [];
      expect(args[args.indexOf("--model") + 1]).toBe("claude-opus-5-5");
    } finally {
      second.stop();
    }
  } finally {
    f.close();
  }
});

test("B-22.T23 a chat uses a chat-capable agent when Codex is the main agent", async () => {
  const f = await fixture();
  try {
    const codex = f.catalog.find((entry) => entry.id === "codex");
    if (!codex) throw new Error("Missing Codex");
    codex.toolFreeChat = false;
    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "codex", model: "gpt-6.1-sol" } },
    });
    const { chatId } = await f.create();
    expect((await f.get(chatId)).chat.agent).toBe("claude-code");
  } finally {
    f.close();
  }
});
