import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "../test/render";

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
    settings: { agentPermission: "on", mainAgent: { agent: "claude-code", model: "sonnet-5.5" } },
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
