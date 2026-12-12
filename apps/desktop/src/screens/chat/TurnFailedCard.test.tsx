import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderAppBoth } from "../../test/render";

test("B-17.T9 TurnFailedCard retry_turn sends exactly one action in both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "t9-card",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "turn_failed",
            state: "open",
            forMessageId: "original",
            failure: "agent_failed",
            agentName: "Claude Code",
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(
        await screen.findByRole("button", { name: language === "id" ? "Coba lagi" : "Try again" }),
      );
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          { operation: "chats.act", input: { chatId: "c1", messageId: "t9-card", action: "retry_turn" } },
        ]),
      );
    },
  );
});

test.each([
  ["not_understood", "I did not understand that"],
  ["no_usage", "Claude Code has reached its usage limit"],
  ["spending_limit", "Monthly limit reached"],
  ["agent_failed", "Claude Code could not complete"],
  ["timeout", "The request timed out"],
  ["interrupted", "The request was interrupted"],
] as const)("B-17.T9 failure %s explains the problem", async (failure, text) => {
  const { renderApp } = await import("../../test/render");
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "failed",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "turn_failed",
          state: "open",
          forMessageId: "original",
          failure,
          agentName: "Claude Code",
        },
      });
    },
  });
  expect(await screen.findByText(new RegExp(text))).toBeTruthy();
});

test("B-17.T9 failed card sends suggestion chips", async () => {
  const { renderApp } = await import("../../test/render");
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "failed",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: { type: "turn_failed", state: "open", forMessageId: "original", failure: "not_understood" },
        chips: [{ kind: "suggestion", index: 0, label: { key: "chat.makeNewFlow" } }],
      });
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: { chatId: "c1", messageId: "failed", action: "suggestion", values: { chip: 0 } },
      },
    ]),
  );
});
