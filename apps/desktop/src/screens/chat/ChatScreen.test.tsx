import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "../../test/render";

test("R-22.T3 draws an empty chat page title", async () => {
  renderApp("#/chat/c-empty", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((entry) => entry.chat.id === "c-empty");
      if (!chat) throw new Error("Missing c-empty");
      chat.chat.title = "";
    },
  });
  await screen.findByRole("heading", { name: "New chat" });
  await waitFor(() => expect(document.title).toBe("New chat - FlowDriven"));
});

test("B-17.T10(a) chat uses the dock column and sticky composer", async () => {
  const { container } = renderApp("#/chat/c-outside", { scenario: "story-v2", permission: "on" });
  await screen.findByRole("log");
  expect(container.querySelector('[data-size="dock"]')).toBeTruthy();
  expect(container.querySelector('[data-composer="sticky"]')).toBeTruthy();
});

test("B-17.T10(b) opening a chat scrolls to its newest message", async () => {
  const scroll = vi.fn();
  const original = HTMLElement.prototype.scrollTo;
  HTMLElement.prototype.scrollTo = scroll;
  try {
    renderApp("#/chat/c-outside", { scenario: "story-v2", permission: "on" });
    await screen.findByRole("log");
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  } finally {
    HTMLElement.prototype.scrollTo = original;
  }
});

test("B-17.T10(c) renaming a chat keeps composer focus", async () => {
  const { client } = renderApp("#/chat/c-outside", { scenario: "story-v2", permission: "on" });
  const box = await screen.findByRole("textbox");
  box.focus();
  fireEvent.change(box, { target: { value: "Still typing" } });
  const chat = client.state.chats.find((c) => c.chat.id === "c-outside");
  if (!chat) throw new Error("Missing chat");
  act(() => {
    chat.chat.title = "Renamed";
    client.emit({ type: "changed", topics: ["chats"] });
  });
  await screen.findByRole("heading", { name: "Renamed" });
  expect(document.activeElement).toBe(box);
});

test("B-17.T10(e) a starter posts its line and titles the chat with its words", async () => {
  const { client } = renderApp("#/chat/c-empty", { scenario: "story-v2", permission: "on" });
  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  await waitFor(() =>
    expect(client.state.chats.find((c) => c.chat.id === "c-empty")?.messages.at(-1)?.kind).toBe("line"),
  );
  expect(client.state.chats.find((c) => c.chat.id === "c-empty")?.chat.title).toBe("Make a new flow");
});

test("B-17.T10(b) follows new messages only at the bottom or when sent", async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(() => {});
  try {
    const { client, container } = renderApp("#/chat/c-outside", { scenario: "story-v2", permission: "on" });
    await screen.findByRole("log");
    const body = container.querySelector('[data-scroll="top"]') as HTMLElement;
    Object.defineProperties(body, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 400 },
    });
    const chat = client.state.chats.find((c) => c.chat.id === "c-outside");
    if (!chat) throw new Error("Missing chat");
    const append = async (role: "agent" | "person", id: string) => {
      act(() => {
        chat.messages.push({
          id,
          seq: chat.messages.length + 100,
          at: "2026-12-01T00:00:00Z",
          role,
          kind: "text",
          text: id,
          outside: false,
        });
        client.emit({ type: "changed", topics: ["chats"] });
      });
      await screen.findByText(id);
    };
    scroll.mockClear();
    body.scrollTop = 200;
    fireEvent.scroll(body);
    await append("agent", "while reading");
    expect(scroll).not.toHaveBeenCalled();
    await append("person", "sent message");
    expect(scroll).toHaveBeenCalled();
    scroll.mockClear();
    body.scrollTop = 550;
    fireEvent.scroll(body);
    await append("agent", "near bottom");
    expect(scroll).toHaveBeenCalled();
  } finally {
    scroll.mockRestore();
  }
});

test("B-17.T10(e) a suggestion posts the original line", async () => {
  const { client } = renderApp("#/chat/c-outside", {
    scenario: "story-v2",
    permission: "on",
    setup(client) {
      const chat = client.state.chats.find((c) => c.chat.id === "c-outside");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "suggestions",
        seq: 999,
        at: "2026-12-01T00:00:00Z",
        role: "agent",
        kind: "reply",
        text: "Choose",
        outside: false,
        chips: [{ kind: "suggestion", index: 0, label: { key: "common.makeNewFlow" } }],
      });
    },
  });
  await screen.findByRole("log");
  await client.call("chats.act", {
    chatId: "c-outside",
    messageId: "suggestions",
    action: "suggestion",
    values: { chip: 0 },
  });
  expect(client.state.chats.find((c) => c.chat.id === "c-outside")?.messages.at(-1)).toMatchObject({
    kind: "line",
    line: { key: "common.makeNewFlow" },
  });
});

test("B-17.T12 Stop card does not repeat a single run", async () => {
  const { container } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "stop-test",
        seq: 5,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: { type: "stop", state: "open", runs: [{ runId: "run-one", flowName: "Fill timesheet" }] },
      });
    },
  });
  const question = await screen.findByText("Stop Fill timesheet?");
  expect(question.parentElement?.querySelector("ul")).toBeNull();
  expect(question.className).toContain("intro");
  expect(container).toBeTruthy();
});
