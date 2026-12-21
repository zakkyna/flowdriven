import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChatSummary, ChatView } from "@flowdriven/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import { flowWithRules, pendingDecision, seedSampleFlow, standingRule } from "../test-helpers/builders.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import {
  FAKE_CLAUDE_PATH,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import { FAKE_CODEX_PATH, writeFakeCodexScript } from "../test-helpers/fake-codex-script.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createRunnerService } from "./service.ts";

afterEach(() => cleanup());

test("R-23 run offers keep server-only values out of chat views and act results", async () => {
  const f = await fixture();
  try {
    const { chatId } = await f.create();
    const card = {
      type: "run_offer",
      state: "open" as const,
      flowId: "example.fill-timesheet",
      name: "Fill timesheet",
      schedule: {
        type: "manual" as const,
        whenItsTime: "ask" as const,
        needsAnswers: false,
        canUseLast: false,
      },
      typedValues: { customer: { type: "text" as const, value: "Bakery Sari" } },
      outsideInputs: ["customer"],
    };
    f.store.putMessage({
      id: "r23-run-offer",
      chatId,
      seq: 1,
      at: "2026-11-23T00:00:00.000Z",
      role: "flowdriven",
      kind: "card",
      outside: false,
      line: { key: "chat.flowReady", params: { flow: "Fill timesheet" } },
      card,
    });

    const view = await f.get(chatId);
    expect(view.messages.find((message) => message.id === "r23-run-offer")?.card).toMatchObject({
      type: "run_offer",
      flowId: "example.fill-timesheet",
    });
    expect(JSON.stringify(view.messages)).not.toContain("typedValues");
    expect(JSON.stringify(view.messages)).not.toContain("outsideInputs");

    const result = (await f.service.call("chats.act", {
      chatId,
      messageId: "r23-run-offer",
      action: "not_now",
    })) as { card: Record<string, unknown> };
    expect(result.card.type).toBe("run_offer");
    expect(result.card).not.toHaveProperty("typedValues");
    expect(result.card).not.toHaveProperty("outsideInputs");
  } finally {
    f.close();
  }
});

test("R-30 a chat still opens when one old card cannot be shown", async () => {
  const f = await fixture();
  try {
    const { chatId } = await f.create();
    f.addMessage(chatId, "person", "before");
    const at = "2026-11-23T00:00:00.000Z";
    const flow = seedSampleFlow(f.store, "example.build-apk");
    f.store.putDraft({
      id: "r30-invalid-draft",
      chatId,
      messageId: "r30-invalid-card",
      kind: "change",
      state: "drafted",
      createdAt: at,
      updatedAt: at,
      files: f.store.getFlow(flow.manifest.id, flow.hash)?.files ?? {},
      hash: flow.hash,
      name: "Build APK",
      nameAdjusted: false,
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
      flowId: flow.manifest.id,
      baseHash: flow.hash,
    });
    const card = { type: "change", state: "open" as const, draftId: "r30-invalid-draft" };
    f.store.putMessage({
      id: "r30-invalid-card",
      chatId,
      seq: 2,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card,
    });
    const draft = f.store.getDraft("r30-invalid-draft");
    if (!draft) throw new Error("Missing draft");
    const firstStep = flow.manifest.steps[0];
    if (!firstStep) throw new Error("Missing flow step");
    f.store.putDraft({
      ...draft,
      files: {
        ...draft.files,
        "flow.yaml": JSON.stringify({
          ...flow.manifest,
          steps: Array.from({ length: 51 }, (_, index) => ({
            ...firstStep,
            id: `legacy-step-${index}`,
          })),
        }),
      },
    });
    f.addMessage(chatId, "person", "after");

    const view = await f.get(chatId);
    expect(view.messages).toHaveLength(2);
    expect(view.messages.map((message) => message.text).filter((text) => text !== undefined)).toEqual([
      "before",
      "after",
    ]);
    expect(f.store.listAudit().filter((entry) => entry.kind === "invalid_chat_message")).toEqual([
      expect.objectContaining({
        kind: "invalid_chat_message",
        detail: { chatId, messageId: "r30-invalid-card" },
      }),
    ]);
  } finally {
    f.close();
  }
});

async function fixture(
  dbPath = ":memory:",
  brain?: ReturnType<typeof createFakeBrain>,
  markChanged?: (topic: string) => void,
) {
  const home = makeFakeHome();
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(FAKE_CLAUDE_PATH, join(bin, "claude"));
  symlinkSync(FAKE_CODEX_PATH, join(bin, "codex"));
  writeFakeCodexScript(home, { profile: AGENT_PROFILES.codex, signedIn: true });
  const store = await openSqliteStore(dbPath);
  let n = 0;
  let ms = Date.parse("2026-11-23T00:00:00.000Z");
  const catalog = AGENT_CATALOG.map((entry) => ({ ...structuredClone(entry), toolFreeChat: true }));
  const service = createRunnerService({
    store,
    brain,
    markChanged,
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
  store.putSetting("agentPermission", "on");
  await service.call("settings.update", {
    patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
  });
  return {
    home,
    dbPath,
    store,
    catalog,
    service,
    create: () => service.call("chats.create", {}) as Promise<{ chatId: string; reused: boolean }>,
    get: (chatId: string) => service.call("chats.get", { chatId }) as Promise<ChatView>,
    addMessage(chatId: string, role: "person" | "agent", text: string) {
      const seq = (store.listMessages(chatId).at(-1)?.seq ?? 0) + 1;
      store.putMessage({
        id: `msg-${String(++n).padStart(12, "0")}`,
        chatId,
        seq,
        at: new Date(++ms).toISOString(),
        role,
        kind: role === "person" ? "text" : "reply",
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

test("TC-AST-25 chats.setAgent changes one chat, posts note, audits and validates agent/model", async () => {
  const f = await fixture();
  try {
    const c1 = await f.create();
    f.addMessage(c1.chatId, "person", "first chat");
    const c2 = await f.create();
    const { manifest, hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const runId = "run-000000000001";
    f.store.createRun({
      id: runId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "running",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-23T00:00:05.000Z",
      agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "chat" },
      start: { source: "chat", chatId: c1.chatId },
    });

    const summary = (await f.service.call("chats.setAgent", {
      chatId: c1.chatId,
      agent: "codex",
      model: "gpt-6.1-sol",
    })) as ChatSummary;
    expect(summary).toMatchObject({ id: c1.chatId, agent: "codex", model: "gpt-6.1-sol" });
    expect((await f.get(c1.chatId)).chat).toMatchObject({ agent: "codex", model: "gpt-6.1-sol" });
    expect(f.store.getChat(c1.chatId)).toMatchObject({ agentSource: "person" });
    expect((await f.get(c2.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect(await f.service.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
    });
    expect((await f.get(c1.chatId)).messages).toMatchObject([
      { kind: "text", text: "first chat" },
      {
        role: "flowdriven",
        kind: "note",
        line: { key: "chat.agentChanged", params: { agent: "codex", model: "gpt-6.1-sol" } },
      },
    ]);
    expect(
      (
        (await f.service.call("audit.list", {})) as { kind: string; detail: Record<string, unknown> }[]
      ).filter((row) => row.kind === "chat_agent_changed"),
    ).toMatchObject([{ detail: { chatId: c1.chatId, agent: "codex", model: "gpt-6.1-sol" } }]);
    expect(await f.service.call("runs.status", { runId })).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });

    await expect(
      f.service.call("chats.setAgent", { chatId: c1.chatId, agent: "codex", model: "gpt-6.1-nova" }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "model_unknown" });
    await expect(
      f.service.call("chats.setAgent", { chatId: c1.chatId, agent: "gemini", model: "gpt-6.1-sol" }),
    ).rejects.toMatchObject({ code: "not_found", reason: "agent_unknown" });

    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: false });
    await f.service.call("agents.rescan", {});
    await expect(
      f.service.call("chats.setAgent", { chatId: c1.chatId, agent: "codex", model: "gpt-6.1-sol" }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "agent_not_ready" });
  } finally {
    f.close();
  }
});

test("TC-AST-26 a model that is no longer offered falls back to default once while running run keeps old model", async () => {
  const f = await fixture();
  try {
    const c1 = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: c1.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    const { manifest, hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const runId = "run-000000000001";
    f.store.createRun({
      id: runId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "running",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-23T00:00:05.000Z",
      agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" },
      start: { source: "chat", chatId: c1.chatId },
    });

    const claude = f.catalog.find((entry) => entry.id === "claude-code");
    if (!claude) throw new Error("missing catalog");
    claude.models["2.1.318"] = (claude.models["2.1.318"] ?? []).filter((m) => m.id !== "claude-opus-5-5");
    await f.service.call("agents.rescan", {});

    const view1 = await f.get(c1.chatId);
    const view2 = await f.get(c1.chatId);
    expect(view1.chat.model).toBe("claude-sonnet-5-5");
    expect(view2.chat.model).toBe("claude-sonnet-5-5");
    expect(f.store.getChat(c1.chatId)).toMatchObject({
      model: "claude-sonnet-5-5",
      agentSource: "model_gone",
    });
    expect(view2.messages.filter((m) => m.line?.key === "chat.modelGone")).toMatchObject([
      {
        role: "flowdriven",
        kind: "note",
        line: {
          key: "chat.modelGone",
          params: { old: "Opus 5.5", agent: "claude-code", model: "claude-sonnet-5-5" },
        },
      },
    ]);
    expect(await f.service.call("runs.status", { runId })).toMatchObject({
      agent: "claude-code",
      model: "claude-opus-5-5",
    });

    writeFakeScript(f.home, {
      plays: [
        {
          when: "next turn check",
          actions: [
            {
              do: "result",
              structured: { intent: "answer", reply: "Used fallback", language: "en" },
            },
          ],
        },
      ],
    });
    await f.service.call("chats.send", { chatId: c1.chatId, text: "next turn check" });
    await vi.waitFor(() =>
      expect(f.store.listMessages(c1.chatId).some((m) => m.text === "Used fallback")).toBe(true),
    );
    const playCalls = readFakeCalls(f.home).filter((c) => c.kind === "call" && c.args.includes("-p"));
    expect(playCalls).toHaveLength(1);
    const firstArgs = playCalls[0]?.kind === "call" ? playCalls[0].args : [];
    expect(firstArgs[firstArgs.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    expect(firstArgs[firstArgs.indexOf("--model") + 1]).not.toBe("claude-opus-5-5");
  } finally {
    f.close();
  }
});

test("TC-SR4-06 unlisted model is refused and gone model falls back", async () => {
  const f = await fixture();
  try {
    const c1 = await f.create();
    await expect(
      f.service.call("chats.setAgent", {
        chatId: c1.chatId,
        agent: "claude-code",
        model: "gpt-6.1-sol",
      }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "model_unknown" });
    expect((await f.get(c1.chatId)).chat).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });

    await f.service.call("chats.setAgent", {
      chatId: c1.chatId,
      agent: "claude-code",
      model: "claude-haiku-5-5",
    });
    const c2 = await f.create();
    await f.service.call("chats.setAgent", {
      chatId: c2.chatId,
      agent: "claude-code",
      model: "claude-haiku-5-5",
    });
    const claude = f.catalog.find((entry) => entry.id === "claude-code");
    if (!claude) throw new Error("missing catalog");
    claude.models["2.1.318"] = (claude.models["2.1.318"] ?? []).filter((m) => m.id !== "claude-haiku-5-5");
    await f.service.call("agents.rescan", {});

    const view = await f.get(c1.chatId);
    expect(view.chat.model).toBe("claude-sonnet-5-5");
    expect(f.store.getChat(c1.chatId)).toMatchObject({
      model: "claude-sonnet-5-5",
      agentSource: "model_gone",
    });
    expect(view.messages.filter((m) => m.line?.key === "chat.modelGone")).toMatchObject([
      {
        line: {
          key: "chat.modelGone",
          params: { old: "Haiku 5.5", agent: "claude-code", model: "claude-sonnet-5-5" },
        },
      },
    ]);

    writeFakeScript(f.home, {
      plays: [
        {
          when: "check model flag",
          actions: [
            {
              do: "result",
              structured: { intent: "answer", reply: "Fallback ok", language: "en" },
            },
          ],
        },
      ],
    });
    await f.service.call("chats.send", { chatId: c2.chatId, text: "check model flag" });
    await vi.waitFor(() =>
      expect(f.store.listMessages(c2.chatId).some((m) => m.text === "Fallback ok")).toBe(true),
    );
    expect(f.store.getChat(c2.chatId)).toMatchObject({
      model: "claude-sonnet-5-5",
      agentSource: "model_gone",
    });
    expect(f.store.listMessages(c2.chatId).filter((m) => m.line?.key === "chat.modelGone")).toHaveLength(1);
    const playCalls = readFakeCalls(f.home).filter((c) => c.kind === "call" && c.args.includes("-p"));
    expect(playCalls).toHaveLength(1);
    for (const call of playCalls) {
      if (call.kind === "call") {
        expect(call.args[call.args.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
        expect(call.args).not.toContain("claude-haiku-5-5");
      }
    }
  } finally {
    f.close();
  }
});

test("TC-STO-35 deleting a chat leaves no text behind and keeps runs, usage and audit", async () => {
  const dbPath = tempPath();
  const f = await fixture(dbPath);
  const marker = "zq-marker-8841-invoice";
  try {
    const { chatId } = await f.create();
    f.addMessage(chatId, "person", `Please process ${marker}`);
    f.addMessage(chatId, "agent", `Reply for ${marker}`);
    f.store.putDraft({
      id: "draft-000000000001",
      chatId,
      messageId: "msg-000000000001",
      kind: "new_flow",
      state: "drafted",
      createdAt: "2026-11-23T00:00:01.000Z",
      updatedAt: "2026-11-23T00:00:01.000Z",
      files: { "flow.yaml": marker },
      hash: `sha256:${"a".repeat(64)}`,
      name: "Draft",
      nameAdjusted: false,
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
    });
    f.store.putQuestion({
      id: "wq-000000000001",
      flowId: "example.fill-timesheet",
      chatId,
      messageId: "msg-000000000001",
      kind: "inputs",
      state: "open",
      createdAt: "2026-11-23T00:00:02.000Z",
      updatedAt: "2026-11-23T00:00:02.000Z",
      source: "schedule",
      proactive: true,
      flowHash: `sha256:${"a".repeat(64)}`,
      given: {},
      missing: ["duration"],
      pendingStart: { startId: "start-000000000001", source: "schedule", request: {} },
    });
    const { manifest, hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const runId = "run-000000000001";
    f.store.createRun({
      id: runId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "running",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-23T00:00:03.000Z",
      agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "chat" },
      start: { source: "chat", chatId },
    });
    f.store.addUsage({
      at: "2026-11-23T00:00:04.000Z",
      runId: chatId,
      stepId: "msg-000000000001",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [{ model: "claude-sonnet-5-5", input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }],
      turns: 1,
      wallMs: 50,
      queuedMs: 0,
      exit: "ok",
      billing: "plan",
    });

    expect(await f.service.call("chats.delete", { chatId })).toEqual({ deleted: true });
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all();
    } finally {
      db.close();
    }

    await expect(f.service.call("chats.delete", { chatId })).rejects.toMatchObject({ code: "not_found" });
    await expect(f.service.call("chats.get", { chatId })).rejects.toMatchObject({ code: "not_found" });
    expect(f.store.getChat(chatId)).toBeUndefined();
    expect(f.store.listMessages(chatId)).toEqual([]);
    expect(f.store.listDrafts(chatId)).toEqual([]);
    expect(f.store.listQuestions().filter((q) => q.chatId === chatId)).toEqual([]);
    expect(f.store.getRun(runId)?.state).toBe("running");
    expect(f.store.listUsage({ runId: chatId })).toHaveLength(1);

    const audit = await f.service.call("audit.list", {});
    expect(audit).toContainEqual(
      expect.objectContaining({
        kind: "question_closed",
        detail: {
          questionId: "wq-000000000001",
          flowId: "example.fill-timesheet",
          chatId,
          kind: "inputs",
          state: "closed",
          why: "chat_deleted",
        },
      }),
    );
    expect(audit).toContainEqual(
      expect.objectContaining({
        kind: "chat_deleted",
        detail: { chatId, messages: 2 },
      }),
    );
    expect(JSON.stringify(audit)).not.toContain(marker);
    expect(readFileSync(dbPath).includes(Buffer.from(marker))).toBe(false);
    if (existsSync(`${dbPath}-wal`)) {
      expect(readFileSync(`${dbPath}-wal`).includes(Buffer.from(marker))).toBe(false);
    }
  } finally {
    f.close();
  }
});

test("TC-SR7-11 deleting a flow and a chat leaves prior audit and removes chat bytes", async () => {
  const dbPath = tempPath();
  const f = await fixture(dbPath);
  const marker = "sr7-delete-marker-991";
  try {
    const { manifest, hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const rule = standingRule(f.store);
    f.store.createRun({
      id: "run-000000000001",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "done",
      project: f.home,
      inputs: {},
      params: {},
      requirements: [],
      startedAt: "2026-11-23T00:00:01.000Z",
      endedAt: "2026-11-23T00:00:02.000Z",
    });
    const { chatId } = await f.create();
    f.addMessage(chatId, "person", marker);
    f.addMessage(chatId, "agent", `${marker} response`);
    f.store.appendAudit({
      at: "2026-11-23T00:00:03.000Z",
      kind: "rule_used",
      runId: "run-000000000001",
      detail: { ruleId: rule.id, flowId: manifest.id },
    });
    const beforeAudit = f.store.listAudit();

    await f.service.call("flows.delete", { flowId: manifest.id });
    await f.service.call("chats.delete", { chatId });
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").all();
    } finally {
      db.close();
    }

    const afterAudit = f.store.listAudit();
    expect(afterAudit.slice(0, beforeAudit.length)).toEqual(beforeAudit);
    expect(afterAudit).toContainEqual(
      expect.objectContaining({
        kind: "flow_deleted",
        detail: expect.objectContaining({ flowId: manifest.id }),
      }),
    );
    expect(afterAudit).toContainEqual(
      expect.objectContaining({ kind: "chat_deleted", detail: { chatId, messages: 2 } }),
    );
    expect(f.store.listMessages(chatId)).toEqual([]);
    expect(readFileSync(dbPath).includes(Buffer.from(marker))).toBe(false);
    if (existsSync(`${dbPath}-wal`)) {
      expect(readFileSync(`${dbPath}-wal`).includes(Buffer.from(marker))).toBe(false);
    }
  } finally {
    f.close();
  }
});

test("TC-AST-13 send stores the message and clears the composer immediately", async () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "reply", language: "en" }, hold }]);
  const events: string[] = [];
  const f = await fixture(":memory:", brain, (topic) => events.push(topic));
  try {
    const { chatId } = await f.create();
    await f.service.call("chats.setComposer", { chatId, text: "draft" });
    expect(await f.service.call("chats.send", { chatId, text: "hi" })).toMatchObject({ turn: "queued" });
    expect(f.store.listMessages(chatId)).toMatchObject([{ role: "person", kind: "text", text: "hi" }]);
    expect((await f.get(chatId)).composerText).toBe("");
    await vi.waitFor(() => expect(brain.calls).toHaveLength(1), WAIT);
    expect((await f.get(chatId)).turn.state).toBe("thinking");
    expect(events).toContain("chats");
  } finally {
    release();
    await Promise.resolve();
    f.close();
  }
});

test("TC-AST-17 first message sets a stable title and moves the chat up", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    f.addMessage(a.chatId, "agent", "existing");
    const b = await f.create();
    const text = "Please build the app for the staging server and upload it now";
    await f.service.call("chats.send", { chatId: a.chatId, text });
    expect(f.store.getChat(a.chatId)).toMatchObject({
      title: text.slice(0, 40),
      titleSource: "first_message",
    });
    expect(((await f.service.call("chats.list", {})) as ChatSummary[])[0]?.id).toBe(a.chatId);
    await f.service.call("chats.send", { chatId: a.chatId, text: "second" });
    expect(f.store.getChat(a.chatId)?.title).toBe(text.slice(0, 40));
    expect(b.chatId).not.toBe(a.chatId);
    const flowDriven = f.store.getChat(b.chatId);
    if (!flowDriven) throw new Error("missing chat");
    f.store.putChat({ ...flowDriven, title: "Scheduled", titleSource: "flowdriven", from: "flowdriven" });
    await f.service.call("chats.send", { chatId: b.chatId, text: "new message" });
    expect(f.store.getChat(b.chatId)).toMatchObject({ title: "Scheduled", titleSource: "flowdriven" });
  } finally {
    f.close();
  }
});

test("TC-AST-24 subject creation posts the make prompt and rejects a deleted flow", async () => {
  const f = await fixture();
  try {
    const a = await f.create();
    expect(await f.create()).toEqual({ chatId: a.chatId, reused: true });
    const made = (await f.service.call("chats.create", { subject: { kind: "make" } })) as { chatId: string };
    expect((await f.get(made.chatId)).messages).toMatchObject([
      { line: { key: "chat.tellMe" }, chips: [{ kind: "suggestion", label: { key: "chat.exampleMake" } }] },
    ]);
    const { hash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const improved = (await f.service.call("chats.create", {
      subject: { kind: "improve", flowId: "example.fill-timesheet" },
    })) as { chatId: string };
    expect((await f.get(improved.chatId)).messages).toMatchObject([
      {
        line: { key: "chat.whatToChange", params: { flow: "Fill timesheet" } },
        chips: [{ label: { key: "chat.improveSummary" } }, { label: { key: "chat.improveWeekday" } }],
      },
    ]);
    f.store.putSchedule({
      flowId: "example.fill-timesheet",
      type: "weekdays",
      time: "17:00",
      whenItsTime: "ask",
      setAt: "2026-11-23T00:00:00.000Z",
      setBy: "window",
      confirmedHash: hash,
    });
    const scheduled = (await f.service.call("chats.create", {
      subject: { kind: "improve", flowId: "example.fill-timesheet" },
    })) as { chatId: string };
    expect((await f.get(scheduled.chatId)).messages[0]?.chips).toHaveLength(1);
    await expect(
      f.service.call("chats.create", { subject: { kind: "improve", flowId: "deleted" } }),
    ).rejects.toMatchObject({ code: "not_found", reason: "flow_deleted" });
  } finally {
    f.close();
  }
});

test("TC-AST-27 chats.get exposes thinking and pages messages", async () => {
  const f = await fixture();
  try {
    const { chatId } = await f.create();
    f.addMessage(chatId, "person", "one");
    f.addMessage(chatId, "person", "two");
    f.addMessage(chatId, "person", "three");
    const { hash: fillHash } = seedSampleFlow(f.store, "example.fill-timesheet");
    const { hash: buildHash } = seedSampleFlow(f.store, "example.build-apk");
    const at = "2026-11-23T00:00:00.000Z";
    f.store.putDraft({
      id: "draft-1",
      chatId,
      messageId: "draft-card",
      kind: "change",
      state: "drafted",
      createdAt: at,
      updatedAt: at,
      files: f.store.getFlow("example.build-apk")?.files ?? {},
      hash: buildHash,
      name: "Build APK",
      nameAdjusted: false,
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
      flowId: "example.build-apk",
      baseHash: buildHash,
    });
    const confirmCard = {
      type: "confirm",
      state: "open" as const,
      flowId: "example.fill-timesheet",
      name: "Fill timesheet",
      hash: fillHash,
      // biome-ignore lint/suspicious/noThenProperty: This is the contract field.
      then: "start",
    };
    const changeCard = { type: "change", state: "open" as const, draftId: "draft-1" };
    f.store.putMessage({
      id: "confirm-card",
      chatId,
      seq: 4,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: confirmCard,
    });
    f.store.putMessage({
      id: "draft-card",
      chatId,
      seq: 5,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: changeCard,
    });
    const decision = pendingDecision(f.store, { id: "ap-000000000001", createdAt: at });
    const decisionCard = { type: "decision", state: "open" as const, approvalId: decision.id };
    f.store.putMessage({
      id: "decision-card",
      chatId,
      seq: 6,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: decisionCard,
    });
    await f.service.call("approvals.resolve", { approvalId: decision.id, decision: "approve" });
    const fillHead = f.store.getFlowHead("example.fill-timesheet");
    const buildHead = f.store.getFlowHead("example.build-apk");
    if (!fillHead || !buildHead) throw new Error("missing heads");
    f.store.putFlowHead({ ...fillHead, deletedAt: at });
    f.store.putFlowHead({ ...buildHead, headHash: `sha256:${"f".repeat(64)}` });
    const joined = await f.get(chatId);
    expect(joined.messages.find((m) => m.id === "decision-card")?.card).toMatchObject({
      type: "decision",
      decision: { state: "approved" },
    });
    expect(joined.messages.find((m) => m.id === "confirm-card")?.card).toMatchObject({
      type: "confirm",
      state: "flow_deleted",
    });
    expect(joined.messages.find((m) => m.id === "draft-card")?.card).toMatchObject({
      type: "change",
      state: "stale",
      draft: { id: "draft-1", state: "stale" },
    });
    const page = (await f.service.call("chats.get", { chatId, before: 4, limit: 2 })) as ChatView;
    expect(page.more).toBe(true);
    expect(page.messages.map((m) => m.text)).toEqual(["two", "three"]);
    expect(
      (
        (await f.service.call("chats.get", { chatId, before: page.messages[0]?.seq, limit: 2 })) as ChatView
      ).messages.map((m) => m.text),
    ).toEqual(["one"]);
  } finally {
    f.close();
  }
});

test("TC-AST-28 composer is saved silently and cleared by send", async () => {
  const events: string[] = [];
  const f = await fixture(":memory:", undefined, (topic) => events.push(topic));
  try {
    const { chatId } = await f.create();
    events.length = 0;
    expect(await f.service.call("chats.setComposer", { chatId, text: "Run Fill timesheet for" })).toEqual({});
    expect(events).toEqual([]);
    f.service.stop();
    const restarted = createRunnerService({ store: f.store, dataDir: f.home, mode: "demo" });
    try {
      await restarted.start().settled;
      expect(((await restarted.call("chats.get", { chatId })) as ChatView).composerText).toBe(
        "Run Fill timesheet for",
      );
      await restarted.call("chats.send", { chatId, text: "hello" });
      expect(((await restarted.call("chats.get", { chatId })) as ChatView).composerText).toBe("");
    } finally {
      restarted.stop();
    }
  } finally {
    f.close();
  }
});

test("TC-AST-14 with permission off or unset nothing is stored and composerText stays", async () => {
  for (const permission of ["off", "unset"] as const) {
    const brain = createFakeBrain([{ answer: { intent: "answer", reply: "nope", language: "en" } }]);
    const f = await fixture(":memory:", brain);
    try {
      const { chatId } = await f.create();
      f.store.putSetting("agentPermission", permission);
      await f.service.call("chats.setComposer", { chatId, text: "Run Fill timesheet" });

      await expect(
        f.service.call("chats.send", { chatId, text: "Run Fill timesheet" }),
      ).rejects.toMatchObject({ code: "not_allowed", reason: "permission_off" });

      const view = await f.get(chatId);
      expect(view.messages).toEqual([]);
      expect(view.composerText).toBe("Run Fill timesheet");
      expect(f.store.listMessages(chatId)).toEqual([]);
      expect(brain.calls).toEqual([]);
      expect(f.store.listStarts()).toEqual([]);
      expect(await f.service.call("runs.list", {})).toEqual([]);
    } finally {
      f.close();
    }
  }
});

test("TC-AST-15 an agent that is not ready posts agent_needed and runs no turn", async () => {
  // Pass 1: needs_login -> sign_in
  const brain1 = createFakeBrain([{ answer: { intent: "answer", reply: "nope", language: "en" } }]);
  const f1 = await fixture(":memory:", brain1);
  try {
    const { chatId } = await f1.create();
    expect(f1.store.getChat(chatId)?.agent).toBe("claude-code");
    writeFakeScript(f1.home, { auth: { loggedIn: false } });
    await f1.service.call("agents.rescan", {});
    expect(f1.store.getHarnessState("claude-code")?.state).toBe("needs_login");

    const res = (await f1.service.call("chats.send", { chatId, text: "hello" })) as {
      messageId: string;
      turn: string;
    };
    expect(res.turn).toBe("not_ready");

    const stored = f1.store.listMessages(chatId);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({ id: res.messageId, role: "person", kind: "text", text: "hello" });
    expect(stored[0]?.turn).toBeUndefined();
    expect(stored[1]).toMatchObject({
      role: "flowdriven",
      kind: "card",
      card: {
        type: "agent_needed",
        state: "open",
        need: "sign_in",
        agentId: "claude-code",
        agentName: "Claude Code",
      },
    });
    expect((await f1.get(chatId)).messages[1]?.card).toMatchObject({
      type: "agent_needed",
      state: "open",
      need: "sign_in",
      agentId: "claude-code",
      agentName: "Claude Code",
    });
    expect(brain1.calls).toEqual([]);
  } finally {
    f1.close();
  }

  // Pass 2: not_installed -> set_up
  const brain2 = createFakeBrain([{ answer: { intent: "answer", reply: "nope", language: "en" } }]);
  const f2 = await fixture(":memory:", brain2);
  try {
    const { chatId } = await f2.create();
    expect(f2.store.getChat(chatId)?.agent).toBe("claude-code");
    rmSync(join(f2.home, "bin", "claude"));
    await f2.service.call("agents.rescan", {});
    expect(f2.store.getHarnessState("claude-code")?.state).toBe("not_installed");

    const res = (await f2.service.call("chats.send", { chatId, text: "hello" })) as {
      messageId: string;
      turn: string;
    };
    expect(res.turn).toBe("not_ready");

    const stored = f2.store.listMessages(chatId);
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({ id: res.messageId, role: "person", kind: "text", text: "hello" });
    expect(stored[0]?.turn).toBeUndefined();
    expect(stored[1]).toMatchObject({
      role: "flowdriven",
      kind: "card",
      card: {
        type: "agent_needed",
        state: "open",
        need: "set_up",
        agentId: "claude-code",
        agentName: "Claude Code",
      },
    });
    expect((await f2.get(chatId)).messages[1]?.card).toMatchObject({
      type: "agent_needed",
      state: "open",
      need: "set_up",
      agentId: "claude-code",
      agentName: "Claude Code",
    });
    expect(brain2.calls).toEqual([]);
  } finally {
    f2.close();
  }

  // Pass 3: ready agent + agentPermission: "unset" -> not_allowed: permission_off, stores nothing
  const brain3 = createFakeBrain([{ answer: { intent: "answer", reply: "nope", language: "en" } }]);
  const f3 = await fixture(":memory:", brain3);
  try {
    const { chatId } = await f3.create();
    f3.store.putSetting("agentPermission", "unset");
    await expect(f3.service.call("chats.send", { chatId, text: "hello" })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    expect(f3.store.listMessages(chatId)).toEqual([]);
    expect(brain3.calls).toEqual([]);
  } finally {
    f3.close();
  }
});

test("B-08.T11(c) status starter shows a pending decision", async () => {
  const f = await fixture();
  try {
    const { chatId } = await f.create();
    const decision = pendingDecision(f.store, {
      id: "ap-000000000099",
      createdAt: "2026-11-23T00:00:00.000Z",
    });
    await f.service.call("chats.send", { chatId, starter: 1 });
    const view = await f.get(chatId);
    expect(view.messages.at(-1)?.card).toMatchObject({
      type: "status",
      needsYou: [{ kind: "decision", runId: decision.runId }],
    });
  } finally {
    f.close();
  }
});

test("B-08.T11(a) omits an invalid message and audits it", async () => {
  const f = await fixture();
  try {
    const { chatId } = await f.create();
    f.addMessage(chatId, "person", "valid");
    f.addMessage(chatId, "person", "x".repeat(16001));
    const before = f.store.listAudit().length;
    const view = await f.get(chatId);
    expect(view.messages).toHaveLength(1);
    expect(f.store.listAudit()).toHaveLength(before + 1);
  } finally {
    f.close();
  }
});

test("B-17.T11 a 201-character example stores no suggestion chip and keeps use_form", async () => {
  const brain = createFakeBrain([
    { answer: { intent: "run", flowIds: ["example.long-examples"], values: {}, reply: "", language: "en" } },
    { answer: { intent: "run", flowIds: ["example.exact-200"], values: {}, reply: "", language: "en" } },
  ]);
  const f = await fixture(":memory:", brain);
  try {
    const confirm = (flowId: string, hash: string) =>
      f.store.confirmFlow({
        confirmation: {
          flowId,
          hash,
          at: "2026-11-23T00:00:00.000Z",
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
    const longFlow = flowWithRules(f.store, [], {
      id: "example.long-examples",
      name: "Long examples",
      inputs: [
        { id: "a", label: "First", type: "text", required: true, remember: false, example: "a".repeat(100) },
        { id: "b", label: "Second", type: "text", required: true, remember: false, example: "b".repeat(99) },
      ],
    });
    confirm("example.long-examples", longFlow.hash);
    const exactFlow = flowWithRules(f.store, [], {
      id: "example.exact-200",
      name: "Exact 200",
      inputs: [
        { id: "a", label: "First", type: "text", required: true, remember: false, example: "a".repeat(100) },
        { id: "b", label: "Second", type: "text", required: true, remember: false, example: "b".repeat(98) },
      ],
    });
    confirm("example.exact-200", exactFlow.hash);

    const { chatId: longChatId } = await f.create();
    await f.service.call("chats.send", { chatId: longChatId, text: "run long examples" });
    await vi.waitFor(() =>
      expect(f.store.listMessages(longChatId).some((m) => m.card?.type === "inputs_ask")).toBe(true),
    );
    const storedLong = f.store.listMessages(longChatId).find((m) => m.card?.type === "inputs_ask");
    expect(storedLong?.chips).toEqual([{ kind: "act", action: "use_form", label: { key: "chat.useForm" } }]);
    expect((await f.get(longChatId)).messages.find((m) => m.card?.type === "inputs_ask")?.chips).toEqual([
      { kind: "act", action: "use_form", label: { key: "chat.useForm" } },
    ]);

    const { chatId: exactChatId } = await f.create();
    await f.service.call("chats.send", { chatId: exactChatId, text: "run exact 200" });
    await vi.waitFor(() =>
      expect(f.store.listMessages(exactChatId).some((m) => m.card?.type === "inputs_ask")).toBe(true),
    );
    expect((await f.get(exactChatId)).messages.find((m) => m.card?.type === "inputs_ask")?.chips).toEqual([
      { kind: "suggestion", index: 0, label: { text: `${"a".repeat(100)}, ${"b".repeat(98)}` } },
      { kind: "act", action: "use_form", label: { key: "chat.useForm" } },
    ]);
  } finally {
    f.close();
  }
});

test("B-10.T9(d) TC-INP-27 Starting line and run card show the values stored on the run", async () => {
  const f = await fixture();
  try {
    const { fillTimesheetInputs } = await import("../test-helpers/fill-timesheet.ts");
    const { manifest, hash } = flowWithRules(f.store, [], {
      id: "example.fill-timesheet",
      name: "Fill timesheet",
      inputs: [
        ...fillTimesheetInputs,
        { id: "token", type: "secret_ref", label: "Token", required: false, remember: false },
      ],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    f.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });

    // 1. Reused start: Starting line and runs card come from the stored run, not the card's stale values
    const { chatId: c1 } = await f.create();
    const qId = "question-000000000001";
    const runId = "run-000000000001";
    const at = "2026-11-23T00:00:05.000Z";
    f.store.createRun({
      id: runId,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "running",
      project: f.home,
      inputs: {
        date: "2026-11-18",
        duration: 90,
        customer: "Stored Corp",
        activity: "feature_work",
        did: "stored work",
        token: "example-api-key",
      },
      outsideInputs: [],
      params: {},
      requirements: [],
      startedAt: at,
      agent: { agent: "codex", model: "gpt-6.1-sol", choice: "chat" },
      flowName: "Fill timesheet",
      start: { source: "chat", chatId: c1, questionId: qId },
    });
    f.store.claimStart({
      id: "start-000000000001",
      flowId: manifest.id,
      at,
      source: "chat",
      outcome: "started",
      key: `answer:${qId}`,
      runId,
      chatId: c1,
      request: { chatId: c1 },
      flowHash: hash,
    });
    const askCardId = "msg-000000000001";
    f.store.putMessage({
      id: askCardId,
      chatId: c1,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: true,
      language: "en",
      card: {
        type: "ask_run",
        state: "open",
        flowId: manifest.id,
        name: "Fill timesheet",
        questionId: qId,
        values: [
          { label: "Duration", text: "2h" },
          { label: "What you did", text: "card work" },
        ],
        typedValues: {
          duration: { type: "duration", value: 120 },
          did: { type: "longtext", value: "card work" },
        },
        outsideInputs: ["did"],
      } as NonNullable<ReturnType<typeof f.store.getMessage>>["card"],
    });
    await f.service.call("chats.act", { chatId: c1, messageId: askCardId, action: "run" });
    const view1 = await f.get(c1);
    const starting1 = view1.messages.find((m) => m.line?.key === "chat.starting");
    expect(starting1).toMatchObject({
      outside: false,
      values: [
        { inputId: "date", label: "Date", value: { type: "date", value: "2026-11-18" } },
        { inputId: "duration", label: "Duration", value: { type: "duration", value: 90 } },
        { inputId: "customer", label: "Customer", value: { type: "text", value: "Stored Corp" } },
        { inputId: "activity", label: "Activity", value: { type: "choice", value: "Feature work" } },
        { inputId: "did", label: "What you did", value: { type: "longtext", value: "stored work" } },
      ],
    });
    expect(starting1?.values?.some((v) => v.inputId === "token")).toBe(false);
    const runs1 = view1.messages.find((m) => m.card?.type === "runs")?.card;
    expect(runs1).toMatchObject({
      type: "runs",
      runs: [{ id: runId, agent: "codex", model: "gpt-6.1-sol" }],
    });

    // 2. Fresh start where card omits unlisted default `date`: Starting line still includes run's filled `date`
    const { chatId: c2 } = await f.create();
    const askCardId2 = "msg-000000000002";
    f.store.putMessage({
      id: askCardId2,
      chatId: c2,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      language: "en",
      card: {
        type: "ask_run",
        state: "open",
        flowId: manifest.id,
        name: "Fill timesheet",
        values: [
          { label: "Duration", text: "2h" },
          { label: "What you did", text: "fresh work" },
        ],
        typedValues: {
          duration: { type: "duration", value: 120 },
          did: { type: "longtext", value: "fresh work" },
        },
        outsideInputs: [],
      } as NonNullable<ReturnType<typeof f.store.getMessage>>["card"],
    });
    await f.service.call("chats.act", { chatId: c2, messageId: askCardId2, action: "run" });
    const view2 = await f.get(c2);
    const starting2 = view2.messages.find((m) => m.line?.key === "chat.starting");
    expect(starting2?.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ inputId: "date", value: { type: "date", value: "2026-11-23" } }),
        { inputId: "duration", label: "Duration", value: { type: "duration", value: 120 } },
        { inputId: "did", label: "What you did", value: { type: "longtext", value: "fresh work" } },
      ]),
    );
  } finally {
    f.close();
  }
});

test("B-10.T10(b) a card that needs a secret remains open when START asks", async () => {
  const f = await fixture();
  try {
    const { manifest, hash } = flowWithRules(f.store, [], {
      id: "example.secret",
      name: "Secret",
      inputs: [{ id: "key", type: "secret_ref", label: "Key", required: true, remember: false }],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    f.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const { chatId } = await f.create();
    f.store.putMessage({
      id: "msg-secret",
      chatId,
      seq: 1,
      at: "2026-11-23T00:00:00.000Z",
      role: "flowdriven",
      kind: "card",
      outside: false,
      language: "en",
      card: {
        type: "ask_run",
        state: "open",
        flowId: manifest.id,
        name: "Secret",
        values: [],
        typedValues: {},
      } as NonNullable<ReturnType<typeof f.store.getMessage>>["card"],
    });
    const result = await f.service.call("chats.act", { chatId, messageId: "msg-secret", action: "run" });
    expect(result).toMatchObject({ starts: [{ outcome: "asked" }] });
    expect(f.store.getMessage("msg-secret")?.card?.state).toBe("open");
    expect(f.store.listRuns()).toHaveLength(0);
    expect(f.store.listMessages(chatId).some((m) => m.line)).toBe(true);
  } finally {
    f.close();
  }
});

test("B-10.T10(b) a chain plan remains open when its first start asks for a secret", async () => {
  const f = await fixture();
  try {
    const { manifest, hash } = flowWithRules(f.store, [], {
      id: "example.secretplan",
      name: "Secret plan",
      inputs: [{ id: "key", type: "secret_ref", label: "Key", required: true, remember: false }],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    f.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const { chatId } = await f.create();
    f.store.putMessage({
      id: "msg-plan-secret",
      chatId,
      seq: 1,
      at: "2026-11-23T00:00:00.000Z",
      role: "flowdriven",
      kind: "card",
      outside: false,
      language: "en",
      card: {
        type: "plan",
        state: "open",
        mode: "chain",
        items: [
          { flowId: manifest.id, name: "Secret plan", flowState: "confirmed", values: [], typedValues: {} },
        ],
        agent: "claude-code",
        model: "claude-sonnet-5-5",
      } as NonNullable<ReturnType<typeof f.store.getMessage>>["card"],
    });
    const result = await f.service.call("chats.act", {
      chatId,
      messageId: "msg-plan-secret",
      action: "start",
    });
    expect(result).toMatchObject({ starts: [{ outcome: "asked" }] });
    expect(f.store.getMessage("msg-plan-secret")?.card?.state).toBe("open");
    expect(f.store.listRuns()).toHaveLength(0);
    expect(f.store.listMessages(chatId).some((m) => m.line)).toBe(true);
  } finally {
    f.close();
  }
});

test("TC-SR5-22 a plan with an outside answer is marked", async () => {
  const brain = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flowIds: ["example.first", "example.second"],
        values: {},
        reply: "",
        language: "en",
      },
    },
    { answer: { intent: "fill_inputs", values: { customer: "ACME" }, reply: "", language: "en" } },
  ]);
  const f = await fixture(":memory:", brain);
  try {
    f.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: "2026-11-23T00:00:00.000Z",
      billing: "plan",
    });
    for (const id of ["example.first", "example.second"]) {
      const { hash } = flowWithRules(f.store, [], {
        id,
        name: id,
        inputs: [{ id: "customer", type: "text", label: "Customer", required: true, remember: true }],
        steps: [{ id: "work", do: "worker", instructions: "Work", checks: [] }],
      });
      f.store.confirmFlow({
        confirmation: {
          flowId: id,
          hash,
          at: "2026-11-23T00:00:00.000Z",
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
      f.store.putRemembered({
        flowId: id,
        inputId: "customer",
        kind: "remember",
        value: { type: "text", value: "ACME" },
        outside: id === "example.second",
        savedAt: "2026-11-23T00:00:00.000Z",
        runId: "old",
      });
    }
    const { chatId } = await f.create();
    await f.service.call("chats.send", { chatId, text: "Run first then second" });
    await vi.waitFor(() =>
      expect(f.store.listMessages(chatId).some((m) => m.card?.type === "inputs_ask")).toBe(true),
    );
    await f.service.call("chats.send", { chatId, text: "ACME", pasted: true });
    await vi.waitFor(() =>
      expect(f.store.listMessages(chatId).some((m) => m.card?.type === "plan")).toBe(true),
    );
    expect((await f.get(chatId)).messages.find((m) => m.card?.type === "plan")?.outside).toBe(true);
  } finally {
    f.close();
  }
});

test("B-13.T21 draft cards mark required user checks only", async () => {
  const f = await fixture();
  try {
    const { buildDraftFiles } = await import("../assistant/draft-files.ts");
    const { chatId } = await f.create();
    const files = buildDraftFiles(
      {
        name: "Review",
        summary: "Review",
        steps: ["Find", "Review"],
        inputs: [],
        touches: [],
        result: { kind: "chat" },
        schedule: { type: "manual" },
      },
      { flowId: "example.review", catalog: [], lists: { onItsOwn: [], asksFirst: [], never: [] } },
    );
    const at = "2026-11-23T00:00:00.000Z";
    f.store.putDraft({
      id: "draft-check",
      chatId,
      messageId: "card-check",
      kind: "new_flow",
      state: "drafted",
      createdAt: at,
      updatedAt: at,
      files,
      hash: `sha256:${"a".repeat(64)}`,
      name: "Review",
      nameAdjusted: false,
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
    });
    const draftCard = { type: "draft", state: "open" as const, draftId: "draft-check" };
    f.store.putMessage({
      id: "card-check",
      chatId,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: draftCard,
    });
    const card = (await f.get(chatId)).messages.find((m) => m.id === "card-check")?.card;
    expect(card?.type).toBe("draft");
    if (card?.type !== "draft") throw new Error("missing draft card");
    expect(card.draft.steps.map((step) => !!step.checkedByYou)).toEqual([false, true]);
  } finally {
    f.close();
  }
});

test("B-13.T22 draft view carries full paths for read and write folders", async () => {
  const f = await fixture();
  try {
    const { buildDraftFiles } = await import("../assistant/draft-files.ts");
    const { EFFECTS } = await import("../rules/effects.ts");
    const { chatId } = await f.create();
    const lists = { onItsOwn: ["read"], asksFirst: ["write"], never: [] };
    const files = buildDraftFiles(
      {
        name: "Folders",
        summary: "Folders",
        steps: ["List", "Report"],
        inputs: [],
        touches: [
          { id: "read", sentence: "Reads the in folder", tool: "Glob", place: "folder:~/fd-walk-test/in" },
          {
            id: "write",
            sentence: "Writes the out folder",
            tool: "Write",
            place: "folder:~/fd-walk-test/out",
          },
        ],
        result: { kind: "chat" },
        schedule: { type: "manual" },
      },
      { flowId: "example.folders", catalog: EFFECTS, lists },
    );
    const at = "2026-11-23T00:00:00.000Z";
    f.store.putDraft({
      id: "folder-draft",
      chatId,
      messageId: "folder-card",
      kind: "new_flow",
      state: "drafted",
      createdAt: at,
      updatedAt: at,
      files,
      hash: `sha256:${"a".repeat(64)}`,
      name: "Folders",
      nameAdjusted: false,
      lists,
      outside: false,
      assumptions: [],
    });
    const draftCard = { type: "draft", state: "open" as const, draftId: "folder-draft" };
    f.store.putMessage({
      id: "folder-card",
      chatId,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: draftCard,
    });
    const card = (await f.get(chatId)).messages.find((m) => m.id === "folder-card")?.card;
    if (card?.type !== "draft") throw new Error("missing draft card");
    expect(card.draft.lists.onItsOwn[0]?.place?.value).toBe("~/fd-walk-test/in");
    expect(card.draft.lists.asksFirst[0]?.place?.value).toBe("~/fd-walk-test/out");
  } finally {
    f.close();
  }
});

test("B-13.T23 change draft identifies the checked last step after insertion", async () => {
  const f = await fixture();
  try {
    const { buildDraftFiles } = await import("../assistant/draft-files.ts");
    const { chatId } = await f.create();
    const files = buildDraftFiles(
      {
        name: "Review",
        summary: "Review",
        steps: ["Find", "Inserted", "Review"],
        inputs: [],
        touches: [],
        result: { kind: "chat" },
        schedule: { type: "manual" },
      },
      { flowId: "example.review", catalog: [], lists: { onItsOwn: [], asksFirst: [], never: [] } },
    );
    const at = "2026-11-23T00:00:00.000Z";
    f.store.putDraft({
      id: "draft-check",
      chatId,
      messageId: "card-check",
      kind: "change",
      state: "drafted",
      createdAt: at,
      updatedAt: at,
      files,
      hash: `sha256:${"a".repeat(64)}`,
      name: "Review",
      nameAdjusted: false,
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
    });
    const draftCard = { type: "change", state: "open" as const, draftId: "draft-check" };
    f.store.putMessage({
      id: "card-check",
      chatId,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: draftCard,
    });
    const card = (await f.get(chatId)).messages.find((m) => m.id === "card-check")?.card;
    expect(card?.type).toBe("change");
    if (card?.type !== "change") throw new Error("missing draft card");
    expect(card.draft.steps.map((step) => !!step.checkedByYou)).toEqual([false, false, true]);
  } finally {
    f.close();
  }
});

test("B-22.T23 no ready chat-capable agent does not call the brain", async () => {
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "nope", language: "en" } }]);
  const f = await fixture(":memory:", brain);
  try {
    const codex = f.catalog.find((entry) => entry.id === "codex");
    if (!codex) throw new Error("Missing Codex");
    codex.toolFreeChat = false;
    f.store.putHarnessState({ id: "claude-code", state: "not_installed", stateAt: new Date().toISOString() });
    f.store.putHarnessState({ id: "codex", state: "ready", stateAt: new Date().toISOString() });
    f.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const { chatId } = await f.create();
    expect(await f.service.call("chats.send", { chatId, text: "Hello" })).toMatchObject({
      turn: "not_ready",
    });
    expect(brain.calls).toEqual([]);
    expect((await f.get(chatId)).chat.agent).toBe("claude-code");
  } finally {
    f.close();
  }
});

