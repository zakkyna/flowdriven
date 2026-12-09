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
