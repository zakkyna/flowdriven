import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderAppBoth } from "../../test/render";

test("B-17.T9 RepeatOfferCard every_time sends exactly one action in both languages", async () => {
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
            type: "repeat_offer",
            state: "open",
            flowId: "f",
            name: "Timesheet",
            afterFlowId: "g",
            afterName: "Build",
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(
        await screen.findByRole("button", {
          name: language === "id" ? "Ya, setiap kali" : "Yes, every time",
        }),
      );
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          { operation: "chats.act", input: { chatId: "c1", messageId: "t9-card", action: "every_time" } },
        ]),
      );
    },
  );
});

test("B-17.T9 RepeatOfferCard only_this_time sends exactly one action in both languages", async () => {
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
            type: "repeat_offer",
            state: "open",
            flowId: "f",
            name: "Timesheet",
            afterFlowId: "g",
            afterName: "Build",
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(
        await screen.findByRole("button", { name: language === "id" ? "Hanya kali ini" : "Only this time" }),
      );
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          { operation: "chats.act", input: { chatId: "c1", messageId: "t9-card", action: "only_this_time" } },
        ]),
      );
    },
  );
});
