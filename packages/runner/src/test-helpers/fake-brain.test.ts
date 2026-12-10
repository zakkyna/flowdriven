import { expect, test } from "vitest";
import { createFakeBrain } from "./fake-brain.ts";

const call = {
  chatId: "chat-1",
  agent: "claude-code",
  model: "claude-sonnet-5-5",
  tools: [] as string[],
  schema: { type: "object" },
  text: "run the report",
  parts: [{ text: "run the report", outside: false }],
};

test("fake brain returns matching scripted JSON and records calls", () => {
  const answer = { intent: "run", reply: "Starting.", language: "en" };
  const brain = createFakeBrain([
    { when: "other", answer: { intent: "answer" } },
    { when: "report", answer },
  ]);
  expect(brain.chat(call)).toBe(JSON.stringify(answer));
  expect(brain.calls).toEqual([call]);
  expect(brain.calls.length).toBe(1);
  expect(brain.chat({ ...call, text: "other" })).toBe('{"intent":"answer"}');
  expect(brain.calls.length).toBe(2);
});

test("fake brain consumes unconditional answers and returns raw strings", () => {
  const brain = createFakeBrain([{ answer: "invalid JSON" }, { answer: { intent: "answer" } }]);
  expect(brain.chat(call)).toBe("invalid JSON");
  expect(brain.chat(call)).toBe('{"intent":"answer"}');
  expect(() => brain.chat(call)).toThrow();
  expect(brain.calls.length).toBe(3);
});

test("a held scripted answer tracks concurrency and repeated entries", async () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const brain = createFakeBrain([
    { answer: "held", hold },
    { answer: "again", times: 2 },
    { answer: "always", times: "always" },
  ]);
  const first = brain.chat(call);
  expect(brain.chat(call)).toBe("again");
  expect(brain.chat(call)).toBe("again");
  expect(brain.chat(call)).toBe("always");
  expect(brain.chat(call)).toBe("always");
  expect(brain.maxConcurrent).toBe(2);
  release();
  expect(await first).toBe("held");
});

test("additive hang, exit, call and abort signal support on fake brain", async () => {
  const controller = new AbortController();
  const brain = createFakeBrain([
    { hang: true },
    {
      answer: { intent: "answer", reply: "Limited", language: "en" },
      exit: "quota",
      call: {
        models: [{ model: "claude-sonnet-5-5", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }],
        turns: 1,
        costUsd: 0.01,
        wallMs: 25,
        limits: [{ status: "rejected", resetsAt: 1795073400, windows: {} }],
      },
    },
  ]);
  const hung = brain.chat({ ...call, signal: controller.signal });
  expect(brain.maxConcurrent).toBe(1);
  controller.abort();
  await expect(hung).resolves.toMatchObject({ exit: "interrupted", text: "" });
  const quotaResult = brain.chat(call);
  expect(quotaResult).toMatchObject({
    exit: "quota",
    text: JSON.stringify({ intent: "answer", reply: "Limited", language: "en" }),
    call: {
      costUsd: 0.01,
      limits: [{ status: "rejected", resetsAt: 1795073400 }],
    },
  });
});
