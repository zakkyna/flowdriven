import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

test("TC-j23-14 Indonesian schedule card shows its choices before setting anything", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    language: "id",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "schedule-test",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "schedule",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          schedule: {
            type: "weekdays",
            time: "18:00",
            whenItsTime: "ask",
            needsAnswers: false,
            canUseLast: false,
          },
        },
      });
    },
  });
  expect(await screen.findByText(/18:00/)).toBeTruthy();
  expect(screen.getByText("Atur jadwal ini?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Tidak" })).toBeTruthy();
  expect(client.calls.filter((call) => call.operation === "flows.setSchedule")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Ya, atur" }));
  await waitFor(() => expect(client.calls.filter((call) => call.operation === "chats.act")).toHaveLength(1));
});

test.each([true, false])("TC-SR5-25 schedule outside=%s shows its mode and provenance", async (outside) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "schedule-outside",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside,
        card: {
          type: "schedule",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          schedule: {
            type: "daily",
            time: "07:00",
            whenItsTime: outside ? "ask" : "last",
            needsAnswers: false,
            canUseLast: true,
          },
        },
      });
    },
  });
  const text = await screen.findByText(outside ? /Asks you each time/ : /Use my last answers/);
  expect(text.closest("article")?.querySelectorAll('[data-outside-tag="true"]').length).toBe(outside ? 1 : 0);
});

test("ScheduleCard uses both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "schedule-test",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "schedule",
            state: "open",
            flowId: "example.fill-timesheet",
            name: "Fill timesheet",
            schedule: {
              type: "weekdays",
              time: "18:00",
              whenItsTime: "ask",
              needsAnswers: false,
              canUseLast: false,
            },
          },
        });
      },
    },
    async ({ language }) => {
      expect(await screen.findByRole("button", { name: t("chat.yesSetIt", {}, language) })).toBeTruthy();
    },
  );
});
