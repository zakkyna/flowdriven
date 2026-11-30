import { dirname } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import {
  answerReplyMessage,
  noSuchFlowMessage,
  nothingWaitingMessage,
  statusMessage,
  turnFailedCardMessage,
} from "./cards.ts";

afterEach(() => cleanup());

test("TC-j20-59 What needs me with nothing waiting answers with one plain line", async () => {
  const brain = createFakeBrain([
    { answer: { intent: "status", reply: "Everything looks good!", language: "en" } },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "sonnet-5.5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "What needs me?" });
    await vi.waitFor(() => expect(h.store.listMessages(chatId)).toHaveLength(2));
    const messages = h.store.listMessages(chatId);
    expect(messages[1]).toMatchObject({
      role: "flowdriven",
      kind: "line",
      line: { key: "chat.nothingWaiting" },
      outside: false,
    });
    expect(messages[1]?.card).toBeUndefined();
    expect(await h.call("runs.list", {})).toEqual([]);
  } finally {
    await h.close();
  }
});

test("cards builders emit Line and store card shapes without contracts imports", () => {
  expect(answerReplyMessage("Hello", true)).toEqual({
    role: "agent",
    kind: "reply",
    outside: true,
    text: "Hello",
  });
  expect(nothingWaitingMessage("id")).toEqual({
    role: "flowdriven",
    kind: "line",
    outside: false,
    line: { key: "chat.nothingWaiting" },
    language: "id",
  });
  expect(noSuchFlowMessage("en")).toEqual({
    role: "flowdriven",
    kind: "line",
    outside: false,
    language: "en",
    line: { key: "chat.noSuchFlow" },
    chips: [{ kind: "suggestion", index: 0, label: { key: "chat.makeNewFlow" } }],
  });
  expect(
    turnFailedCardMessage({
      forMessageId: "msg-1",
      failure: "not_understood",
      language: "en",
      chips: [{ kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } }],
    }),
  ).toEqual({
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card: {
      type: "turn_failed",
      state: "open",
      forMessageId: "msg-1",
      failure: "not_understood",
    },
    chips: [{ kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } }],
  });
  expect(statusMessage({ needsYou: [], running: [], problems: [] }, "en")).toEqual(
    nothingWaitingMessage("en"),
  );
  expect(
    statusMessage(
      {
        needsYou: [{ kind: "decision", title: "Approve send", runId: "run-1" }],
        running: [],
        problems: [],
      },
      "en",
    ),
  ).toMatchObject({
    role: "flowdriven",
    kind: "card",
    card: {
      type: "status",
      state: "open",
      needsYou: [{ kind: "decision", title: "Approve send", runId: "run-1" }],
    },
  });
});
