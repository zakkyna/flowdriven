import { CardView, DraftView } from "@flowdriven/contracts";
import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "../../test/render";

const { swapWords } = vi.hoisted(() => ({
  swapWords: { enabled: false },
}));

vi.mock("../../i18n/en", async (importOriginal) => {
  const actual = (await importOriginal()) as {
    default: { code: string; name: string; words: Record<string, unknown> };
  };
  const realCommon = actual.default.words.common as Record<string, string>;
  return {
    ...actual,
    default: {
      ...actual.default,
      words: {
        ...actual.default.words,
        common: new Proxy(realCommon, {
          get(target, prop, receiver) {
            if (swapWords.enabled && prop === "approve") return target.reject;
            if (swapWords.enabled && prop === "reject") return target.approve;
            if (swapWords.enabled && prop === "confirm") return target.cancel;
            if (swapWords.enabled && prop === "cancel") return target.confirm;
            return Reflect.get(target, prop, receiver);
          },
        }),
      },
    },
  };
});

afterEach(() => {
  swapWords.enabled = false;
});

const H1 = `sha256:${"1".repeat(64)}`;
const NOW = "2026-11-20T03:00:00.000Z";

function seedConfirmCard(client: FixtureRunnerClient) {
  const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
  if (!flow) throw new Error("missing flow");
  flow.hash = H1;
  flow.summary.state = "new";
  client.state.chats.push({
    chat: {
      id: "chat-sr2-17",
      title: "Confirm flow",
      updatedAt: NOW,
      from: "flowdriven",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      language: "en",
      waiting: true,
    },
    messages: [
      {
        id: "msg-confirm-sr2",
        seq: 0,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "confirm",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          hash: H1,
          // biome-ignore lint/suspicious/noThenProperty: contract names this field then.
          then: "start",
        },
      },
    ],
    more: false,
    turn: { state: "idle", queued: 0 },
    composerText: "",
  });
}

test("TC-SR2-17 decision card Reject calls approvals.resolve reject in en, id, and swapped dictionary", async () => {
  const enView = renderApp("#/chat/c1", { scenario: "story-v2", language: "en" });
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  await waitFor(() => {
    expect(enView.client.calls.filter((call) => call.operation === "approvals.resolve")).toEqual([
      { operation: "approvals.resolve", input: { approvalId: "decision-1", decision: "reject" } },
    ]);
  });
  enView.unmount();

  const idView = renderApp("#/chat/c1", { scenario: "story-v2", language: "id" });
  fireEvent.click(await screen.findByRole("button", { name: "Tolak" }));
  await waitFor(() => {
    expect(idView.client.calls.filter((call) => call.operation === "approvals.resolve")).toEqual([
      { operation: "approvals.resolve", input: { approvalId: "decision-1", decision: "reject" } },
    ]);
  });
  idView.unmount();

  swapWords.enabled = true;
  const swappedView = renderApp("#/chat/c1", { scenario: "story-v2", language: "en" });
  // When Approve/Reject labels are swapped, the third button (now labeled "Approve") is still the Reject action.
  const buttons = await screen.findAllByRole("button", { name: "Approve" });
  expect(buttons).toHaveLength(1);
  const card = buttons[0]?.closest("article");
  expect(card).not.toBeNull();
  if (!card) return;
  const actionButtons = within(card)
    .getAllByRole("button")
    .filter((button) => ["Approve", "Reject"].includes(button.textContent ?? ""));
  expect(actionButtons.map((button) => button.textContent)).toEqual(["Reject", "Approve"]);
  fireEvent.click(actionButtons[1] as HTMLButtonElement);
  await waitFor(() => {
    expect(swappedView.client.calls.filter((call) => call.operation === "approvals.resolve")).toEqual([
      { operation: "approvals.resolve", input: { approvalId: "decision-1", decision: "reject" } },
    ]);
  });
});

