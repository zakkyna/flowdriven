import { readFileSync } from "node:fs";
import type { AgentState } from "@flowdriven/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";
import { computeMenuPlacement } from "../../ui/Menu";

const originalInnerWidth = window.innerWidth;
const originalMatchMedia = window.matchMedia;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

function stubMatchMedia(width: number | null) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      const matches = width !== null && max ? width <= Number(max[1]) : false;
      return {
        matches,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        onchange: null,
        dispatchEvent: vi.fn(),
      };
    }),
  });
}

function makeAllReady(client: ReturnType<typeof renderApp>["client"]) {
  for (const agent of client.state.agents) {
    agent.state = "ready";
    agent.chats = true; // TC-j31: exercise a chat-capable agent.
  }
}

test("TC-j31-02 The composer button names agent, model and status", async () => {
  renderApp("#/chat/c1", { scenario: "story-v2" });
  const button = await screen.findByRole("button", { name: /Claude Code · Sonnet 5\.5, Ready/ });
  expect(button.textContent).toContain("Claude Code · Sonnet 5.5");
  expect(button.textContent).not.toContain("Ready");
  const dot = button.querySelector('[aria-hidden="true"]');
  expect(dot).toBeTruthy();
});

test("TC-j31-03 The button for an agent that is not ready, and on a phone width", async () => {
  stubMatchMedia(null);
  const wide = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const codex = client.state.agents.find((a) => a.id === "codex");
      if (!codex) throw new Error("Missing codex");
      codex.state = "needs_login";
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      if (!chat) throw new Error("Missing c1");
      chat.chat.agent = "codex";
      chat.chat.model = "gpt-6.1-sol";
    },
  });
  const wideButton = await screen.findByRole("button", { name: "Codex · GPT-6.1 Sol, Needs sign-in" });
  expect(wideButton.textContent).toContain("Codex · GPT-6.1 Sol");
  expect(wideButton.textContent).toContain("Needs sign-in");
  expect(wideButton.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  wide.unmount();

  stubMatchMedia(480);
  const narrow = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const codex = client.state.agents.find((a) => a.id === "codex");
      if (!codex) throw new Error("Missing codex");
      codex.state = "needs_login";
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      if (!chat) throw new Error("Missing c1");
      chat.chat.agent = "codex";
      chat.chat.model = "gpt-6.1-sol";
    },
  });
  const narrowButton = await screen.findByRole("button", { name: "Codex · GPT-6.1 Sol, Needs sign-in" });
  expect(narrowButton.textContent).toContain("GPT-6.1 Sol");
  expect(narrowButton.textContent).toContain("Needs sign-in");
  expect(narrowButton.textContent).not.toContain("Codex");
  narrow.unmount();

  renderApp("#/chat/c1", { scenario: "story-v2" });
  const readyNarrow = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  expect(readyNarrow.textContent?.trim()).toBe("Sonnet 5.5");
});

