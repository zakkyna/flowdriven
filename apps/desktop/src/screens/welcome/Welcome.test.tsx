import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

afterEach(cleanup);

test("TC-j01-03 Welcome shows one card per catalog agent without consent dialog", async () => {
  const { client } = renderApp("#/welcome", { scenario: "first_launch" });
  const claude = await screen.findByRole("article", { name: "Claude Code" });
  expect(screen.getAllByRole("article")).toHaveLength(2);
  expect(within(claude).getByText("Anthropic")).toBeTruthy();
  expect(within(claude).getByText("Sign in with your Claude account")).toBeTruthy();
  expect(within(claude).getByText("Check the terms")).toBeTruthy();
  expect(within(claude).getByRole("button", { name: "Set up Claude Code" })).toBeTruthy();
  expect(within(claude).getByRole("link", { name: "Install it yourself" })).toBeTruthy();
  const codex = screen.getByRole("article", { name: "Codex" });
  expect(within(codex).getByText("OpenAI")).toBeTruthy();
  expect(within(codex).getByText("Sign in with your ChatGPT account")).toBeTruthy();
  expect(within(codex).getByText("Supported")).toBeTruthy();
  expect(screen.getByText("Get started")).toBeTruthy();
  expect(
    screen.getByText(
      "FlowDriven runs your flows on the AI agents on this Mac. Choose one to set up. This also gives FlowDriven permission to run your AI agents, now and later. You can change that in Settings.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Already installed one? Scan again" })).toBeTruthy();
  fireEvent.click(within(claude).getByRole("button", { name: "Set up Claude Code" }));
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "agents.setUp")).toEqual([
      { operation: "agents.setUp", input: { agentId: "claude-code" } },
    ]),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.calls.some((call) => call.operation === "harnesses.setConsent")).toBe(false);
});

test("TC-j01-04 Welcome no-agent sentence follows detection", async () => {
  const view = renderApp("#/welcome", { scenario: "first_launch" });
  expect(
    await screen.findByText(
      "FlowDriven runs your repeated work on an AI agent you already have. We did not find one on this Mac yet.",
    ),
  ).toBeTruthy();
  view.client.state.agents[0]!.state = "ready";
  view.client.emit({ type: "changed", topics: ["agents"] });
  await waitFor(() => expect(screen.queryByText(/We did not find one/)).toBeNull());
  expect(screen.getByText(/FlowDriven runs your repeated work on an AI agent you already have/)).toBeTruthy();
  expect(screen.getByText("Ready")).toBeTruthy();
});

test("TC-j01-13 Start chatting saves the selected default before creating a chat", async () => {
  const { client } = renderApp("#/welcome", {
    scenario: "first_launch",
    permission: "on",
    settings: { mainAgent: null },
    agents: [{ ...clientAgent("claude-code", "Claude Code", "ready", "sonnet-5.5", "Sonnet 5.5") }],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Start chatting" }));
  await waitFor(() => expect(window.location.hash).toBe("#/chat/c1"));
  const writes = client.calls.filter((call) => ["settings.update", "chats.create"].includes(call.operation));
  expect(writes.slice(0, 2)).toEqual([
    {
      operation: "settings.update",
      input: { patch: { mainAgent: { agent: "claude-code", model: "sonnet-5.5" } } },
    },
    { operation: "chats.create", input: {} },
  ]);
  expect(writes.findIndex((call) => call.operation === "settings.update")).toBeLessThan(
    writes.findIndex((call) => call.operation === "chats.create"),
  );
});

test("TC-j01-14 Start chatting keeps an existing main agent", async () => {
  const { client } = renderApp("#/welcome", {
    scenario: "first_launch",
    permission: "on",
    settings: { mainAgent: { agent: "codex", model: "gpt-6.1-sol" } },
    agents: [clientAgent("claude-code", "Claude Code", "ready", "sonnet-5.5", "Sonnet 5.5")],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Start chatting" }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/chat\//));
  expect(client.calls.some((call) => call.operation === "settings.update")).toBe(false);
  expect(client.calls.filter((call) => call.operation === "chats.create")).toHaveLength(1);
});

test("TC-j01-15 Ready screen replaces the cards", async () => {
  const { client } = renderApp("#/welcome", {
    scenario: "first_launch",
    permission: "on",
    agents: [clientAgent("claude-code", "Claude Code", "ready", "sonnet-5.5", "Sonnet 5.5")],
  });
  expect(await screen.findByText("You're ready")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.getByRole("button", { name: "Start chatting" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Start chatting" }));
  await waitFor(() => expect(window.location.hash).toBe("#/chat/c1"));
  expect(client.calls.some((call) => call.operation === "chats.create")).toBe(true);
});

test("TC-j01-29 Welcome language options switch words and save the choice", async () => {
  await renderAppBoth(
    "#/welcome",
    {
      scenario: "first_launch",
      permission: "on",
      agents: [clientAgent("claude-code", "Claude Code", "ready", "sonnet-5.5", "Sonnet 5.5")],
    },
    async ({ language, client }) => {
      expect(screen.getByRole("heading", { level: 1, name: t("welcome.title", {}, language) })).toBeTruthy();
      expect(
        await screen.findByRole("button", { name: t("welcome.startChatting", {}, language) }),
      ).toBeTruthy();
      expect(screen.getByText(t("welcome.ready", {}, language))).toBeTruthy();
      expect(screen.getByRole("radio", { name: "English" })).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Bahasa Indonesia" })).toBeTruthy();
      if (language === "en") {
        fireEvent.click(screen.getByRole("radio", { name: "Bahasa Indonesia" }));
        await waitFor(() =>
          expect(client.calls).toContainEqual({
            operation: "settings.update",
            input: { patch: { language: "id" } },
          }),
        );
        expect(screen.getByRole("heading", { level: 1, name: t("welcome.title", {}, "id") })).toBeTruthy();
        expect(screen.getByText("Anda siap")).toBeTruthy();
        expect(document.documentElement.lang).toBe("id");
      }
    },
  );
});

function clientAgent(id: string, name: string, state: "ready", model: string, modelName: string) {
  return {
    id,
    name,
    maker: id === "codex" ? "OpenAI" : "Anthropic",
    state,
    accountLine: { key: id === "codex" ? "agents.accountCodex" : "agents.accountClaude", params: {} },
    risk: "gray" as const,
    riskNote: { key: id === "codex" ? "agents.riskOfficial" : "agents.riskGray", params: {} },
    canSetUp: true,
    billing: "unknown" as const,
    defaultModel: model,
    models: [{ id: model, name: modelName, note: "allRound" as const, isDefault: true }],
    capability: { tier: "label_only" as const, accountTools: false },
  };
}
