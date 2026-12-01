import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "../../test/render";

test.each([
  ["id", "en", "Isi form di atas, lalu pilih Start."],
  ["en", "id", "Please fill in the form above, then choose Mulai."],
  ["en", "en", "Please fill in the form above, then choose Start."],
  ["id", "id", "Isi form di atas, lalu pilih Mulai."],
])("TC-j30-12 chat %s app %s", async (chatLanguage, language, expected) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language,
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.chat.language = chatLanguage;
      chat.messages.push({
        id: "line-test",
        seq: 2,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.fillInForm" },
        language: chatLanguage,
        outside: false,
      });
    },
  });
  expect(await screen.findByText(expected)).toBeTruthy();
});

test("TC-j30-33 signed-out line follows app language while chat stays English", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    language: "id",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "signed-out",
        seq: 2,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.agentSignedOut", params: { agent: "Claude Code" } },
        language: "en",
        outside: false,
      });
    },
  });
  expect(await screen.findByText("Claude Code perlu login.")).toBeTruthy();
  expect(client.state.chats.find((item) => item.chat.id === "c1")?.chat.language).toBe("en");
});