test("TC-j31-04 The menu lists agents, statuses, models, notes and Manage AI agents", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  const button = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  const beforeCalls = client.calls.length;
  fireEvent.click(button);

  const menu = await screen.findByRole("menu");
  const claudeGroup = within(menu).getByRole("group", { name: "Claude Code" });
  const codexGroup = within(menu).getByRole("group", { name: "Codex" });
  expect(claudeGroup.textContent).toContain("Ready");
  expect(claudeGroup.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  expect(codexGroup.textContent).toContain("Ready");
  expect(codexGroup.querySelector('svg[aria-hidden="true"]')).toBeTruthy();

  const claudeItems = within(claudeGroup).getAllByRole("menuitemradio");
  expect(claudeItems).toHaveLength(3);
  expect(claudeItems[0]?.textContent).toContain("Opus 5.5");
  expect(claudeItems[0]?.textContent).toContain("Most capable");
  expect(claudeItems[0]?.getAttribute("aria-checked")).toBe("false");
  expect(claudeItems[1]?.textContent).toContain("Sonnet 5.5");
  expect(claudeItems[1]?.textContent).toContain("Fast and capable");
  expect(claudeItems[1]?.textContent).toContain("Default");
  expect(claudeItems[1]?.getAttribute("aria-checked")).toBe("true");
  expect(claudeItems[2]?.textContent).toContain("Haiku 5.5");
  expect(claudeItems[2]?.textContent).toContain("Fastest");
  expect(claudeItems[2]?.getAttribute("aria-checked")).toBe("false");

  const codexItems = within(codexGroup).getAllByRole("menuitemradio");
  expect(codexItems).toHaveLength(3);
  expect(codexItems[0]?.textContent).toContain("GPT-6.1 Sol");
  expect(codexItems[0]?.textContent).toContain("All-round");
  expect(codexItems[0]?.textContent).toContain("Default");
  expect(codexItems[0]?.getAttribute("aria-checked")).toBe("false");
  expect(codexItems[1]?.textContent).toContain("GPT-6.1 Terra");
  expect(codexItems[1]?.textContent).toContain("Careful with code");
  expect(codexItems[1]?.getAttribute("aria-checked")).toBe("false");
  expect(codexItems[2]?.textContent).toContain("GPT-6 Luna");
  expect(codexItems[2]?.textContent).toContain("Fastest");
  expect(codexItems[2]?.getAttribute("aria-checked")).toBe("false");

  await waitFor(() => {
    const openedCalls = client.calls.slice(beforeCalls);
    expect(openedCalls).toContainEqual({ operation: "agents.list", input: {} });
    expect(openedCalls).toContainEqual({ operation: "agents.models", input: { agentId: "claude-code" } });
    expect(openedCalls).toContainEqual({ operation: "agents.models", input: { agentId: "codex" } });
  });

  const manageItem = within(menu).getByRole("menuitem", { name: "Manage AI agents" });
  fireEvent.click(manageItem);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(window.location.hash).toBe("#/settings");
});

test("TC-j31-05 Choosing a model in the menu", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  const callSpy = vi.spyOn(client, "call");
  const button = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  fireEvent.click(button);

  const menu = await screen.findByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Opus 5\.5/ }));

  await waitFor(() =>
    expect(callSpy).toHaveBeenCalledWith("chats.setAgent", {
      chatId: "c1",
      agent: "claude-code",
      model: "claude-opus-5-5",
    }),
  );
  const setAgentCalls = callSpy.mock.calls.filter(([op]) => op === "chats.setAgent");
  expect(setAgentCalls).toHaveLength(1);
  expect(screen.queryByRole("menu")).toBeNull();

  expect(await screen.findByRole("button", { name: "Claude Code · Opus 5.5, Ready" })).toBeTruthy();
  const note = await screen.findByRole("note");
  expect(note.textContent).toBe("Now using Claude Code · Opus 5.5");
  expect(note.closest("article")).toBeNull();
  expect(client.state.settings.mainAgent).toEqual({ agent: "claude-code", model: "claude-sonnet-5-5" });
});

test.each([
  {
    state: "not_installed" as AgentState,
    status: "Not installed",
    button: "Set up Codex",
    op: "agents.setUp",
  },
  {
    state: "needs_login" as AgentState,
    status: "Needs sign-in",
    button: "Sign in to Codex",
    op: "agents.signIn",
  },
  { state: "installing" as AgentState, status: "Installing...", spinner: true },
  { state: "waiting_login" as AgentState, status: "Waiting for you to sign in...", spinner: true },
  { state: "unknown" as AgentState, status: "Not checked" },
])("TC-j31-16 Agent rows that are not ready offer their next step ($state)", async (entry) => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const codex = client.state.agents.find((a) => a.id === "codex");
      if (!codex) throw new Error("Missing codex");
      codex.chats = true; // TC-j31-16 exercises a chat-capable agent.
      codex.state = entry.state;
    },
  });
  const trigger = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  fireEvent.click(trigger);

  const menu = await screen.findByRole("menu");
  const codexGroup = within(menu).getByRole("group", { name: "Codex" });
  expect(codexGroup.textContent).toContain(entry.status);
  expect(codexGroup.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  expect(within(codexGroup).queryAllByRole("menuitemradio")).toHaveLength(0);

  if (entry.button && entry.op) {
    const actionItem = within(codexGroup).getByRole("menuitem", { name: entry.button });
    fireEvent.click(actionItem);
    await waitFor(() =>
      expect(client.calls).toContainEqual({ operation: entry.op, input: { agentId: "codex" } }),
    );
  } else {
    expect(within(codexGroup).queryAllByRole("menuitem")).toHaveLength(0);
    if (entry.spinner) {
      expect(codexGroup.querySelector('[data-spin="true"]')).toBeTruthy();
    }
    expect(within(menu).queryByRole("menuitem", { name: "Check again" })).toBeNull();
  }
  expect(client.calls.some((call) => call.operation === "agents.rescan")).toBe(false);

  if (entry.state === "unknown") {
    const codex = client.state.agents.find((a) => a.id === "codex");
    if (!codex) throw new Error("Missing codex");
    codex.state = "ready";
    client.emit({ type: "changed", topics: ["agents"] });
    expect(await within(codexGroup).findByRole("menuitemradio", { name: /GPT-6\.1 Sol/ })).toBeTruthy();
    expect(within(codexGroup).getByRole("menuitemradio", { name: /GPT-6\.1 Terra/ })).toBeTruthy();
    expect(within(codexGroup).getByRole("menuitemradio", { name: /GPT-6 Luna/ })).toBeTruthy();
  }
});

