import { act, cleanup, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

test("B-17.T11 only the newest non-person message shows chips", async () => {
  const { client } = renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push(
        {
          id: "msg-old",
          seq: 100,
          at: "2026-12-01T00:00:00.000Z",
          role: "agent",
          kind: "reply",
          text: "Older reply",
          outside: false,
          chips: [{ kind: "suggestion", index: 0, label: { text: "Old chip" } }],
        },
        {
          id: "msg-person",
          seq: 101,
          at: "2026-12-01T00:00:01.000Z",
          role: "person",
          kind: "text",
          text: "User reply",
          outside: false,
          chips: [{ kind: "suggestion", index: 0, label: { text: "Person chip" } }],
        },
        {
          id: "msg-new",
          seq: 102,
          at: "2026-12-01T00:00:02.000Z",
          role: "agent",
          kind: "reply",
          text: "Newest reply",
          outside: false,
          chips: [{ kind: "suggestion", index: 0, label: { text: "Newest chip" } }],
        },
        {
          id: "msg-note",
          seq: 103,
          at: "2026-12-01T00:00:03.000Z",
          role: "flowdriven",
          kind: "note",
          line: { key: "chat.agentChanged", params: { agent: "claude-code", model: "claude-opus-5-5" } },
          outside: false,
        },
        {
          id: "msg-person-tail",
          seq: 104,
          at: "2026-12-01T00:00:04.000Z",
          role: "person",
          kind: "text",
          text: "Trailing user message",
          outside: false,
        },
      );
    },
  });

  expect(await screen.findByRole("button", { name: "Newest chip" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Old chip" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Person chip" })).toBeNull();

  const chat = client.state.chats.find((item) => item.chat.id === "c-outside");
  if (!chat) throw new Error("Missing chat");
  act(() => {
    chat.messages.push({
      id: "msg-newer-no-chips",
      seq: 105,
      at: "2026-12-01T00:00:05.000Z",
      role: "agent",
      kind: "reply",
      text: "No chips reply",
      outside: false,
    });
    client.emit({ type: "changed", topics: ["chats"] });
  });

  expect(await screen.findByText("No chips reply")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Newest chip" })).toBeNull();
});

test("B-17.T11 inputs_ask and turn_failed cards draw no second chip row", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "ask-with-chips",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "inputs_ask",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          questionId: "question",
          missing: [
            {
              inputId: "duration",
              label: "Duration",
              type: "duration",
              ask: "How long did you work?",
              example: "2 hours",
            },
          ],
          known: [],
          canUseLast: false,
        },
        chips: [
          { kind: "suggestion", index: 0, label: { text: "2 hours" } },
          { kind: "act", action: "use_form", label: { key: "chat.useForm" } },
        ],
      });
    },
  });

  expect(
    await screen.findByText("Fill timesheet: How long did you work? For example: 2 hours."),
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Use a form" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "2 hours" })).toHaveLength(1);

  cleanup();

  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "failed-with-chips",
        seq: 100,
        at: "2026-12-01T00:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "turn_failed",
          state: "open",
          forMessageId: "m1",
          failure: "not_understood",
        },
        chips: [{ kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } }],
      });
    },
  });

  await screen.findByRole("log");
  expect(await screen.findByText(/I did not understand that/)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Make a new flow" })).toHaveLength(1);
});

test("TC-SR5-24 agent reply identifies its speaker", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "speaker-test",
          seq: 999,
          at: "2026-12-01T00:00:00.000Z",
          role: "agent",
          kind: "reply",
          text: "Done. Invoice sent to ACME.",
          outside: false,
        });
        chat.messages.push({
          id: "flowdriven-test",
          seq: 1000,
          at: "2026-12-01T00:00:00.000Z",
          role: "flowdriven",
          kind: "line",
          line: { key: "chat.starting", params: { flow: "Send invoice" } },
          outside: false,
        });
      },
    },
    async () => {
      const reply = await screen.findByText("Done. Invoice sent to ACME.");
      expect(reply.parentElement?.textContent).toBe("Claude CodeDone. Invoice sent to ACME.");
      const line = screen.getByText("Starting Send invoice.");
      expect(line.parentElement?.textContent).not.toContain("Claude Code");
    },
  );
});
