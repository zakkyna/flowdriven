import type { CardView } from "@flowdriven/contracts";
import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

function seedCard(client: FixtureRunnerClient, id: string, seq: number, card: CardView) {
  const chat = client.state.chats.find((item) => item.chat.id === "c1");
  if (!chat) throw new Error("Missing chat c1");
  chat.messages.push({
    id,
    seq,
    at: "2026-11-20T02:30:00.000Z",
    role: "flowdriven",
    kind: "card",
    outside: false,
    card,
  });
}

function makeChainPlan(state: CardView["state"] = "open"): Extract<CardView, { type: "plan" }> {
  return {
    type: "plan",
    state,
    mode: "chain",
    items: [
      {
        flowId: "example.build-apk",
        name: "Build APK and upload it",
        flowState: "confirmed",
        values: [],
      },
      {
        flowId: "example.fill-timesheet",
        name: "Fill timesheet",
        flowState: "confirmed",
        values: [{ label: "Duration", text: "2h" }],
      },
    ],
    agent: "claude-code",
    model: "claude-sonnet-5-5",
  };
}

test("TC-j20-12 chain plan card renders intro, numbered items, buttons and calls chats.act start", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      seedCard(c, "msg-plan-1", 10, makeChainPlan());
    },
  });

  const intro = await screen.findByText("I'll run these one after the other:");
  const card = intro.closest("article");
  expect(card).toBeTruthy();
  if (!card) throw new Error("Missing plan card");

  const items = within(card).getAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(items[0]?.textContent).toBe("Build APK and upload it");
  expect(
    within(items[1] as HTMLElement).getByText(
      "Fill timesheet — starts when Build APK and upload it finishes",
    ),
  ).toBeTruthy();
  expect(within(items[1] as HTMLElement).getByText("Duration: 2h")).toBeTruthy();

  const startButton = within(card).getByRole("button", { name: "Start" });
  expect(within(card).getByRole("button", { name: "Change" })).toBeTruthy();

  fireEvent.click(startButton);
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: { chatId: "c1", messageId: "msg-plan-1", action: "start" },
      },
    ]),
  );
  expect(client.calls.filter((call) => call.operation === "chats.send")).toHaveLength(0);
});

test("TC-j20-12 Change button on plan card calls chats.act change_plan", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      seedCard(c, "msg-plan-change", 10, makeChainPlan());
    },
  });

  const intro = await screen.findByText("I'll run these one after the other:");
  const card = intro.closest("article");
  if (!card) throw new Error("Missing plan card");

  fireEvent.click(within(card).getByRole("button", { name: "Change" }));
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: { chatId: "c1", messageId: "msg-plan-change", action: "change_plan" },
      },
    ]),
  );
  expect(client.calls.filter((call) => call.operation === "chats.send")).toHaveLength(0);
});

test("together plan cards and ask_run card render their wording and actions", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      seedCard(c, "msg-together-2", 10, {
        type: "plan",
        state: "open",
        mode: "together",
        items: [
          {
            flowId: "example.build-apk",
            name: "Build APK and upload it",
            flowState: "confirmed",
            values: [],
          },
          {
            flowId: "example.weekly-supplier-report",
            name: "Weekly supplier report",
            flowState: "confirmed",
            values: [],
          },
        ],
        agent: "claude-code",
        model: "claude-sonnet-5-5",
      });
      seedCard(c, "msg-together-3", 11, {
        type: "plan",
        state: "open",
        mode: "together",
        items: [
          {
            flowId: "example.build-apk",
            name: "Build APK and upload it",
            flowState: "confirmed",
            values: [],
          },
          {
            flowId: "example.weekly-supplier-report",
            name: "Weekly supplier report",
            flowState: "confirmed",
            values: [],
          },
          { flowId: "example.job-review", name: "Job review", flowState: "confirmed", values: [] },
        ],
        agent: "claude-code",
        model: "claude-sonnet-5-5",
      });
      seedCard(c, "msg-ask-run", 12, {
        type: "ask_run",
        state: "open",
        flowId: "example.build-apk",
        name: "Build APK and upload it",
        values: [],
      });
    },
  });

  expect(await screen.findByText("I'll run both at the same time.")).toBeTruthy();
  expect(screen.getByText("I'll run all 3 at the same time.")).toBeTruthy();

  const askPrompt = screen.getByText("Run Build APK and upload it now?");
  const askCard = askPrompt.closest("article");
  if (!askCard) throw new Error("Missing ask_run card");

  fireEvent.click(within(askCard).getByRole("button", { name: "Not now" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "chats.act",
      input: { chatId: "c1", messageId: "msg-ask-run", action: "not_now" },
    }),
  );
  expect(client.calls.filter((call) => call.operation === "chats.send")).toHaveLength(0);
});