test("B-22.T23 Codex main uses Claude Code for a chat turn and posts one fallback note", async () => {
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "hello", language: "en" } }]);
  const f = await fixture(":memory:", brain);
  try {
    const codex = f.catalog.find((entry) => entry.id === "codex");
    if (!codex) throw new Error("Missing Codex");
    codex.toolFreeChat = false;
    f.store.putHarnessState({ id: "claude-code", state: "ready", stateAt: new Date().toISOString() });
    f.store.putHarnessState({ id: "codex", state: "ready", stateAt: new Date().toISOString() });
    f.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const { chatId } = await f.create();
    const view = await f.get(chatId);
    expect(view.chat.agent).toBe("claude-code");
    expect(view.messages).toMatchObject([
      {
        kind: "note",
        line: {
          key: "chat.mainAgentNotReady",
          params: { main: "codex", agent: "claude-code", reason: "flows_only" },
        },
      },
    ]);
    await f.service.call("chats.send", { chatId, text: "Hello" });
    await vi.waitFor(() => expect(brain.calls).toHaveLength(1), WAIT);
    expect(brain.calls[0]?.agent).toBe("claude-code");
  } finally {
    f.close();
  }
});

test("R-22.T4 reuses only an empty chat with the current fallback note", async () => {
  const f = await fixture();
  try {
    const codex = f.catalog.find((entry) => entry.id === "codex");
    if (!codex) throw new Error("Missing Codex");
    codex.toolFreeChat = false;
    f.store.putHarnessState({ id: "claude-code", state: "ready", stateAt: new Date().toISOString() });
    f.store.putHarnessState({ id: "codex", state: "ready", stateAt: new Date().toISOString() });
    f.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const create = (subject?: { kind: "make" }) =>
      f.service.call("chats.create", subject ? { subject } : {}) as Promise<{
        chatId: string;
        reused: boolean;
      }>;
    const first = await create();
    const second = await create();
    expect(second).toEqual({ chatId: first.chatId, reused: true });
    expect((await f.get(first.chatId)).messages).toHaveLength(1);
    const third = await create({ kind: "make" });
    expect(third).toEqual({ chatId: first.chatId, reused: true });
    expect((await f.get(first.chatId)).messages.map((message) => message.seq)).toEqual([1, 2]);
    f.addMessage(first.chatId, "person", "A real message");
    const afterMessage = await create();
    expect(afterMessage.chatId).not.toBe(first.chatId);

    const changed = await create();
    codex.toolFreeChat = true;
    writeFakeCodexScript(f.home, { profile: AGENT_PROFILES.codex, signedIn: true });
    await f.service.call("agents.rescan", {});
    await f.service.call("chats.setAgent", {
      chatId: changed.chatId,
      agent: "codex",
      model: "gpt-6.1-sol",
    });
    expect((await create()).chatId).not.toBe(changed.chatId);

    codex.toolFreeChat = false;
    const stale = await create();
    expect((await f.get(stale.chatId)).messages).toMatchObject([
      { kind: "note", line: { key: "chat.mainAgentNotReady" } },
    ]);
    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
    });
    expect(await f.service.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
    });
    const chosen = await create();
    expect(chosen.chatId).not.toBe(stale.chatId);

    // One note again, but about the model the person chose.
    await f.service.call("chats.setAgent", {
      chatId: chosen.chatId,
      agent: "claude-code",
      model: "claude-opus-5-5",
    });
    expect((await f.get(chosen.chatId)).messages).toHaveLength(1);
    await f.service.call("settings.update", {
      patch: { mainAgent: { agent: "codex", model: "gpt-6.1-sol" } },
    });
    const noted = await create();
    expect(noted.chatId).not.toBe(chosen.chatId);

    // The same note, written before the person changed the app's language.
    const [note] = f.store.listMessages(noted.chatId);
    if (!note) throw new Error("Missing note");
    f.store.putMessage({ ...note, language: "id" });
    expect((await create()).chatId).not.toBe(noted.chatId);
  } finally {
    f.close();
  }
});
