import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderAppBoth } from "../../test/render";

test("B-17.T9 UnscheduleCard turn_off_schedule sends exactly one action in both languages", async () => {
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
            type: "unschedule",
            state: "open",
            flowId: "f",
            name: "Timesheet",
            schedule: {
              type: "daily",
              time: "09:00",
              whenItsTime: "ask",
              needsAnswers: false,
              canUseLast: false,
            },
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(
        await screen.findByRole("button", { name: language === "id" ? "Ya, matikan" : "Yes, turn it off" }),
      );
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          {
            operation: "chats.act",
            input: { chatId: "c1", messageId: "t9-card", action: "turn_off_schedule" },
          },
        ]),
      );
    },
  );
});

test("B-17.T9 UnscheduleCard keep_schedule sends exactly one action in both languages", async () => {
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
            type: "unschedule",
            state: "open",
            flowId: "f",
            name: "Timesheet",
            schedule: {
              type: "daily",
              time: "09:00",
              whenItsTime: "ask",
              needsAnswers: false,
              canUseLast: false,
            },
          },
        });
      },
    },
    async ({ client, language }) => {
      fireEvent.click(await screen.findByRole("button", { name: language === "id" ? "Tidak" : "No" }));
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
          { operation: "chats.act", input: { chatId: "c1", messageId: "t9-card", action: "keep_schedule" } },
        ]),
      );
    },
  );
});

test("B-17.T9 answered unschedule shows its answer as a badge and hides both actions", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "answered",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "unschedule",
            state: "answered",
            answer: { action: "turn_off_schedule", at: "2026-11-20T03:00:00.000Z" },
            flowId: "f",
            name: "Timesheet",
            schedule: {
              type: "daily",
              time: "09:00",
              whenItsTime: "ask",
              needsAnswers: false,
              canUseLast: false,
            },
          },
        });
      },
    },
    async ({ language }) => {
      const label = language === "id" ? "Ya, matikan" : "Yes, turn it off";
      const badge = await screen.findByText(label);
      expect(badge.closest('[data-tone="ok"]')).not.toBeNull();
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      expect(screen.queryByRole("button", { name: language === "id" ? "Tidak" : "No" })).toBeNull();
    },
  );
});
