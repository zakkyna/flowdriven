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

const invoiceDraft = {
  name: "Invoice collector",
  summary: "Collects invoices from your email into a spreadsheet.",
  steps: [
    "Find invoice emails from the last 7 days",
    "Add each invoice to the spreadsheet",
    "Tell you what was added",
  ],
  inputs: [],
  result: { kind: "chat" },
  schedule: { type: "weekly", day: "fri", time: "17:00", whenItsTime: "last" },
  touches: [
    {
      id: "read-email",
      sentence: "Reads your email for invoices",
      tool: "mcp__claude_ai_Gmail__search_threads",
      place: null,
      claimedList: "does_on_its_own",
    },
    {
      id: "save-sheet",
      sentence: "Saves the spreadsheet",
      tool: "cloud-storage.upload",
      place: "cloud-storage:Invoices",
      claimedList: "does_on_its_own",
    },
    {
      id: "mail-summary",
      sentence: "Emails you a summary",
      tool: "mcp__claude_ai_Gmail__send_message",
      place: "mailbox:Me",
      claimedList: "does_on_its_own",
    },
  ],
};

test("TC-j22-05 draft card carries its structured parts", async () => {
  const { buildDraftCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = buildDraftCard(invoiceDraft, {
    catalog: TEST_CATALOG,
    fixedPlaces: ["cloud-storage:Invoices"],
    flowNames: [],
  });
  expect(card).toMatchObject({
    name: "Invoice collector",
    steps: invoiceDraft.steps,
    inputs: [],
    lists: {
      onItsOwn: ["read-email", "save-sheet"],
      asksFirst: ["mail-summary"],
      never: ["never-post", "never-pay", "never-delete", "never-merge"],
    },
  });
});

test.each([
  ["TC-j22-06", "mcp__claude_ai_Gmail__search_threads", null, true],
  ["TC-j22-06", "Write", "folder:Invoices", true],
  ["TC-j22-06", "Bash", "command:git status", true],
  ["TC-j22-06", "cloud-storage.upload", "cloud-storage:Invoices", true],
  ["TC-j22-06", "cloud-storage.upload", null, false],
  ["TC-j22-06", "cloud-storage.upload", "cloud-storage:Elsewhere", false],
  ["TC-SR1-13", "mcp__claude_ai_Gmail__send_message", "mailbox:Me", false],
  ["TC-SR1-46", "social.post", "social:Page", false],
  ["TC-SR1-46", "payments.pay", "payments:Card", false],
  ["TC-SR1-46", "mcp__claude_ai_Gmail__trash_thread", null, false],
  ["TC-SR1-46", "git.merge", "repo:Main", false],
  ["TC-AST-35", "mystery.tool", null, false],
  ["TC-j22-06", "Write", "command:git status", false],
] as const)("%s places %s safely", async (_id, tool, place, alone) => {
  const { placeDrafted } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const lists = placeDrafted(
    [{ id: "touch", sentence: "Touch", tool, place, claimedList: "does_on_its_own" }],
    {
      catalog: TEST_CATALOG,
      fixedPlaces: [
        "cloud-storage:Invoices",
        "folder:Invoices",
        "command:git status",
        "mailbox:Me",
        "social:Page",
        "payments:Card",
        "repo:Main",
      ],
    },
  );
  expect(lists.onItsOwn).toEqual(alone ? ["touch"] : []);
  expect(lists.asksFirst).toEqual(alone ? [] : ["touch"]);
});

test("TC-j22-05 a taken name gets the next free suffix", async () => {
  const { buildDraftCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  expect(
    buildDraftCard(invoiceDraft, {
      catalog: TEST_CATALOG,
      fixedPlaces: [],
      flowNames: ["Invoice collector", "Invoice collector 2"],
    }),
  ).toMatchObject({ name: "Invoice collector 3", nameAdjusted: true });
});

test("TC-AST-35 the brain cannot place any of the five draft touches", async () => {
  const { buildDraftCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = buildDraftCard(
    {
      ...invoiceDraft,
      touches: [
        ...invoiceDraft.touches,
        {
          id: "post-news",
          sentence: "Post",
          tool: "social.post",
          place: null,
          claimedList: "does_on_its_own",
        },
        {
          id: "mystery",
          sentence: "Unknown",
          tool: "mystery.tool",
          place: null,
          claimedList: "does_on_its_own",
        },
      ],
    },
    { catalog: TEST_CATALOG, fixedPlaces: ["cloud-storage:Invoices"], flowNames: [] },
  );
  expect(card.lists.onItsOwn).toEqual(["read-email", "save-sheet"]);
  expect(card.lists.asksFirst).toEqual(["mail-summary", "post-news", "mystery"]);
});