test("TC-j20-56 deleted flows on plan and ask_run cards show a deleted flow and lose their buttons", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      seedCard(c, "msg-plan-deleted", 10, {
        type: "plan",
        state: "open",
        mode: "chain",
        items: [
          { flowId: "example.deleted-one", name: "Old flow", flowState: "confirmed", values: [] },
          { flowId: "example.fill-timesheet", name: "Fill timesheet", flowState: "confirmed", values: [] },
        ],
        agent: "claude-code",
        model: "claude-sonnet-5-5",
      });
      seedCard(c, "msg-ask-deleted", 11, {
        type: "ask_run",
        state: "open",
        flowId: "example.deleted-two",
        name: "Removed flow",
        values: [],
      });
      seedCard(c, "msg-ask-state-deleted", 12, {
        type: "ask_run",
        state: "flow_deleted",
        flowId: "example.build-apk",
        name: "Build APK and upload it",
        values: [],
      });
    },
  });

  await screen.findByText("a deleted flow");
  const planIntro = screen.getByText("I'll run these one after the other:");
  const planCard = planIntro.closest("article");
  if (!planCard) throw new Error("Missing deleted plan card");
  expect(
    within(planCard)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["a deleted flow", "Fill timesheet — starts when a deleted flow finishes"]);
  expect(within(planCard).queryAllByRole("button")).toHaveLength(0);

  const askCards = (await screen.findAllByText("Run a deleted flow now?"))
    .map((el) => el.closest("article"))
    .filter((el): el is HTMLElement => el !== null);
  expect(askCards).toHaveLength(2);
  for (const card of askCards) {
    expect(within(card).queryAllByRole("button")).toHaveLength(0);
  }
});

test("plan and ask_run cards follow the app language in English and Indonesian", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(c) {
        seedCard(c, "msg-plan-both", 10, makeChainPlan());
        seedCard(c, "msg-ask-both", 11, {
          type: "ask_run",
          state: "open",
          flowId: "example.build-apk",
          name: "Build APK and upload it",
          values: [],
        });
      },
    },
    async ({ language, client }) => {
      const expectedIntro =
        language === "id" ? "Saya jalankan berurutan:" : "I'll run these one after the other:";
      const expectedSecond =
        language === "id"
          ? "Fill timesheet — mulai setelah Build APK and upload it selesai"
          : "Fill timesheet — starts when Build APK and upload it finishes";
      const expectedAsk =
        language === "id" ? "Jalankan Build APK and upload it sekarang?" : "Run Build APK and upload it now?";

      const planCard = (await screen.findByText(expectedIntro)).closest("article");
      if (!planCard) throw new Error("Missing plan card");
      const items = within(planCard).getAllByRole("listitem");
      expect(within(items[1] as HTMLElement).getByText(expectedSecond)).toBeTruthy();
      expect(within(planCard).getByRole("button", { name: t("chat.start", {}, language) })).toBeTruthy();
      expect(within(planCard).getByRole("button", { name: t("chat.change", {}, language) })).toBeTruthy();

      const askCard = screen.getByText(expectedAsk).closest("article");
      if (!askCard) throw new Error("Missing ask_run card");
      const runButton = within(askCard).getByRole("button", { name: t("common.run", {}, language) });
      expect(within(askCard).getByRole("button", { name: t("chat.notNow", {}, language) })).toBeTruthy();
      fireEvent.click(runButton);
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "msg-ask-both", action: "run" },
        }),
      );
    },
  );
});

test("TC-SR5-22 outside cards mark their values", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(c) {
        seedCard(c, "outside-plan", 100, makeChainPlan());
        seedCard(c, "outside-ask", 101, {
          type: "ask_run",
          state: "open",
          flowId: "example.build-apk",
          name: "Build APK and upload it",
          values: [
            { label: "Customer", text: "ACME" },
            { label: "Amount", text: "9,500" },
          ],
        });
        seedCard(c, "inside-ask", 102, {
          type: "ask_run",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          values: [],
        });
        const chat = c.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        for (const message of chat.messages)
          if (message.id === "outside-plan" || message.id === "outside-ask") message.outside = true;
      },
    },
    async ({ language, client }) => {
      const intro = language === "id" ? "Saya jalankan berurutan:" : "I'll run these one after the other:";
      const plan = (await screen.findByText(intro)).closest("article");
      const ask = screen
        .getByText(t("chat.askRun", { flow: "Build APK and upload it" }, language))
        .closest("article");
      const inside = screen
        .getByText(t("chat.askRun", { flow: "Fill timesheet" }, language))
        .closest("article");
      if (!plan || !ask || !inside) throw new Error("Missing card");
      for (const card of [plan, ask]) {
        expect(within(card).getAllByText(t("text.outsideTag", {}, language))).toHaveLength(1);
        expect(card.querySelector('[data-outside-tag="true"] svg')).toBeTruthy();
      }
      expect(within(inside).queryByText(t("text.outsideTag", {}, language))).toBeNull();
      expect(within(ask).getByText("Customer: ACME")).toBeTruthy();
      expect(within(ask).getByText("Amount: 9,500")).toBeTruthy();
      fireEvent.click(within(ask).getByRole("button", { name: t("common.run", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "outside-ask", action: "run" },
        }),
      );
    },
  );
});
