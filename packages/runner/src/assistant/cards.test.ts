import { dirname } from "node:path";
import { CardView, MessageView } from "@flowdriven/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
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
    await vi.waitFor(() => expect(h.store.listMessages(chatId)).toHaveLength(2), WAIT);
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

const changeBase = {
  steps: [{ title: "Fill timesheet" }],
  touches: [
    { id: "read-calendar", sentence: "Reads calendar", effect: "read", covers: ["calendar.read_events"] },
    {
      id: "log-hours",
      sentence: "Logs hours",
      effect: "change",
      place: { kind: "account", value: "timesheet-account", label: "timesheet-account" },
      covers: ["timesheet.log_entry"],
    },
  ],
  rules: [
    {
      touchId: "log-hours",
      effect: "change",
      place: { kind: "account", value: "timesheet-account" },
      state: "active",
    },
  ],
};

test("R-25 change cards show one removed row for each repeated step title", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = buildChangeCard(
    { ...changeBase, steps: [{ title: "Write the summary" }, { title: "Write the summary" }] },
    { removeSteps: ["Write the summary"] },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(card.changes.filter((change) => change.sign === "-")).toHaveLength(2);
});

test("R-25 a step title that is named twice gives one removed row per step", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = buildChangeCard(
    { ...changeBase, steps: [{ title: "Write the summary" }, { title: "Write the summary" }] },
    {
      removeSteps: ["Write the summary", "Write the summary"],
      addSteps: [{ title: "Rewrite the summary" }],
    },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(card.changes.filter((change) => change.sign === "-")).toHaveLength(2);
});

test("R-25 a removed step without a title gets a row that says what it does", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = buildChangeCard(
    { ...changeBase, steps: [{ instructions: "Find the files" }, { title: "Write the summary" }] },
    { removeSteps: ["Find the files"] },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(card.changes).toEqual([{ sign: "-", stepTitle: "Find the files" }]);
});

test.each([
  ["send", "mcp__claude_ai_Gmail__send_message", "mailbox:Me"],
  ["post", "social.post", "social:Page"],
  ["pay", "payments.pay", "payments:Card"],
  ["delete", "mcp__claude_ai_Gmail__trash_thread", "mail:Trash"],
  ["merge", "git.merge", "repo:Main"],
  ["change", "cloud-storage.upload", undefined],
])("TC-j23-04 and TC-SR1-46 change card classifies %s", async (_effect, tool, place) => {
  const cards = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const card = cards.buildChangeCard(
    changeBase,
    { addTouches: [{ id: "added", sentence: "Added", tool, place, claimedList: "does_on_its_own" }] },
    {
      catalog: TEST_CATALOG,
      fixedPlaces: ["mailbox:Me", "social:Page", "payments:Card", "mail:Trash", "repo:Main"],
    },
  );
  expect(card.lists.onItsOwn).toEqual(["read-calendar", "log-hours"]);
  expect(card.lists.asksFirst).toEqual(["added"]);
  expect(card.newTouchIds).toEqual(["added"]);
  expect(card.changes).toEqual([{ sign: "+", touchId: "added" }]);
});

test("TC-SR1-46 change card keeps all five risky effects under asks first", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const addTouches = [
    { id: "send", sentence: "Send", tool: "mcp__claude_ai_Gmail__send_message", place: "mailbox:Me" },
    { id: "post", sentence: "Post", tool: "social.post", place: "social:Page" },
    { id: "pay", sentence: "Pay", tool: "payments.pay", place: "payments:Card" },
    { id: "delete", sentence: "Delete", tool: "mcp__claude_ai_Gmail__trash_thread", place: "mail:Trash" },
    { id: "merge", sentence: "Merge", tool: "git.merge", place: "repo:Main" },
    { id: "upload", sentence: "Upload", tool: "cloud-storage.upload", place: "cloud-storage:Reports" },
  ].map((touch) => ({ ...touch, claimedList: "does_on_its_own" }));
  const result = buildChangeCard(
    changeBase,
    { addTouches },
    { catalog: TEST_CATALOG, fixedPlaces: addTouches.map((touch) => touch.place) },
  );
  expect(result.lists.asksFirst).toEqual(["send", "post", "pay", "delete", "merge"]);
  expect(result.lists.onItsOwn).toEqual(["read-calendar", "log-hours", "upload"]);
  expect(result.lists.never).toEqual([]);
});

test("TC-j23-04 standing rules do not fix a newly moved touch", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const unchanged = buildChangeCard(
    changeBase,
    { addSteps: [{ title: "Unrelated" }] },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(unchanged.lists.onItsOwn).toEqual(["read-calendar", "log-hours"]);
  const moved = buildChangeCard(
    changeBase,
    {
      replaceTouches: [
        {
          id: "log-hours",
          sentence: "Logs elsewhere",
          tool: "timesheet.log_entry",
          place: "timesheet-account:Other",
        },
      ],
    },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(moved.lists.asksFirst).toEqual(["log-hours"]);
  expect(moved.lists.onItsOwn).toEqual(["read-calendar"]);
  const ended = buildChangeCard(
    { ...changeBase, rules: [] },
    { addSteps: [{ title: "Unrelated" }] },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(ended.lists.asksFirst).toEqual(["log-hours"]);
});

test("B-13.T12(a) replaced folder touch compares folder labels, not requirement ids", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  const base = {
    steps: [],
    touches: [
      {
        id: "write",
        sentence: "Write",
        effect: "local_write",
        place: { kind: "folder", value: "old-id", label: "~/Out" },
        covers: ["Write"],
      },
    ],
    rules: [
      {
        touchId: "write",
        effect: "local_write",
        place: { kind: "folder", value: "old-id" },
        state: "active",
      },
    ],
  };
  const card = buildChangeCard(
    base,
    { replaceTouches: [{ id: "write", sentence: "Write sizes", tool: "Write", place: "folder:~/Out" }] },
    { catalog: TEST_CATALOG, fixedPlaces: [] },
  );
  expect(card.lists.onItsOwn).toContain("write");
  expect(card.lists.asksFirst).not.toContain("write");
});

test("B-13.T26 adds the new description to the change card", async () => {
  const { buildChangeCard } = await import("./cards.ts");
  const { TEST_CATALOG } = await import("../test-helpers/test-catalog.ts");
  expect(
    buildChangeCard(
      changeBase,
      { summary: "Lists names and sizes" },
      { catalog: TEST_CATALOG, fixedPlaces: [] },
    ).changes,
  ).toContainEqual({ sign: "~", stepTitle: "Lists names and sizes" });
});