test("TC-j31-28 A model that went away falls back to the default (composer note)", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      if (!chat) throw new Error("Missing c1");
      chat.chat.model = "claude-opus-5-5";
      chat.messages.push({
        id: "model-gone-note",
        seq: 10,
        at: "2026-11-20T03:05:00.000Z",
        role: "flowdriven",
        kind: "note",
        line: {
          key: "chat.modelGone",
          params: { old: "Sonnet 5.5", agent: "claude-code", model: "claude-opus-5-5" },
        },
        language: "en",
        outside: false,
      });
    },
  });
  expect(await screen.findByRole("button", { name: "Claude Code · Opus 5.5, Ready" })).toBeTruthy();
  const note = await screen.findByRole("note");
  expect(note.textContent).toBe("Sonnet 5.5 is no longer available. Now using Claude Code · Opus 5.5.");
});

test("TC-j31-29 Menu keyboard behavior", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  const button = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });

  const menu = await screen.findByRole("menu");
  const items = within(menu).getAllByRole("menuitemradio");
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[2]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[2]);

  fireEvent.keyDown(menu, { key: "Enter" });
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "chats.setAgent",
      input: { chatId: "c1", agent: "claude-code", model: "claude-haiku-5-5" },
    }),
  );
  expect(screen.queryByRole("menu")).toBeNull();

  const updatedButton = await screen.findByRole("button", { name: "Claude Code · Haiku 5.5, Ready" });
  updatedButton.focus();
  fireEvent.keyDown(updatedButton, { key: "Enter" });
  const reopened = await screen.findByRole("menu");
  const countBeforeEscape = client.calls.filter((call) => call.operation === "chats.setAgent").length;
  fireEvent.keyDown(reopened, { key: "Escape" });

  expect(screen.queryByRole("menu")).toBeNull();
  expect(client.calls.filter((call) => call.operation === "chats.setAgent")).toHaveLength(countBeforeEscape);
  expect(document.activeElement).toBe(updatedButton);
  expect(updatedButton.getAttribute("aria-label")).toBe("Claude Code · Haiku 5.5, Ready");
});