test("TC-SR2-17 confirm card keeps confirm_flow action code in en, id, and swapped dictionary", async () => {
  const enView = renderApp("#/chat/chat-sr2-17", {
    scenario: "story-v2",
    language: "en",
    setup: seedConfirmCard,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  let dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(enView.client.calls.filter((call) => call.operation === "chats.act")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await waitFor(() => {
    expect(enView.client.calls.filter((call) => call.operation === "chats.act")).toMatchObject([
      { operation: "chats.act", input: { chatId: "chat-sr2-17", action: "confirm_flow" } },
    ]);
  });
  enView.unmount();

  const idView = renderApp("#/chat/chat-sr2-17", {
    scenario: "story-v2",
    language: "id",
    setup: seedConfirmCard,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Konfirmasi" }));
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Konfirmasi" }));
  await waitFor(() => {
    expect(idView.client.calls.filter((call) => call.operation === "chats.act")).toMatchObject([
      { operation: "chats.act", input: { chatId: "chat-sr2-17", action: "confirm_flow" } },
    ]);
  });
  idView.unmount();

  swapWords.enabled = true;
  const swappedView = renderApp("#/chat/chat-sr2-17", {
    scenario: "story-v2",
    language: "en",
    setup: seedConfirmCard,
  });
  // With confirm/cancel swapped, the card's Confirm button now shows "Cancel".
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  dialog = await screen.findByRole("dialog");
  // In the dialog, [data-dialog-cancel] shows "Confirm" and makes no call; [data-dialog-confirm] shows "Cancel" and confirms.
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(swappedView.client.calls.filter((call) => call.operation === "chats.act")).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => {
    expect(swappedView.client.calls.filter((call) => call.operation === "chats.act")).toMatchObject([
      { operation: "chats.act", input: { chatId: "chat-sr2-17", action: "confirm_flow" } },
    ]);
  });
});

test("B-17.T9 every contract card type has a renderer case", async () => {
  const { CardView } = await import("@flowdriven/contracts");
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("apps/desktop/src/screens/chat/Cards.tsx", "utf8");
  for (const schema of CardView.options) {
    expect(source).toContain(`card?.type === "${schema.shape.type.value}"`);
  }
});

const t14Schedule = {
  type: "daily",
  time: "09:00",
  whenItsTime: "ask",
  needsAnswers: false,
  canUseLast: false,
} as const;
const t14Draft = DraftView.parse({
  id: "t14-draft",
  kind: "change",
  state: "drafted",
  name: "T14 flow",
  nameAdjusted: false,
  steps: [],
  inputs: [],
  result: "chat",
  schedule: t14Schedule,
  lists: { onItsOwn: [], asksFirst: [], never: [] },
  outside: false,
  assumptions: [],
});

test.each([
  [
    { type: "schedule", flowId: "f", name: "T14 flow", schedule: t14Schedule },
    "set_schedule",
    "chat.yesSetIt",
  ],
  [
    { type: "unschedule", flowId: "f", name: "T14 flow", schedule: t14Schedule },
    "turn_off_schedule",
    "chat.turnOffConfirm",
  ],
  [{ type: "choose", purpose: "flow", options: [{ value: "f", label: "T14 choice" }] }, "choose", null],
  [
    { type: "repeat_offer", flowId: "f", name: "T14 flow", afterFlowId: "g", afterName: "Other" },
    "every_time",
    "chat.alwaysAfter",
  ],
  [{ type: "stop", runs: [{ runId: "r", flowName: "T14 flow" }] }, "stop_runs", "common.stop"],
  [{ type: "run_offer", flowId: "f", name: "T14 flow", schedule: t14Schedule }, "run_now", "chat.runNow"],
  [{ type: "change", draft: t14Draft }, "save_change", "chat.saveChange"],
  [{ type: "draft", draft: { ...t14Draft, kind: "new_flow" } }, "save_flow", "flows.saveFlow"],
  [{ type: "turn_failed", forMessageId: "original", failure: "timeout" }, "retry_turn", "activity.tryAgain"],
] as const)("B-17.T14 F-03.R5 answered %s shows its answer as a badge", async (card, action, key) => {
  const { renderAppBoth } = await import("../../test/render");
  const { t } = await import("../../i18n/t");
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "t14",
          seq: 999,
          at: NOW,
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: CardView.parse({ ...card, state: "answered", answer: { action, at: NOW } }),
        });
      },
    },
    async ({ language }) => {
      const label = key ? t(key, {}, language) : "T14 choice";
      const answer = await screen.findByText(label);
      const article = answer.closest("article");
      expect(article).not.toBeNull();
      expect(answer.closest('[data-tone="ok"]')).not.toBeNull();
      expect(article?.querySelector("button")).toBeNull();
    },
  );
});

test("B-18.T5 TC-j23-06 empty change lists derive never rows with icons", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "t14",
        seq: 999,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: { type: "change", state: "open", draft: t14Draft },
      });
    },
  });
  const heading = await screen.findByText("Change to T14 flow:");
  const card = heading.closest("article");
  if (!card) throw new Error("Missing card");
  expect(within(card).getAllByText("Nothing")).toHaveLength(2);
  const never = within(card).getByRole("heading", { name: "Never does" }).closest("section");
  if (!never) throw new Error("Missing never section");
  expect(
    within(never)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Sends messages", "Posts in public", "Pays for anything", "Deletes anything", "Merges code"]);
  expect(card.querySelectorAll("h4 svg")).toHaveLength(3);
});

test("B-17.T14 failure availability formats a fixed date", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    now: () => Date.parse("2026-11-20T03:00:00Z"),
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "t14",
        seq: 999,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "turn_failed",
          state: "open",
          forMessageId: "original",
          failure: "no_usage",
          until: "2026-11-21T09:00:00.000Z",
        },
      });
    },
  });
  expect(await screen.findByText("Available again: 21 Nov, 09:00.")).toBeTruthy();
});
