import { dirname } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";

afterEach(() => cleanup());

test("TC-j20-01 reuse an empty chat until a message is sent", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "sonnet-5.5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const a = (await h.call("chats.create", {})) as { chatId: string };
    h.clock.advance(300000);
    expect(await h.call("chats.create", {})).toEqual({ chatId: a.chatId, reused: true });
    expect(h.store.getChat(a.chatId)).toMatchObject({
      title: "",
      agent: "claude-code",
      model: "sonnet-5.5",
      updatedAt: h.clock.now().toISOString(),
    });
    await h.call("chats.send", { chatId: a.chatId, text: "hi" });
    expect(((await h.call("chats.create", {})) as { chatId: string }).chatId).not.toBe(a.chatId);
  } finally {
    await h.close();
  }
});

test("TC-j20-02 first message titles and orders the chat", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "sonnet-5.5" });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const text = "Run Build APK and upload it, then fill my timesheet";
    await h.call("chats.send", { chatId, text });
    expect(h.store.getChat(chatId)).toMatchObject({ title: text.slice(0, 40), titleSource: "first_message" });
    expect(h.store.listMessages(chatId)[0]?.text).toBe(text);
    expect(((await h.call("chats.list", {})) as { id: string }[])[0]?.id).toBe(chatId);
  } finally {
    await h.close();
  }
});

test("TC-j20-42 queued messages run one at a time", async () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const brain = createFakeBrain([{ answer: "first", hold }, { answer: "second" }]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "sonnet-5.5" });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "hello" });
    await h.call("chats.send", { chatId, text: "what is running?" });
    expect(h.store.listMessages(chatId).map((m) => m.text)).toEqual(["hello", "what is running?"]);
    expect(brain.calls).toHaveLength(1);
    expect(h.store.listMessages(chatId).map((m) => m.turn)).toMatchObject([
      { state: "running" },
      { state: "queued" },
    ]);
    release();
    await vi.waitFor(() => expect(brain.calls).toHaveLength(2));
    await vi.waitFor(() =>
      expect(
        h.store
          .listMessages(chatId)
          .filter((m) => m.role === "agent")
          .map((m) => m.text),
      ).toEqual(["first", "second"]),
    );
    expect(brain.maxConcurrent).toBe(1);
  } finally {
    release();
    await h.close();
  }
});

test("TC-j30-10 new chats start in the app language", async () => {
  for (const language of ["en", "id"]) {
    const h = await createServiceHarness(dirname(tempPath()));
    try {
      await h.call("settings.update", { patch: { language } });
      const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
      expect(h.store.getChat(chatId)?.language).toBe(language);
    } finally {
      await h.close();
    }
  }
});

test("TC-AST-18 typed answer language changes the chat but a starter does not", async () => {
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "baik", language: "id" } }]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "sonnet-5.5" });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "tolong jalankan Build APK" });
    await vi.waitFor(() =>
      expect(h.store.getChat(chatId)).toMatchObject({ language: "id", languageSource: "typed" }),
    );
    const next = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId: next.chatId, starter: 0 });
    expect(h.store.getChat(next.chatId)?.language).toBe("en");
    expect(brain.calls).toHaveLength(1);
  } finally {
    await h.close();
  }
});