test("TC-j31-30 Words in Indonesian, product names unchanged", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language: "id",
    setup(client) {
      const codex = client.state.agents.find((a) => a.id === "codex");
      if (!codex) throw new Error("Missing codex");
      codex.chats = true;
      codex.state = "needs_login";
    },
  });
  const button = await screen.findByRole("button", {
    name: `Claude Code · Sonnet 5.5, ${t("agentState.ready", {}, "id")}`,
  });
  fireEvent.click(button);

  const menu = await screen.findByRole("menu");
  const claudeGroup = within(menu).getByRole("group", { name: "Claude Code" });
  const codexGroup = within(menu).getByRole("group", { name: "Codex" });

  expect(claudeGroup.textContent).toContain(t("agentState.ready", {}, "id"));
  expect(t("agentState.ready", {}, "id")).not.toBe(t("agentState.ready", {}, "en"));
  expect(codexGroup.textContent).toContain(t("chat.agentNeedsSignIn", {}, "id"));
  expect(t("chat.agentNeedsSignIn", {}, "id")).not.toBe(t("chat.agentNeedsSignIn", {}, "en"));

  expect(claudeGroup.textContent).toContain(t("agents.mostCapable", {}, "id"));
  expect(t("agents.mostCapable", {}, "id")).not.toBe(t("agents.mostCapable", {}, "en"));
  expect(claudeGroup.textContent).toContain(t("chat.modelDefault", {}, "id"));
  expect(t("chat.modelDefault", {}, "id")).not.toBe(t("chat.modelDefault", {}, "en"));

  expect(within(menu).getByRole("menuitem", { name: t("chat.manageAgents", {}, "id") })).toBeTruthy();
  expect(t("chat.manageAgents", {}, "id")).not.toBe(t("chat.manageAgents", {}, "en"));
  expect(menu.textContent).toContain("Claude Code");
  expect(menu.textContent).toContain("Codex");
  expect(menu.textContent).toContain("Opus 5.5");
  expect(menu.textContent).toContain("Sonnet 5.5");

  fireEvent.click(within(claudeGroup).getByRole("menuitemradio", { name: /Opus 5\.5/ }));
  const note = await screen.findByRole("note");
  expect(note.textContent).toBe(t("chat.agentChanged", { agent: "Claude Code", model: "Opus 5.5" }, "id"));
  expect(t("chat.agentChanged", { agent: "Claude Code", model: "Opus 5.5" }, "id")).not.toBe(
    t("chat.agentChanged", { agent: "Claude Code", model: "Opus 5.5" }, "en"),
  );

  cleanup();
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language: "id",
    setup: makeAllReady,
  });
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Claude Code · Sonnet 5.5, ${t("agentState.ready", {}, "id")}`,
    }),
  );
  const readyMenu = await screen.findByRole("menu");
  expect(readyMenu.textContent).toContain("GPT-6.1 Sol");

  const css = readFileSync("apps/desktop/src/screens/chat/ModelPicker.module.css", "utf8");
  expect(css).toMatch(/\.trigger\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  expect(css).toMatch(/\.groupHeading\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  expect(css).toMatch(/\.option\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  expect(css).not.toMatch(/white-space:\s*nowrap/);
});

test("TC-j31-36 The open picker menu survives re-renders until the person closes it or chooses", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  const button = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  fireEvent.click(button);

  const menuNode = await screen.findByRole("menu");
  const initialCount = within(menuNode).getAllByRole("menuitemradio").length;
  expect(initialCount).toBe(6);

  const chat = client.state.chats.find((c) => c.chat.id === "c1");
  if (!chat) throw new Error("Missing c1");
  chat.messages.push({
    id: "rerender-msg",
    seq: 99,
    at: "2026-11-20T03:10:00.000Z",
    role: "agent",
    kind: "reply",
    text: "New message arrived.",
    outside: false,
  });
  client.emit({ type: "changed", topics: ["chats"] });
  expect(await screen.findByText("New message arrived.")).toBeTruthy();
  expect(screen.getByRole("menu")).toBe(menuNode);

  const codex = client.state.agents.find((a) => a.id === "codex");
  if (!codex) throw new Error("Missing codex");
  codex.state = "needs_login";
  client.emit({ type: "changed", topics: ["agents"] });
  await waitFor(() =>
    expect(within(menuNode).getByRole("group", { name: "Codex" }).textContent).toContain("Needs sign-in"),
  );
  expect(screen.getByRole("menu")).toBe(menuNode);

  const run = client.state.runs.find((r) => r.chatId === "c1");
  if (!run) throw new Error("Missing run");
  run.state = "done";
  client.emit({ type: "changed", topics: ["runs"] });
  await waitFor(() => expect(screen.getByRole("menu")).toBe(menuNode));

  fireEvent.keyDown(menuNode, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" }));
  const reopened = await screen.findByRole("menu");
  fireEvent.click(within(reopened).getByRole("menuitemradio", { name: /Haiku 5\.5/ }));
  await waitFor(() =>
    expect(client.calls.filter((c) => c.operation === "chats.setAgent")).toEqual([
      {
        operation: "chats.setAgent",
        input: { chatId: "c1", agent: "claude-code", model: "claude-haiku-5-5" },
      },
    ]),
  );
  expect(screen.queryByRole("menu")).toBeNull();
});

test("TC-j31-37 Focus stays where the person put it", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  const button = await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" });
  fireEvent.click(button);

  const menu = await screen.findByRole("menu");
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  const sonnet = within(menu).getByRole("menuitemradio", { name: /Sonnet 5\.5/ });
  expect(document.activeElement).toBe(sonnet);

  const chat = client.state.chats.find((c) => c.chat.id === "c1");
  const codex = client.state.agents.find((a) => a.id === "codex");
  if (!chat || !codex) throw new Error("Missing fixture data");
  chat.messages.push({
    id: "focus-msg-1",
    seq: 99,
    at: "2026-11-20T03:11:00.000Z",
    role: "agent",
    kind: "reply",
    text: "Arrival one.",
    outside: false,
  });
  client.emit({ type: "changed", topics: ["chats"] });
  codex.state = "needs_login";
  client.emit({ type: "changed", topics: ["agents"] });

  expect(await screen.findByText("Arrival one.")).toBeTruthy();
  await waitFor(() =>
    expect(within(menu).getByRole("group", { name: "Codex" }).textContent).toContain("Needs sign-in"),
  );
  expect(document.activeElement).toBe(sonnet);

  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();

  const textbox = screen.getByRole("textbox");
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  chat.messages.push({
    id: "focus-msg-2",
    seq: 100,
    at: "2026-11-20T03:12:00.000Z",
    role: "agent",
    kind: "reply",
    text: "Arrival two.",
    outside: false,
  });
  client.emit({ type: "changed", topics: ["chats"] });
  codex.state = "ready";
  client.emit({ type: "changed", topics: ["agents"] });
  expect(await screen.findByText("Arrival two.")).toBeTruthy();
  expect(document.activeElement).toBe(textbox);
});

test("TC-j31-38 Opening the menu never clears an empty chat's start screen", async () => {
  const { client } = renderApp("#/chat/c-empty", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  expect(await screen.findByText("What should I do?")).toBeTruthy();
  expect(screen.getByText("I can run your flows, make a new flow, or improve one.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Make a new flow" })).toBeTruthy();

  const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(textbox, { target: { value: "keep my draft" } });

  const createsBefore = client.calls.filter((call) => call.operation === "chats.create").length;
  expect(createsBefore).toBe(0);

  fireEvent.click(await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" }));
  const menu = await screen.findByRole("menu");
  expect(screen.getByText("What should I do?")).toBeTruthy();
  expect(screen.getByText("I can run your flows, make a new flow, or improve one.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Make a new flow" })).toBeTruthy();
  expect(textbox.value).toBe("keep my draft");

  fireEvent.keyDown(menu, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByText("What should I do?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Make a new flow" })).toBeTruthy();
  expect(textbox.value).toBe("keep my draft");

  fireEvent.click(screen.getByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" }));
  const reopened = await screen.findByRole("menu");
  fireEvent.click(within(reopened).getByRole("menuitemradio", { name: /Opus 5\.5/ }));
  expect(await screen.findByRole("button", { name: "Claude Code · Opus 5.5, Ready" })).toBeTruthy();

  expect(screen.getByText("What should I do?")).toBeTruthy();
  expect(screen.getByText("I can run your flows, make a new flow, or improve one.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Make a new flow" })).toBeTruthy();
  expect(textbox.value).toBe("keep my draft");
  expect(client.calls.filter((call) => call.operation === "chats.create")).toHaveLength(0);
});

test.each([320, 375, 480, 768, 1024, 1440])(
  "TC-j31-39 The menu stays inside the window at every width (%i px)",
  async (width) => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: width,
    });
    stubMatchMedia(width);

    renderApp("#/chat/c1", {
      scenario: "story-v2",
      setup: makeAllReady,
    });

    const button = await screen.findByRole("button", { name: /Claude Code · Sonnet 5\.5, Ready/ });
    const buttonWidth = Math.min(180, width - 32);
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue({
      left: width - 16 - buttonWidth,
      right: width - 16,
      top: 500,
      bottom: 536,
      width: buttonWidth,
      height: 36,
      x: width - 16 - buttonWidth,
      y: 500,
      toJSON: () => ({}),
    });

    fireEvent.click(button);
    const menu = await screen.findByRole("menu");
    const left = Number(menu.getAttribute("data-left"));
    const right = Number(menu.getAttribute("data-right"));
    const menuWidth = Number(menu.getAttribute("data-width"));
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(width);
    expect(menuWidth).toBeLessThanOrEqual(width - 32);
    expect(menu.getAttribute("data-placement")).toBe("above");

    const computed = computeMenuPlacement(button.getBoundingClientRect(), width, window.innerHeight);
    expect(computed.left).toBe(left);
    expect(computed.right).toBe(right);
    expect(computed.width).toBe(menuWidth);

    const items = within(menu).getAllByRole("menuitemradio");
    expect(items).toHaveLength(6);
    for (const item of items) {
      expect(menu.contains(item)).toBe(true);
    }
  },
);

test("TC-j31-40 The chosen model shows a check icon and its name; Default is a small tag", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup: makeAllReady,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" }));

  const menu = await screen.findByRole("menu");
  const sonnet = within(menu).getByRole("menuitemradio", { name: /Sonnet 5\.5/ });
  const opus = within(menu).getByRole("menuitemradio", { name: /Opus 5\.5/ });

  expect(sonnet.getAttribute("aria-checked")).toBe("true");
  expect(sonnet.textContent).toContain("Sonnet 5.5");
  const checkIcon = sonnet.querySelector('[data-icon="check"][aria-hidden="true"]');
  expect(checkIcon).toBeTruthy();
  const defaultTag = sonnet.querySelector('[data-tag="default"]');
  expect(defaultTag?.textContent).toBe("Default");
  expect(opus.querySelector('[data-icon="check"]')).toBeNull();

  fireEvent.click(opus);
  const updatedButton = await screen.findByRole("button", { name: "Claude Code · Opus 5.5, Ready" });
  fireEvent.click(updatedButton);

  const reopened = await screen.findByRole("menu");
  const opusAfter = within(reopened).getByRole("menuitemradio", { name: /Opus 5\.5/ });
  const sonnetAfter = within(reopened).getByRole("menuitemradio", { name: /Sonnet 5\.5/ });
  expect(opusAfter.querySelector('[data-icon="check"][aria-hidden="true"]')).toBeTruthy();
  expect(sonnetAfter.querySelector('[data-icon="check"]')).toBeNull();
  expect(sonnetAfter.querySelector('[data-tag="default"]')?.textContent).toBe("Default");
});

test("ModelPicker renders button and menu group statuses in both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const codex = client.state.agents.find((agent) => agent.id === "codex");
        if (codex) codex.chats = true;
      },
    },
    async ({ language }) => {
      const button = await screen.findByRole("button", {
        name: `Claude Code · Sonnet 5.5, ${t("agentState.ready", {}, language)}`,
      });
      fireEvent.click(button);
      const menu = await screen.findByRole("menu");
      expect(within(menu).getByRole("group", { name: "Claude Code" }).textContent).toContain(
        t("agentState.ready", {}, language),
      );
      expect(within(menu).getByRole("group", { name: "Codex" }).textContent).toContain(
        t("agentState.not_installed", {}, language),
      );
    },
  );
});

test("B-22.T23 Codex is shown as runs flows only in the chat picker", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      makeAllReady(client);
      const codex = client.state.agents.find((agent) => agent.id === "codex");
      if (codex) codex.chats = false;
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Claude Code · Sonnet 5.5, Ready" }));
  const group = within(await screen.findByRole("menu")).getByRole("group", { name: "Codex" });
  expect(group.textContent).toContain("Runs flows only");
  expect(group.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  expect(within(group).queryAllByRole("menuitemradio")).toHaveLength(0);
});

test("B-22.T23 chat explains that Claude Code chats while Codex runs flows", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      makeAllReady(client);
      const chat = client.state.chats.find((entry) => entry.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "fallback",
        seq: 99,
        role: "flowdriven",
        kind: "note",
        at: "2026-11-23T00:00:00Z",
        outside: false,
        line: {
          key: "chat.mainAgentNotReady",
          params: { main: "codex", agent: "claude-code", reason: "flows_only" },
        },
      });
    },
  });
  expect(await screen.findByText("Chats use Claude Code. Codex runs your flows.")).toBeTruthy();
});

test("B-22.T23 chat explains when no agent can chat", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const claude = client.state.agents.find((agent) => agent.id === "claude-code");
      const codex = client.state.agents.find((agent) => agent.id === "codex");
      if (!claude || !codex) throw new Error("Missing agent");
      claude.state = "not_installed";
      codex.state = "ready";
      client.state.settings.mainAgent = { agent: "codex", model: "gpt-6.1-sol" };
    },
  });
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "Hello" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(
    await screen.findByText(
      "Chats need an AI agent that can chat without tools, such as Claude Code. Codex can still run flows.",
    ),
  ).toBeTruthy();
  expect(client.calls.filter((call) => call.operation === "chats.send")).toEqual([]);
});
