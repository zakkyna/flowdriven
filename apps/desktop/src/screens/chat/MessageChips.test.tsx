import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

test("B-17.T11 suggestion chip calls chats.act once with its index and disables while pending", async () => {
  const { client } = renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "reply-chips",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "agent",
        kind: "reply",
        text: "What would you like to do?",
        outside: false,
        chips: [
          { kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } },
          { kind: "suggestion", index: 1, label: { text: "2 hours, built the login page" } },
        ],
      });
    },
  });

  const makeButton = (await screen.findByRole("button", { name: "Make a new flow" })) as HTMLButtonElement;
  const textButton = screen.getByRole("button", {
    name: "2 hours, built the login page",
  }) as HTMLButtonElement;

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const originalCall = client.call.bind(client);
  const spy = vi.spyOn(client, "call").mockImplementation(async (operation, input) => {
    if (operation === "chats.act") await gate;
    return originalCall(operation, input);
  });

  try {
    fireEvent.click(textButton);
    expect(makeButton.disabled).toBe(true);
    expect(textButton.disabled).toBe(true);
    fireEvent.click(makeButton);
    fireEvent.click(textButton);

    release();
    await waitFor(() => expect(textButton.disabled).toBe(false));
    expect(makeButton.disabled).toBe(false);
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: {
          chatId: "c-outside",
          messageId: "reply-chips",
          action: "suggestion",
          values: { chip: 1 },
        },
      },
    ]);
    expect(client.calls.filter((call) => call.operation === "chats.send")).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

test("B-17.T11 act chip calls chats.act once with its action", async () => {
  const { client } = renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "ask-card",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "ask_run",
          state: "open",
          flowId: "example.build-apk",
          name: "Build APK and upload it",
          values: [],
        },
        chips: [{ kind: "act", action: "not_now", label: { key: "chat.notNow" } }],
      });
    },
  });

  const notNowButtons = await screen.findAllByRole("button", { name: "Not now" });
  const actChip = notNowButtons.find((button) => button.closest("article") === null);
  expect(actChip).toBeTruthy();
  if (!actChip) throw new Error("Missing act chip button");
  fireEvent.click(actChip);
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: {
          chatId: "c-outside",
          messageId: "ask-card",
          action: "not_now",
        },
      },
    ]),
  );
});

test("B-17.T11 open chip links to #/chat/<chatId> without calling chats.act", async () => {
  const { client } = renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "open-chip-msg",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.tellMe" },
        outside: false,
        chips: [{ kind: "open", label: { key: "activity.answerInChat" }, chatId: "c-empty" }],
      });
    },
  });

  const link = await screen.findByRole("link", { name: "Answer in chat" });
  expect(link.getAttribute("href")).toBe("#/chat/c-empty");
  fireEvent.click(link);
  await waitFor(() => expect(window.location.hash).toBe("#/chat/c-empty"));
  expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([]);
});

test("B-17.T11 refusal shows toast and permission off shows composer notice and dialog", async () => {
  renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "answered-card",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "ask_run",
          state: "answered",
          flowId: "example.build-apk",
          name: "Build APK and upload it",
          values: [],
        },
        chips: [{ kind: "act", action: "not_now", label: { key: "chat.notNow" } }],
      });
    },
  });

  const notNowButtons = await screen.findAllByRole("button", { name: "Not now" });
  const actChip = notNowButtons.find((button) => button.closest("article") === null);
  expect(actChip).toBeTruthy();
  if (!actChip) throw new Error("Missing act chip button");
  fireEvent.click(actChip);
  expect((await screen.findByRole("status")).textContent).toContain("Card answered.");

  cleanup();

  renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "off",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "reply-perm-off",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "agent",
        kind: "reply",
        text: "Try this",
        outside: false,
        chips: [{ kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } }],
      });
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  expect((await screen.findByRole("alert")).textContent).toContain("FlowDriven may not run your AI agents.");
  const turnOn = screen.getByRole("button", { name: "Turn on permission" });
  fireEvent.click(turnOn);
  expect(await screen.findByRole("dialog", { name: "Before you start" })).toBeTruthy();
});

test("B-17.T11 chips work in both languages through renderAppBoth", async () => {
  await renderAppBoth(
    "#/chat/c-outside",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "bilingual-chips",
          seq: 100,
          at: "2026-12-01T00:00:00.000Z",
          role: "agent",
          kind: "reply",
          text: "Suggestions",
          outside: false,
          chips: [
            { kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } },
            { kind: "suggestion", index: 1, label: { key: "chat.needsMe" } },
            { kind: "open", label: { key: "activity.answerInChat" }, chatId: "c1" },
          ],
        });
      },
    },
    async ({ language, client }) => {
      expect(await screen.findByRole("button", { name: t("common.makeNewFlow", {}, language) })).toBeTruthy();
      const needsMeButton = screen.getByRole("button", { name: t("chat.needsMe", {}, language) });
      const openLink = screen.getByRole("link", { name: t("activity.answerInChat", {}, language) });
      expect(openLink.getAttribute("href")).toBe("#/chat/c1");
      fireEvent.click(needsMeButton);
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: {
            chatId: "c-outside",
            messageId: "bilingual-chips",
            action: "suggestion",
            values: { chip: 1 },
          },
        }),
      );
      expect(client.calls.filter((call) => call.operation === "chats.send")).toEqual([]);
    },
  );
});

test("R-30 permission chips show the explanation for each allowed action", async () => {
  const renderPermissionChips = async (
    chips: Array<{
      kind: "act";
      action: "not_now";
      label: { key: "chat.codexAllowWrite" | "chat.codexAllowCommand"; params: { place: string } };
    }>,
    expected: string[],
  ) => {
    cleanup();
    renderApp("#/chat/c-outside", {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "r30-explanation",
          seq: 100,
          at: "2026-12-01T00:00:00.000Z",
          role: "agent",
          kind: "reply",
          text: "Allow",
          outside: false,
          chips,
        });
      },
    });
    const explanation = await screen.findByText(
      (_, element) => element?.className.includes("codexPermission") ?? false,
    );
    expect(explanation.textContent?.replace(/\s+/g, " ").trim()).toBe(
      [t("chat.codexPermissionExplanation"), ...expected].join(" "),
    );
  };
  await renderPermissionChips(
    [
      {
        kind: "act",
        action: "not_now",
        label: { key: "chat.codexAllowCommand", params: { place: "a command" } },
      },
    ],
    [t("chat.codexCommandExplanation")],
  );
  await renderPermissionChips(
    [
      {
        kind: "act",
        action: "not_now",
        label: { key: "chat.codexAllowWrite", params: { place: "a folder" } },
      },
    ],
    [t("chat.codexWriteExplanation")],
  );
  await renderPermissionChips(
    [
      {
        kind: "act",
        action: "not_now",
        label: { key: "chat.codexAllowWrite", params: { place: "a folder" } },
      },
      {
        kind: "act",
        action: "not_now",
        label: { key: "chat.codexAllowCommand", params: { place: "a command" } },
      },
    ],
    [t("chat.codexWriteExplanation"), t("chat.codexCommandExplanation")],
  );
});
