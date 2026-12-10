import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

const sends = (client: ReturnType<typeof renderApp>["client"]) =>
  client.calls.filter((call) => call.operation === "chats.send");

test("TC-j20-04 Enter sends, Shift+Enter adds a line, blank is not sent", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
  });
  const box = await screen.findByRole("textbox");
  expect(await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" })).toBeTruthy();
  vi.useFakeTimers();
  try {
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.keyDown(box, { key: "Enter" });
    vi.advanceTimersByTime(499);
    expect(sends(client)).toEqual([]);
    expect(client.calls.filter((call) => call.operation === "chats.setComposer")).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
  fireEvent.change(box, { target: { value: "run weekly supplier report" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(sends(client)).toEqual([
      { operation: "chats.send", input: { chatId: "c1", text: "run weekly supplier report" } },
    ]),
  );
  await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe(""));
  vi.useFakeTimers();
  try {
    fireEvent.change(box, { target: { value: "a\nb" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect((box as HTMLTextAreaElement).value).toBe("a\nb");
    vi.advanceTimersByTime(499);
    expect(sends(client)).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["TC-j20-44", "TC-j27-28"])("%s permission refusal preserves the text", async (id) => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "off",
    language: "en",
  });
  const box = await screen.findByRole("textbox");
  const before = client.state.chats.find((chat) => chat.chat.id === "c1")?.messages.length;
  const text =
    id === "TC-j20-44" ? "run weekly supplier report" : "fill timesheet 2 hours built the login page";
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(await screen.findByText("FlowDriven may not run your AI agents.")).toBeTruthy();
  expect((box as HTMLTextAreaElement).value).toBe(text);
  expect(sends(client)).toHaveLength(1);
  expect(client.state.chats.find((chat) => chat.chat.id === "c1")?.messages.length).toBe(before);
  if (id === "TC-j20-44") {
    fireEvent.click(screen.getByRole("button", { name: "Turn on permission" }));
    const dialog = screen.getByRole("dialog", { name: "Before you start" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Give permission" }));
    await waitFor(() => expect(screen.queryByText("FlowDriven may not run your AI agents.")).toBeNull());
    expect((box as HTMLTextAreaElement).value).toBe(text);
    expect(client.calls.filter((call) => call.operation === "settings.update")).toEqual([
      { operation: "settings.update", input: { patch: { agentPermission: "on" } } },
    ]);
  }
});

test("TC-j30-34 permission-off line and button follow app language", async () => {
  await renderAppBoth("#/chat/c1", { scenario: "story-v2", permission: "off" }, async ({ language }) => {
    const box = await screen.findByRole("textbox");
    fireEvent.change(box, { target: { value: "run weekly supplier report" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const lineText = t("chat.permissionOff", {}, language);
    const buttonText = t("chat.turnOnPermission", {}, language);
    expect(await screen.findByText(lineText)).toBeTruthy();
    expect(screen.getByRole("button", { name: buttonText })).toBeTruthy();
    if (language === "id") {
      expect(lineText).not.toBe(t("chat.permissionOff", {}, "en"));
      expect(buttonText).not.toBe(t("chat.turnOnPermission", {}, "en"));
    }
  });
});

test("TC-j20-44 agent_needed card handles sign_in, set_up, permission, and Open Settings", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    setup: (client) => {
      client.state.runs = [];
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push(
        {
          id: "agent-signin",
          seq: 2,
          at: "2026-11-20T02:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "agent_needed",
            state: "open",
            need: "sign_in",
            agentId: "claude-code",
            agentName: "Claude Code",
          },
        },
        {
          id: "agent-setup",
          seq: 3,
          at: "2026-11-20T02:01:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "agent_needed",
            state: "open",
            need: "set_up",
            agentId: "codex",
            agentName: "Codex",
          },
        },
        {
          id: "agent-permission",
          seq: 4,
          at: "2026-11-20T02:02:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "agent_needed",
            state: "open",
            need: "permission",
          },
        },
      );
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to Claude Code" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({ operation: "agents.signIn", input: { agentId: "claude-code" } }),
  );
  const box = screen.getByRole("textbox", { name: "Message FlowDriven" });
  fireEvent.change(box, { target: { value: "hello" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(sends(client)).toContainEqual({ operation: "chats.send", input: { chatId: "c1", text: "hello" } }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up Codex" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({ operation: "agents.setUp", input: { agentId: "codex" } }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Turn on permission" }));
  const dialog = screen.getByRole("dialog", { name: "Before you start" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Before you start" })).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Open Settings" })[0] as HTMLElement);
  expect(window.location.hash).toBe("#/settings");
});

test("TC-j20-65 notes, stop, status, and unhandled cards work in both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup: (client) => {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.chat.language = "en";
      },
    },
    async ({ client, language }) => {
      const box = await screen.findByPlaceholderText(
        t("chat.notePlaceholder", { flow: "Weekly supplier report" }, language),
      );
      fireEvent.change(box, { target: { value: "Use the latest figures" } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() =>
        expect(sends(client)).toContainEqual({
          operation: "chats.send",
          input: { chatId: "c1", text: "Use the latest figures" },
        }),
      );
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "note-confirmation",
        seq: 100,
        at: "2026-11-20T02:00:00.000Z",
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: "en",
        line: { key: "chat.noteAdded", params: { flow: "Weekly supplier report" } },
      });
      client.emit({ type: "changed", topics: ["chats"] });
      expect(
        await screen.findByText(t("chat.noteAdded", { flow: "Weekly supplier report" }, "en")),
      ).toBeTruthy();
      fireEvent.change(box, { target: { value: "Stop" } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() =>
        expect(sends(client)).toContainEqual({
          operation: "chats.send",
          input: { chatId: "c1", text: "Stop" },
        }),
      );
      chat.messages.push({
        id: "stop-card",
        seq: 101,
        at: "2026-11-20T02:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "stop",
          state: "open",
          runs: [{ runId: "run-supplier-running", flowName: "Weekly supplier report" }],
        },
      });
      client.emit({ type: "changed", topics: ["chats"] });
      expect(await screen.findByRole("button", { name: t("chat.keepRunning", {}, language) })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: t("chat.keepRunning", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "stop-card", action: "keep_running" },
        }),
      );
      fireEvent.change(box, { target: { value: "What needs me?" } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() =>
        expect(sends(client)).toContainEqual({
          operation: "chats.send",
          input: { chatId: "c1", text: "What needs me?" },
        }),
      );
      chat.messages.push({
        id: "status-card",
        seq: 102,
        at: "2026-11-20T02:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "status",
          state: "open",
          needsYou: [{ kind: "question", title: "Answer this", chatId: "c-outside" }],
          running: [{ runId: "run-supplier-running", flowName: "Weekly supplier report" }],
          problems: [{ runId: "run-problem", flowName: "Problem flow" }],
        },
      });
      chat.messages.push({
        id: "unhandled-card",
        seq: 103,
        at: "2026-11-20T02:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "unschedule",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet schedule",
          schedule: {
            type: "daily",
            time: "17:00",
            whenItsTime: "ask",
            needsAnswers: false,
            canUseLast: false,
          },
        },
      });
      client.emit({ type: "changed", topics: ["chats"] });
      expect(await screen.findByText("Answer this")).toBeTruthy();
      expect(screen.getByText("Problem flow")).toBeTruthy();
      const openLinks = screen.getAllByRole("link", { name: t("common.open", {}, language) });
      expect(openLinks).toHaveLength(3);
      expect(openLinks.map((link) => link.getAttribute("href"))).toEqual([
        "#/chat/c-outside",
        "#/activity/run-supplier-running",
        "#/activity/run-problem",
      ]);
      const unhandled = screen.getByText(/Fill timesheet schedule/).closest("article");
      expect(unhandled).toBeTruthy();
      expect(
        within(unhandled as HTMLElement).getByRole("button", {
          name: t("chat.turnOffConfirm", {}, language),
        }),
      ).toBeTruthy();
      expect(
        within(unhandled as HTMLElement).getByRole("button", { name: t("chat.no", {}, language) }),
      ).toBeTruthy();
    },
  );
});

test("TC-j20-65 Stop acts on the listed run", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    setup: (client) => {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "stop-card",
        seq: 100,
        at: "2026-11-20T02:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "stop",
          state: "open",
          runs: [{ runId: "run-supplier-running", flowName: "Weekly supplier report" }],
        },
      });
    },
  });
  expect(await screen.findByText("Stop Weekly supplier report?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "chats.act",
      input: { chatId: "c1", messageId: "stop-card", action: "stop_runs" },
    }),
  );
  expect(client.state.runs.find((run) => run.id === "run-supplier-running")?.state).toBe("stopped");
});
