import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp } from "../../test/render";

test.each([
  [true, true],
  [undefined, false],
])("B-01.T25 used note outside mark %s renders tag %s", async (mark, tagged) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "used-note",
        seq: 2,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: {
          key: "report.usedNote",
          params: { text: "Check the invoice" },
          ...(mark ? { outside: true as const } : {}),
        },
        language: "en",
        outside: false,
      });
    },
  });
  await screen.findByText(/Check the invoice/);
  expect(document.querySelector('[data-outside-tag="true"]') !== null).toBe(tagged);
});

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

test.each([
  ["en", "Starting Fill timesheet: 2h, Example Corp."],
  ["id", "Memulai Fill timesheet: 2 jam, Example Corp."],
])("TC-INP-27 Starting line values in %s preserve outside mark", async (language, expected) => {
  const { container } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    language,
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "starting-values",
        seq: 5,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.starting", params: { flow: "Fill timesheet" } },
        language,
        outside: true,
        values: [
          { inputId: "duration", label: "Duration", value: { type: "duration", value: 120 } },
          { inputId: "customer", label: "Customer", value: { type: "text", value: "Example Corp" } },
        ],
      });
    },
  });
  expect(await screen.findByText(expected)).toBeTruthy();
  expect(container.querySelector('[data-outside-tag="true"]')).toBeTruthy();
});

test.each([
  ["en", "today", "3h 15m"],
  ["id", "hari ini", "3 jam 15 menit"],
])(
  "TC-INP-27 form and starting line share date and duration words in %s",
  async (language, today, duration) => {
    renderApp("#/chat/c1", {
      scenario: "story-v2",
      language,
      zone: "UTC",
      now: () => Date.parse("2026-11-20T12:00:00Z"),
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("missing chat");
        chat.messages.push({
          id: "form-values",
          seq: 6,
          at: "2026-11-20T12:00:00Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "form",
            state: "open",
            flowId: "fill",
            name: "Fill",
            questionId: "q",
            fields: [
              { inputId: "date", label: "Date", type: "date", required: true, value: "2026-11-20" },
              { inputId: "duration", label: "Duration", type: "duration", required: true, value: "3h 15m" },
            ],
          },
        });
      },
    });
    expect(((await screen.findByLabelText("Date")) as HTMLInputElement).value).toBe(today);
    expect((screen.getByLabelText("Duration") as HTMLInputElement).value).toBe(duration);
  },
);

test.each([
  ["en", "Saved. It runs every Friday at 17:00. Run it now?"],
  ["id", "Tersimpan. Berjalan setiap Jumat jam 17:00. Jalankan sekarang?"],
])(
  "B-17.T7 chat.flowSaved reads schedule from run_offer card on same message in %s",
  async (language, expected) => {
    renderApp("#/chat/c1", {
      scenario: "story-v2",
      language,
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("missing chat");
        chat.chat.language = language;
        chat.messages.push({
          id: "flow-saved-line",
          seq: 7,
          at: "2026-11-20T12:00:00Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          line: { key: "chat.flowSaved" },
          language,
          card: {
            type: "run_offer",
            state: "open",
            flowId: "example.invoice-collector",
            name: "Invoice collector",
            schedule: {
              type: "weekly",
              day: "fri",
              time: "17:00",
              whenItsTime: "last",
              needsAnswers: false,
              canUseLast: false,
            },
          },
        });
      },
    });
    expect(await screen.findByText(expected)).toBeTruthy();
  },
);

test.each(["en", "id"])(
  "B-17.T7 chat.flowReady, chat.draftReplaced, and chat.saveFirst in %s",
  async (language) => {
    renderApp("#/chat/c1", {
      scenario: "story-v2",
      language,
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("missing chat");
        chat.chat.language = language;
        chat.messages.push(
          {
            id: "flow-ready-line",
            seq: 7,
            at: "2026-11-20T12:00:00Z",
            role: "flowdriven",
            kind: "line",
            outside: false,
            line: { key: "chat.flowReady", params: { flow: "Check timesheet" } },
            language,
          },
          {
            id: "draft-replaced-line",
            seq: 8,
            at: "2026-11-20T12:00:01Z",
            role: "flowdriven",
            kind: "line",
            outside: false,
            line: { key: "chat.draftReplaced" },
            language,
          },
          {
            id: "save-first-line",
            seq: 9,
            at: "2026-11-20T12:00:02Z",
            role: "flowdriven",
            kind: "line",
            outside: false,
            line: { key: "chat.saveFirst", params: { flow: "Invoice collector" } },
            language,
          },
        );
      },
    });
    expect(await screen.findByText(t("chat.flowReady", { flow: "Check timesheet" }, language))).toBeTruthy();
    expect(screen.getByText(t("chat.draftReplaced", {}, language))).toBeTruthy();
    expect(screen.getByText(t("chat.saveFirst", { flow: "Invoice collector" }, language))).toBeTruthy();
  },
);

test.each([
  ["en", "Check timesheet is ready. Run it now with Bakery Sari, Short?"],
  ["id", "Check timesheet siap. Jalankan sekarang dengan Bakery Sari, Short?"],
])("R-23 chat.flowReady renders typed values in %s", async (language, expected) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language,
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "r23-flow-ready-values",
        seq: 10,
        at: "2026-11-20T12:00:03Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        line: { key: "chat.flowReady", params: { flow: "Check timesheet" } },
        card: {
          type: "run_offer",
          state: "open",
          flowId: "example.check-timesheet",
          name: "Check timesheet",
          schedule: { type: "manual", whenItsTime: "ask", needsAnswers: true, canUseLast: false },
        },
        values: [
          { inputId: "client", label: "Client", value: { type: "text", value: "Bakery Sari" } },
          { inputId: "report", label: "Report type", value: { type: "text", value: "Short" } },
        ],
        language,
      });
    },
  });
  expect(await screen.findByText(expected)).toBeTruthy();
});

test.each([
  ["en", "Done. Fill timesheet runs every weekday at 09:00."],
  ["id", "Selesai. Fill timesheet berjalan setiap hari kerja jam 09:00."],
])("TC-j23-12 schedule result renders in %s", async (language, expected) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language,
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "schedule-done",
        seq: 2,
        at: "2026-11-20T02:30:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: {
          key: "chat.scheduleDone",
          params: { flow: "Fill timesheet", type: "weekdays", time: "09:00" },
        },
        language,
        outside: false,
      });
    },
  });
  expect(await screen.findByText(expected)).toBeTruthy();
});

test.each([
  ["hidden_characters", "it has hidden characters"],
  ["invalid_skill_file", "SKILL.md is not valid"],
  ["too_long", "it is too long"],
  ["too_large", "a file in it is too big"],
])("B-15.T4 skill unreadable reason %s", async (reason, words) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language: "en",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "skill-reason",
        seq: 99,
        at: "2026-11-20T12:00:00.000Z",
        role: "flowdriven",
        kind: "line",
        outside: false,
        language: "en",
        line: { key: "chat.skillUnreadable", params: { reason } },
      });
    },
  });
  expect(await screen.findByText(`I could not read this skill: ${words}. Nothing was changed.`)).toBeTruthy();
});
