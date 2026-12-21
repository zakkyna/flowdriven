import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderAppBoth } from "../../test/render";

test("B-17.T9 ChooseCard choose sends exactly one action in both languages", async () => {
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
            type: "choose",
            state: "open",
            purpose: "flow",
            options: [{ value: "f", label: "Timesheet" }],
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(
        await screen.findByRole("button", { name: language === "id" ? "Timesheet" : "Timesheet" }),
      );
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          {
            operation: "chats.act",
            input: { chatId: "c1", messageId: "t9-card", action: "choose", values: { option: "f" } },
          },
        ]),
      );
    },
  );
});

test("B-17.T9 answered choose shows only the answer without buttons", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "answered-choose",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "choose",
            state: "answered",
            purpose: "flow",
            options: [{ value: "f", label: "Timesheet" }],
            answer: { action: "choose", at: "2026-11-20T03:00:00.000Z" },
          },
        });
      },
    },
    async () => {
      const answer = await screen.findByText("Timesheet");
      expect(answer.closest("button")).toBeNull();
    },
  );
});
