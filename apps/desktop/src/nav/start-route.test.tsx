import { RunnerError } from "@flowdriven/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { renderApp } from "../test/render";

afterEach(cleanup);

test("TC-j01-01 opens welcome while permission is unset", async () => {
  const { client } = renderApp("", { scenario: "first_launch" });
  await waitFor(() => expect(window.location.hash).toBe("#/welcome"));
  expect(await screen.findByRole("heading", { level: 1, name: "Welcome to FlowDriven" })).toBeTruthy();
  expect(client.calls.map((call) => call.operation)).toContain("runner.info");
  expect(client.calls.map((call) => call.operation)).toContain("settings.get");
  expect(client.calls.map((call) => call.operation)).toContain("agents.list");
  expect(client.calls.map((call) => call.operation)).not.toContain("chats.create");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

test("TC-j01-02 requires both permission and main agent before opening chat", async () => {
  const view = renderApp("#/chat", {
    scenario: "first_launch",
    settings: { agentPermission: "on", mainAgent: null },
  });
  await waitFor(() => expect(window.location.hash).toBe("#/welcome"));
  view.unmount();
  const next = renderApp("", {
    scenario: "first_launch",
    settings: { agentPermission: "on", mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
  });
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/chat\//));
  expect(next.client.calls.filter((call) => call.operation === "chats.create")).toHaveLength(1);
});

test("TC-j01-02 reuses the newest chat and leaves explicit routes alone", async () => {
  const view = renderApp("#/chat", { scenario: "story-v2" });
  const newest = [...view.client.state.chats].sort((a, b) =>
    b.chat.updatedAt.localeCompare(a.chat.updatedAt),
  )[0];
  await waitFor(() => expect(window.location.hash).toBe(`#/chat/${newest?.chat.id}`));
  expect(view.client.calls.some((call) => call.operation === "chats.create")).toBe(false);
  view.unmount();
  const welcome = renderApp("#/welcome", { scenario: "story-v2" });
  await screen.findByRole("heading", { name: "Welcome to FlowDriven" });
  expect(window.location.hash).toBe("#/welcome");
  expect(welcome.client.calls.some((call) => call.operation === "chats.create")).toBe(false);
});

test("B-21.T7(a) rejected settings.get keeps hash, shows error and rail, navigates to settings, and retries", async () => {
  let failSettings = true;
  const view = renderApp("", {
    scenario: "first_launch",
    setup(client) {
      const baseCall = client.call.bind(client);
      client.call = (async (operation, input) => {
        if (operation === "settings.get" && failSettings) {
          throw new RunnerError("unavailable", "Could not load settings.");
        }
        return baseCall(operation, input);
      }) as typeof client.call;
    },
  });
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe("Could not load settings.");
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("navigation", { name: "Main menu" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  expect(window.location.hash).toBe("#/settings");
  view.unmount();

  const second = renderApp("", {
    scenario: "first_launch",
    setup(client) {
      const baseCall = client.call.bind(client);
      client.call = (async (operation, input) => {
        if (operation === "settings.get" && failSettings) {
          throw new RunnerError("unavailable", "Could not load settings.");
        }
        return baseCall(operation, input);
      }) as typeof client.call;
    },
  });
  expect(await screen.findByRole("alert")).toBeTruthy();
  failSettings = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(window.location.hash).toBe("#/welcome"));
  second.unmount();
});

test("B-21.T7(a) rejected chats.list and chats.create keep hash, show error and rail, and retry once on changed", async () => {
  let failList = true;
  let failCreate = true;
  let createAttempts = 0;
  const view = renderApp("", {
    scenario: "first_launch",
    settings: { agentPermission: "on", mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" } },
    setup(client) {
      const baseCall = client.call.bind(client);
      client.call = (async (operation, input) => {
        if (operation === "chats.list" && failList) {
          throw new RunnerError("unavailable", "Could not load chats.");
        }
        if (operation === "chats.create") {
          createAttempts += 1;
          if (failCreate) {
            throw new RunnerError("unavailable", "Could not create chat.");
          }
        }
        return baseCall(operation, input);
      }) as typeof client.call;
    },
  });
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load chats.");
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("navigation", { name: "Main menu" })).toBeTruthy();
  failList = false;
  view.client.emit({ type: "changed", topics: ["chats"] });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Could not create chat."));
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("navigation", { name: "Main menu" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  failCreate = false;
  view.client.emit({ type: "changed", topics: ["chats"] });
  view.client.emit({ type: "changed", topics: ["chats"] });
  await waitFor(() => expect(window.location.hash).toBe("#/chat/c1"));
  expect(view.client.state.chats).toHaveLength(1);
  expect(createAttempts).toBe(2);
  expect(view.client.calls.filter((call) => call.operation === "chats.create")).toHaveLength(1);
});

test("B-21.T8(a) TC-j01-01 retries one pending start after changed", async () => {
  let rejectFirst: (error: Error) => void = () => {};
  let attempts = 0;
  let releaseSecond: () => void = () => {};
  const view = renderApp("", {
    scenario: "first_launch",
    language: "en",
    setup(client) {
      const baseCall = client.call.bind(client);
      client.call = (async (operation, input) => {
        if (operation === "settings.get" && ++attempts === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirst = reject;
          });
        }
        if (operation === "settings.get" && attempts === 2) {
          await new Promise<void>((resolve) => {
            releaseSecond = resolve;
          });
        }
        return baseCall(operation, input);
      }) as typeof client.call;
    },
  });
  await waitFor(() => expect(attempts).toBe(1));
  view.client.emit({ type: "changed", topics: ["settings"] });
  rejectFirst(new RunnerError("unavailable", "First failure"));
  await waitFor(() => expect(attempts).toBe(2));
  expect(attempts).toBe(2);
  releaseSecond();
  await waitFor(() => expect(window.location.hash).toBe("#/welcome"));
});

test("B-21.T8(a) TC-j01-01 stops after two pending failures with an event each", async () => {
  const rejects: ((error: Error) => void)[] = [];
  let attempts = 0;
  const view = renderApp("", {
    scenario: "first_launch",
    language: "en",
    setup(client) {
      const baseCall = client.call.bind(client);
      client.call = (async (operation, input) => {
        if (operation === "settings.get") {
          attempts += 1;
          return new Promise((_resolve, reject) => {
            rejects.push(reject);
          });
        }
        return baseCall(operation, input);
      }) as typeof client.call;
    },
  });
  await waitFor(() => expect(attempts).toBe(1));
  view.client.emit({ type: "changed", topics: ["settings"] });
  rejects[0]?.(new RunnerError("unavailable", "First failure"));
  await waitFor(() => expect(attempts).toBe(2));
  view.client.emit({ type: "changed", topics: ["settings"] });
  rejects[1]?.(new RunnerError("unavailable", "Second failure"));
  expect((await screen.findByRole("alert")).textContent).toBe("Second failure");
  expect(attempts).toBe(2);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});
