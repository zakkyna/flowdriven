import { dirname } from "node:path";
import { CardView, MessageView } from "@flowdriven/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import {
  agentNeededCardMessage,
  answerReplyMessage,
  noSuchFlowMessage,
  nothingWaitingMessage,
  permissionNeededCardMessage,
  statusMessage,
  turnFailedCardMessage,
} from "./cards.ts";
import { agentNeedForState } from "./turn.ts";

afterEach(() => cleanup());

test("TC-j20-59 What needs me with nothing waiting answers with one plain line", async () => {
  const brain = createFakeBrain([
    { answer: { intent: "status", reply: "Everything looks good!", language: "en" } },
  ]);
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

test("agentNeededCardMessage, permissionNeededCardMessage and agentNeedForState", () => {
  const setUpMsg = agentNeededCardMessage({
    need: "set_up",
    agentId: "claude-code",
    agentName: "Claude Code",
    language: "en",
  });
  expect(setUpMsg).toEqual({
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card: {
      type: "agent_needed",
      state: "open",
      need: "set_up",
      agentId: "claude-code",
      agentName: "Claude Code",
    },
  });
  expect(CardView.safeParse(setUpMsg.card).success).toBe(true);

  const signInMsg = agentNeededCardMessage({
    need: "sign_in",
    agentId: "codex",
    agentName: "Codex",
    language: "id",
  });
  expect(signInMsg).toEqual({
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "id",
    card: {
      type: "agent_needed",
      state: "open",
      need: "sign_in",
      agentId: "codex",
      agentName: "Codex",
    },
  });
  expect(CardView.safeParse(signInMsg.card).success).toBe(true);

  const permMsg = permissionNeededCardMessage("en");
  expect(permMsg).toEqual({
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    line: { key: "chat.permissionOff" },
    card: {
      type: "agent_needed",
      state: "open",
      need: "permission",
    },
  });
  expect(
    MessageView.safeParse({
      id: "msg-000000000001",
      seq: 1,
      at: "2026-11-19T10:00:00.000Z",
      ...permMsg,
    }).success,
  ).toBe(true);

  expect(agentNeedForState("ready")).toBeUndefined();
  expect(agentNeedForState("ready", "too_old")).toBe("set_up");
  expect(agentNeedForState("needs_login")).toBe("sign_in");
  expect(agentNeedForState("waiting_login")).toBe("sign_in");
  expect(agentNeedForState("not_installed")).toBe("set_up");
  expect(agentNeedForState("installing")).toBe("set_up");
  expect(agentNeedForState("too_old")).toBe("set_up");
  expect(agentNeedForState("unknown")).toBe("set_up");
  expect(agentNeedForState(undefined)).toBe("set_up");
});

test("TC-j20-41 status retains needs, running and problems", () => {
  const snapshot = {
    needsYou: [
      { kind: "decision" as const, title: "Approve", runId: "run-1" },
      { kind: "decision" as const, title: "Review", runId: "run-2" },
    ],
    running: [{ runId: "run-3", flowName: "Build APK" }],
    problems: [{ runId: "run-4", flowName: "Email triage" }],
  };
  expect(statusMessage(snapshot, "en").card).toMatchObject({ type: "status", ...snapshot });
});

test("B-08.T10 status card retains outside decision provenance", () => {
  const result = statusMessage(
    { needsYou: [{ kind: "decision", title: "Outside", outside: true }], running: [], problems: [] },
    "en",
  );
  expect(result.outside).toBe(true);
});

test("B-08.T11(b) caps status and choice lists at 50", () => {
  const problems = Array.from({ length: 51 }, (_, i) => ({ runId: `run-${i}`, flowName: `Flow ${i}` }));
  const card = statusMessage(
    { needsYou: [{ kind: "decision", title: "Review" }], running: [], problems },
    "en",
  ).card;
  expect(card?.type).toBe("status");
  if (card?.type !== "status") throw new Error("Expected status card");
  expect(card.needsYou).toHaveLength(1);
  expect(card.problems).toHaveLength(50);
  expect(CardView.safeParse(card).success).toBe(true);
});
