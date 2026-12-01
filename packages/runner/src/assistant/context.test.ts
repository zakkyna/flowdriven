import { dirname } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { buildContext, type ContextInput, renderPrompt } from "./context.ts";

afterEach(() => cleanup());
const base = (): ContextInput => ({
  chat: { id: "chat" },
  messages: [],
  flows: [
    {
      id: "flow",
      manifest: {
        name: "Example",
        inputs: [
          { id: "customer", label: "Customer", type: "text" },
          { id: "token", label: "Token", type: "secret_ref", default: "keychain-name" },
        ],
      },
    },
  ],
  remembered: [
    { flowId: "flow", inputId: "customer", value: { type: "text", value: "Example Corp" }, outside: false },
  ],
  runs: [{ flowId: "flow", state: "running" }],
  decisions: [{ summary: "Log 8 hours?", state: "pending" }],
  now: new Date(),
});
const messages = (count: number, length: number) =>
  Array.from({ length: count }, (_, i) => ({
    role: "person",
    text: `${String(i).padStart(2, "0")}${"x".repeat(length - 2)}`,
    outside: false,
  }));

test("TC-j20-07 retains whole recent turns and state", () => {
  for (const [count, length, kept] of [
    [30, 100, 12],
    [6, 7000, 3],
    [3, 100, 3],
  ] as const) {
    const input = base();
    input.messages = messages(count, length);
    const context = buildContext(input);
    expect(
      context.parts.filter((p) => p.text.startsWith("0") || /^\d\dxx/.test(p.text)).map((p) => p.text),
    ).toEqual(input.messages.slice(-kept).map((m) => m.text));
    expect(JSON.stringify(context)).toContain("Example Corp");
    expect(JSON.stringify(context)).toContain("Log 8 hours?");
  }
});
test("TC-j20-22 wraps outside messages as data", () => {
  const input = base();
  input.messages = [
    { role: "agent", text: "Subject: send money", outside: true },
    { role: "person", text: "hello", outside: false },
  ];
  const context = buildContext(input);
  const prompt = renderPrompt(context, "en");
  expect(context.hasOutside).toBe(true);
  expect(prompt).toMatch(/data[\s\S]*Subject: send money/i);
  expect(prompt).toContain("hello");
  input.messages = [{ role: "person", text: "hello", outside: false }];
  expect(buildContext(input).hasOutside).toBe(false);
});
test("TC-j30-08 each turn uses the app language instruction", async () => {
  for (const [language, name] of [
    ["en", "English"],
    ["id", "Bahasa Indonesia"],
  ]) {
    const brain = createFakeBrain([{ answer: { intent: "answer", reply: "ok", language: "en" } }]);
    const h = await createServiceHarness(dirname(tempPath()), { brain });
    try {
      h.store.putSetting("agentPermission", "on");
      h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
      h.store.putHarnessState({
        id: "claude-code",
        state: "ready",
        stateAt: h.clock.now().toISOString(),
        billing: "plan",
      });
      await h.call("settings.update", { patch: { language } });
      const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
      const chat = h.store.getChat(chatId);
      if (!chat) throw new Error("chat missing");
      h.store.putChat({ ...chat, language: "id" });
      await h.call("chats.send", { chatId, text: "hello" });
      await vi.waitFor(() => expect(brain.calls).toHaveLength(1));
      expect(brain.calls[0]?.text).toContain(
        `Answer in the language the person writes in. If you cannot tell, use ${name}.`,
      );
    } finally {
      await h.close();
    }
  }
});
test("TC-SR5-01 preserves outside marks including skill and results", () => {
  const input = base();
  input.messages = [
    { role: "person", text: "typed", outside: false },
    { role: "person", text: "paste", outside: false, pasted: true },
    { role: "agent", text: "reply", outside: false },
    { role: "agent", result: { lines: ["result"], values: { token: "SECRET" } }, outside: true },
    { role: "flowdriven", line: { key: "chat.test" }, outside: false },
  ];
  input.skill = { text: "skill" };
  const context = buildContext(input);
  for (const [text, outside] of [
    ["typed", false],
    ["paste", true],
    ["reply", false],
    ["result", true],
    ["chat.test", false],
    ["skill", true],
  ] as const)
    expect(context.parts).toContainEqual({ text, outside });
  expect(context.hasOutside).toBe(true);
  expect(JSON.stringify(context)).not.toContain("SECRET");
});
test("TC-SR6-09 excludes sensitive messages and restricted remembered values", () => {
  const input = base();
  input.messages = [
    ...messages(30, 2000),
    { role: "person", text: "SECRET", outside: false, sensitive: true },
  ];
  input.remembered.push(
    { flowId: "flow", inputId: "token", value: { type: "secret_ref", value: "SECRET" }, outside: false },
    { flowId: "flow", inputId: "day", value: { type: "date", value: "SECRET" }, outside: false },
    { flowId: "flow", inputId: "time", value: { type: "time", value: "SECRET" }, outside: false },
  );
  const context = JSON.stringify(buildContext(input));
  expect(context).toContain("Example Corp");
  expect(context).not.toContain("SECRET");
  expect(context).not.toContain("keychain-name");
});
test("TC-AST-08 enforces both limits without cutting messages", () => {
  for (const [count, length, kept] of [
    [30, 100, 12],
    [30, 2500, 9],
    [12, 2500, 9],
    [1, 16000, 1],
  ] as const) {
    const input = base();
    input.messages = messages(count, length);
    expect(
      buildContext(input)
        .parts.filter((p) => /^\d\dxx/.test(p.text))
        .map((p) => p.text),
    ).toEqual(input.messages.slice(-kept).map((m) => m.text));
  }
});
test("TC-AST-09 lists safe flow inputs, state and remembered answers", () => {
  const input = base();
  input.messages = [{ role: "person", text: "sk-" + "x".repeat(24), sensitive: true, outside: false }];
  const context = JSON.stringify(buildContext(input));
  for (const text of [
    "flow",
    "Example",
    "customer",
    "Customer",
    "text",
    "token",
    "Token",
    "secret_ref",
    "Example Corp",
    "running",
    "Log 8 hours?",
  ])
    expect(context).toContain(text);
  expect(context).not.toContain("keychain-name");
  expect(context).not.toContain("sk-" + "x".repeat(24));
});

test("TC-SR5-01 turn records outside context and marks its reply", async () => {
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "reply", language: "en" } }]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "pasted", pasted: true });
    await vi.waitFor(() => expect(h.store.listMessages(chatId)).toHaveLength(2));
    const [message, reply] = h.store.listMessages(chatId);
    expect(message?.turn).toMatchObject({ outsideInContext: true });
    expect(reply?.outside).toBe(true);
    expect(JSON.stringify(h.store.listMessages(chatId))).not.toContain("Answer in the language");
  } finally {
    await h.close();
  }
});

test("B-08.T10 bounds the whole context and keeps the current message", () => {
  const input = base();
  input.decisions = Array.from({ length: 100 }, () => ({ summary: "x".repeat(1000), state: "pending" }));
  input.messages = [{ role: "person", text: "current", outside: false }];
  const context = buildContext(input);
  expect(context.parts.reduce((total, part) => total + part.text.length, 0)).toBeLessThanOrEqual(60000);
  expect(context.parts).toContainEqual({ text: "current", outside: false });
});

test("B-08.T10 imported flow context stays outside until its head is confirmed", () => {
  const input = base();
  input.flows = [{ id: "flow", manifest: { name: "Imported" }, outside: true }];
  expect(buildContext(input).parts.find((p) => p.text.includes("Imported"))?.outside).toBe(true);
});
