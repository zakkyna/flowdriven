import type { CardView, DraftView } from "@flowdriven/contracts";
import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

const NOW = "2026-11-20T03:00:00.000Z";

function invoiceDraft(overrides: Partial<DraftView> = {}): DraftView {
  return {
    id: "draft-invoice",
    kind: "new_flow",
    state: "drafted",
    name: "Invoice collector",
    nameAdjusted: false,
    steps: [
      { title: "Find invoice emails from the last 7 days", asksFirst: false },
      { title: "Add each invoice to the spreadsheet", asksFirst: false },
      { title: "Tell you what was added", asksFirst: false },
    ],
    inputs: [],
    result: "chat",
    schedule: {
      type: "weekly",
      day: "fri",
      time: "17:00",
      whenItsTime: "last",
      needsAnswers: false,
      canUseLast: false,
    },
    lists: {
      onItsOwn: [
        {
          id: "read-email",
          sentence: "Reads your email for invoices",
          effect: "read",
          fixedPlace: false,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
        {
          id: "save-sheet",
          sentence: "Saves the spreadsheet in cloud storage, Invoices folder",
          effect: "change",
          place: { kind: "folder", value: "cloud-storage:Invoices", label: "Invoices folder" },
          fixedPlace: true,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
      ],
      asksFirst: [
        {
          id: "mail-summary",
          sentence: "Emails you a summary",
          effect: "send",
          place: { kind: "address", value: "me@example.test", label: "your email" },
          fixedPlace: true,
          alwaysAsks: true,
          declared: "asks_first",
          list: "asks_first",
        },
      ],
      never: [
        {
          id: "never-post",
          sentence: "",
          effect: "post",
          fixedPlace: false,
          alwaysAsks: true,
          declared: "not_allowed",
          list: "never",
        },
        {
          id: "never-pay",
          sentence: "",
          effect: "pay",
          fixedPlace: false,
          alwaysAsks: true,
          declared: "not_allowed",
          list: "never",
        },
        {
          id: "never-delete",
          sentence: "",
          effect: "delete",
          fixedPlace: false,
          alwaysAsks: true,
          declared: "not_allowed",
          list: "never",
        },
        {
          id: "never-merge",
          sentence: "",
          effect: "merge",
          fixedPlace: false,
          alwaysAsks: true,
          declared: "not_allowed",
          list: "never",
        },
      ],
    },
    outside: false,
    assumptions: [],
    ...overrides,
  };
}

function skillDraft(overrides: Partial<DraftView> = {}): DraftView {
  return {
    id: "draft-check-timesheet",
    kind: "new_flow",
    state: "drafted",
    name: "Check timesheet",
    nameAdjusted: false,
    madeFromSkill: { skillId: "timesheet-skill", name: "timesheet-skill" },
    steps: [
      { title: "Get your entries from the timesheet", asksFirst: false },
      { title: "Leave out weekends and public holidays", asksFirst: false },
      { title: "Find workdays with no hours", asksFirst: false },
      { title: "Tell you in the chat", asksFirst: false },
    ],
    inputs: [
      {
        id: "days",
        label: "Days to look back",
        type: "number",
        required: false,
        default: { kind: "value", value: "30" },
        remember: false,
        line: "default",
      },
    ],
    result: "chat",
    schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
    lists: {
      onItsOwn: [
        {
          id: "read-entries",
          sentence: "Reads your timesheet",
          effect: "read",
          fixedPlace: false,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
      ],
      asksFirst: [],
      never: [
        {
          id: "no-write",
          sentence: "Creates or changes entries",
          effect: "change",
          fixedPlace: false,
          alwaysAsks: false,
          declared: "not_allowed",
          list: "never",
        },
      ],
    },
    outside: false,
    assumptions: [],
    ...overrides,
  };
}

function seedDraftChat(
  client: FixtureRunnerClient,
  chatId: string,
  draft: DraftView,
  cardState: CardView["state"] = "open",
  messageId = "msg-draft-1",
) {
  client.state.chats.push({
    chat: {
      id: chatId,
      title: draft.name,
      updatedAt: NOW,
      from: "person",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      language: "en",
      waiting: false,
    },
    messages: [
      {
        id: messageId,
        seq: 0,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: draft.outside,
        card: {
          type: "draft",
          state: cardState,
          ...(cardState === "answered" ? { answer: { action: "save_flow" as const, at: NOW } } : {}),
          draft,
        },
      },
    ],
    more: false,
    turn: { state: "idle", queued: 0 },
    composerText: "",
  });
}

test("R-8 the draft offers Codex permission for the full folder before Save", async () => {
  const { client } = renderApp("#/chat/codex-draft", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(client, "codex-draft", invoiceDraft());
      const message = client.state.chats.at(-1)?.messages[0];
      if (!message) throw new Error("Missing draft");
      message.chips = [
        {
          kind: "suggestion",
          index: 0,
          label: { key: "chat.codexAllowWrite", params: { place: "~/fd-try/out" } },
        },
      ];
    },
  });
  const card = (await screen.findByRole("heading", { name: "Invoice collector", level: 3 })).closest(
    "article",
  );
  if (!card) throw new Error("Missing card");
  expect(
    within(card).getByText(
      "Codex can't stop to ask before it writes or runs a command. To run this flow on Codex, allow the action below. This rule applies whichever agent runs the flow.",
    ),
  ).toBeTruthy();
  const allow = within(card).getByRole("button", {
    name: "Let this flow write in ~/fd-try/out on its own",
  });
  const save = within(card).getByRole("button", { name: "Save flow" });
  expect(allow.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(allow);
  expect(client.calls.find((call) => call.operation === "chats.act")?.input).toEqual({
    chatId: "codex-draft",
    messageId: "msg-draft-1",
    action: "suggestion",
    values: { chip: 0 },
  });
});

test("TC-j22-07 B-13.T22 draft card is readable and shows saved and replaced states", async () => {
  renderApp("#/chat/chat-make-1", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(client, "chat-make-1", invoiceDraft());
    },
  });

  const heading = await screen.findByRole("heading", { level: 3, name: "Invoice collector" });
  const card = heading.closest("article");
  expect(card).not.toBeNull();
  if (!card) return;

  expect(within(card).getByRole("heading", { name: "What it does" })).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "What it needs" })).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "Does on its own" })).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "Asks you first" })).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "Never does" })).toBeTruthy();

  const stepsList = within(card).getByRole("heading", { name: "What it does" }).nextElementSibling;
  expect(stepsList?.tagName).toBe("OL");
  expect(
    within(stepsList as HTMLElement)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Find invoice emails from the last 7 days",
    "Add each invoice to the spreadsheet",
    "Tell you what was added",
  ]);

  expect(within(card).getByText("Nothing. It runs without asking you.")).toBeTruthy();
  expect(within(card).getByText("Shows the answer in the chat")).toBeTruthy();
  expect(within(card).getByText("Runs: Every Friday at 17:00")).toBeTruthy();

  const onOwnSection = within(card).getByRole("heading", { name: "Does on its own" }).closest("section");
  expect(onOwnSection).not.toBeNull();
  if (onOwnSection) {
    expect(within(onOwnSection).getByText("Reads your email for invoices")).toBeTruthy();
    expect(
      within(onOwnSection).getByText("Saves the spreadsheet in cloud storage, Invoices folder"),
    ).toBeTruthy();
    expect(within(onOwnSection).getByText("cloud-storage:Invoices")).toBeTruthy();
  }

  const asksSection = within(card).getByRole("heading", { name: "Asks you first" }).closest("section");
  expect(asksSection).not.toBeNull();
  if (asksSection) {
    expect(within(asksSection).getByText("Emails you a summary")).toBeTruthy();
  }

  const neverSection = within(card).getByRole("heading", { name: "Never does" }).closest("section");
  expect(neverSection).not.toBeNull();
  if (neverSection) {
    expect(
      within(neverSection)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Posts in public", "Pays for anything", "Deletes anything", "Merges code"]);
  }

  expect((within(card).getByRole("button", { name: "Save flow" }) as HTMLButtonElement).disabled).toBe(false);
  expect((within(card).getByRole("button", { name: "Change something" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("TC-j22-07 saved, replaced, suffixed name, and outside draft states", async () => {
  renderApp("#/chat/chat-make-states", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "chat-make-states",
        invoiceDraft({ id: "d-saved", state: "saved", name: "Invoice collector 2", nameAdjusted: true }),
        "answered",
        "msg-saved",
      );
      const chat = client.state.chats.find((c) => c.chat.id === "chat-make-states");
      if (!chat) throw new Error("missing chat");
      chat.messages.push({
        id: "msg-replaced",
        seq: 1,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: true,
        card: {
          type: "draft",
          state: "replaced",
          draft: invoiceDraft({ id: "d-replaced", state: "replaced", outside: true }),
        },
      });
    },
  });

  const savedHeading = await screen.findByRole("heading", { level: 3, name: "Invoice collector 2" });
  const savedCard = savedHeading.closest("article");
  expect(savedCard).not.toBeNull();
  if (savedCard) {
    expect(within(savedCard).getByText("Save flow").closest('[data-tone="ok"]')).not.toBeNull();
    expect(within(savedCard).queryByRole("button", { name: "Save flow" })).toBeNull();
    expect(within(savedCard).queryByRole("button", { name: "Change something" })).toBeNull();
  }

  const replacedHeading = screen.getByRole("heading", { level: 3, name: "Invoice collector" });
  const replacedCard = replacedHeading.closest("article");
  expect(replacedCard).not.toBeNull();
  if (replacedCard) {
    expect(within(replacedCard).getByText("Replaced by a newer draft")).toBeTruthy();
    expect(replacedCard.querySelector('[data-outside-tag="true"]')).not.toBeNull();
    expect(within(replacedCard).getByText("Includes text from an email or web page")).toBeTruthy();
    expect(within(replacedCard).queryByRole("button", { name: "Save flow" })).toBeNull();
    expect(within(replacedCard).queryByRole("button", { name: "Change something" })).toBeNull();
  }
});

test("TC-j22-05 TC-j22-06 draft card renders report result, manual schedule, inputs, never order, and no move buttons", async () => {
  renderApp("#/chat/chat-make-words", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "chat-make-words",
        invoiceDraft({
          result: "report",
          schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
          inputs: [
            {
              id: "month",
              label: "Month",
              type: "text",
              required: true,
              remember: false,
              line: "asks",
            },
          ],
          lists: {
            onItsOwn: [],
            asksFirst: [
              {
                id: "mail-summary",
                sentence: "Emails you a summary",
                effect: "send",
                fixedPlace: true,
                alwaysAsks: true,
                declared: "asks_first",
                list: "asks_first",
              },
            ],
            never: [
              {
                id: "never-merge",
                sentence: "",
                effect: "merge",
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed",
                list: "never",
              },
              {
                id: "never-send",
                sentence: "",
                effect: "send",
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed",
                list: "never",
              },
              {
                id: "never-delete",
                sentence: "",
                effect: "delete",
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed",
                list: "never",
              },
              {
                id: "never-post",
                sentence: "",
                effect: "post",
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed",
                list: "never",
              },
              {
                id: "never-pay",
                sentence: "",
                effect: "pay",
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed",
                list: "never",
              },
            ],
          },
        }),
      );
    },
  });

  const heading = await screen.findByRole("heading", { level: 3, name: "Invoice collector" });
  const card = heading.closest("article");
  expect(card).not.toBeNull();
  if (!card) return;

  expect(within(card).getByText("Leaves a report in Activity")).toBeTruthy();
  expect(within(card).getByText("Runs: Only when I start it")).toBeTruthy();
  expect(within(card).getByText(/Month/)).toBeTruthy();

  const asksSection = within(card).getByRole("heading", { name: "Asks you first" }).closest("section");
  expect(asksSection).not.toBeNull();
  if (asksSection) {
    expect(within(asksSection).queryByRole("button")).toBeNull();
    expect(within(asksSection).queryByRole("checkbox")).toBeNull();
  }

  const neverSection = within(card).getByRole("heading", { name: "Never does" }).closest("section");
  expect(neverSection).not.toBeNull();
  if (neverSection) {
    expect(
      within(neverSection)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Posts in public", "Pays for anything", "Deletes anything", "Merges code"]);
  }
});

test("TC-j22-10 Save flow has no dialog, calls chats.act once, and posts run_offer", async () => {
  const { client } = renderApp("#/chat/chat-make-1", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(client, "chat-make-1", invoiceDraft());
    },
  });

  const saveButton = await screen.findByRole("button", { name: "Save flow" });
  fireEvent.click(saveButton);

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alertdialog")).toBeNull();

  await waitFor(() => {
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: { chatId: "chat-make-1", messageId: "msg-draft-1", action: "save_flow" },
      },
    ]);
  });

  expect((await screen.findByText("Save flow")).closest('[data-tone="ok"]')).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Save flow" })).toBeNull();
  expect(await screen.findByText("Saved. It runs every Friday at 17:00. Run it now?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Run now" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
});

test("TC-j29-05 skill draft card shows origin, inputs, lists, and no outside tag", async () => {
  renderApp("#/chat/chat-skill-1", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(client, "chat-skill-1", skillDraft());
    },
  });

  const heading = await screen.findByRole("heading", { level: 3, name: "Check timesheet" });
  const card = heading.closest("article");
  expect(card).not.toBeNull();
  if (!card) return;

  expect(within(card).getByText("Made from the skill timesheet-skill")).toBeTruthy();
  expect(within(card).getByRole("heading", { name: "What it does" })).toBeTruthy();
  const stepsList = within(card).getByRole("heading", { name: "What it does" }).nextElementSibling;
  expect(
    within(stepsList as HTMLElement)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Get your entries from the timesheet",
    "Leave out weekends and public holidays",
    "Find workdays with no hours",
    "Tell you in the chat",
  ]);

  expect(within(card).getByRole("heading", { name: "What it needs" })).toBeTruthy();
  expect(within(card).getByText(/Days to look back/)).toBeTruthy();
  expect(within(card).getByText(/Default: 30/)).toBeTruthy();
  expect(within(card).getByText("Shows the answer in the chat")).toBeTruthy();

  const onOwnSection = within(card).getByRole("heading", { name: "Does on its own" }).closest("section");
  expect(onOwnSection && within(onOwnSection).getByText("Reads your timesheet")).toBeTruthy();

  const asksSection = within(card).getByRole("heading", { name: "Asks you first" }).closest("section");
  expect(asksSection).not.toBeNull();
  if (asksSection) {
    expect(within(asksSection).queryAllByRole("listitem")).toHaveLength(0);
  }

  const neverSection = within(card).getByRole("heading", { name: "Never does" }).closest("section");
  expect(neverSection && within(neverSection).getByText("Creates or changes entries")).toBeTruthy();

  expect(within(card).getByRole("button", { name: "Save flow" })).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Change something" })).toBeTruthy();
  expect(within(card).queryByText("Includes text from an email or web page")).toBeNull();
});

test("TC-j29-09 skill draft card Save flow opens no dialog and calls chats.act once", async () => {
  const { client } = renderApp("#/chat/chat-skill-1", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(client, "chat-skill-1", skillDraft());
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Save flow" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => {
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: { chatId: "chat-skill-1", messageId: "msg-draft-1", action: "save_flow" },
      },
    ]);
  });
});

test("renderAppBoth renders DraftCard headings and buttons in English and Bahasa Indonesia", async () => {
  await renderAppBoth(
    "#/chat/chat-make-both",
    {
      scenario: "story-v2",
      setup(client) {
        seedDraftChat(client, "chat-make-both", invoiceDraft());
      },
    },
    async ({ language }) => {
      const heading = await screen.findByRole("heading", { level: 3, name: "Invoice collector" });
      const card = heading.closest("article");
      expect(card).not.toBeNull();
      if (!card) return;
      for (const key of [
        "common.whatItDoes",
        "common.whatItNeeds",
        "common.doesOnItsOwn",
        "common.asksYouFirst",
        "common.neverDoes",
      ] as const) {
        expect(within(card).getByRole("heading", { name: t(key, {}, language) })).toBeTruthy();
      }
      expect(within(card).getByRole("button", { name: t("flows.saveFlow", {}, language) })).toBeTruthy();
      expect(
        within(card).getByRole("button", { name: t("chat.changeSomething", {}, language) }),
      ).toBeTruthy();
    },
  );
});

test("B-13.T21 draft shows checked results instead of an empty asks list", async () => {
  renderApp("#/chat/chat-check", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "chat-check",
        invoiceDraft({
          steps: [{ title: "Review result", asksFirst: false, checkedByYou: true }],
          lists: { onItsOwn: [], asksFirst: [], never: [] },
        }),
      );
    },
  });
  const heading = await screen.findByRole("heading", { name: "Asks you first" });
  const section = heading.closest("section");
  if (!section) throw new Error("missing section");
  expect(within(section).getByText("You check the result of: Review result")).toBeTruthy();
  expect(within(section).queryByText("Nothing")).toBeNull();
});

test("B-13.T21 empty asks list remains visible without checked steps", async () => {
  renderApp("#/chat/chat-empty-check", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "chat-empty-check",
        invoiceDraft({ lists: { onItsOwn: [], asksFirst: [], never: [] } }),
      );
    },
  });
  const heading = await screen.findByRole("heading", { name: "Asks you first" });
  const section = heading.closest("section");
  if (!section) throw new Error("missing section");
  expect(within(section).getByText("Nothing")).toBeTruthy();
});

test("B-13.T21 Indonesian result-check words exist", () => {
  expect(t("chat.youCheckResult", { step: "Tinjau" }, "id")).toBe("Anda memeriksa hasil dari: Tinjau");
});

test("B-13.T22 draft shows folder paths once and leaves other touches unchanged", async () => {
  renderApp("#/chat/folder-draft", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "folder-draft",
        invoiceDraft({
          lists: {
            onItsOwn: [
              {
                id: "read",
                sentence: "Reads the in folder",
                effect: "read",
                place: { kind: "folder", value: "~/fd-walk-test/in", label: "in" },
                fixedPlace: true,
                alwaysAsks: false,
                declared: "runs_alone",
                list: "on_its_own",
              },
              {
                id: "already",
                sentence: "Reads ~/fd-walk-test/already",
                effect: "read",
                place: { kind: "folder", value: "~/fd-walk-test/already", label: "already" },
                fixedPlace: true,
                alwaysAsks: false,
                declared: "runs_alone",
                list: "on_its_own",
              },
              {
                id: "no-place",
                sentence: "Reads the message",
                effect: "read",
                fixedPlace: false,
                alwaysAsks: false,
                declared: "runs_alone",
                list: "on_its_own",
              },
            ],
            asksFirst: [
              {
                id: "write",
                sentence: "Writes the out folder",
                effect: "local_write",
                place: { kind: "folder", value: "~/fd-walk-test/out", label: "out" },
                fixedPlace: false,
                alwaysAsks: false,
                declared: "asks_first",
                list: "asks_first",
              },
            ],
            never: [],
          },
        }),
      );
    },
  });
  expect(await screen.findByText("Reads the in folder")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/in")).toBeTruthy();
  expect(screen.getByText("Writes the out folder")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/out")).toBeTruthy();
  expect(screen.getByText("Reads ~/fd-walk-test/already")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/already")).toBeTruthy();
  expect(screen.getByText("Reads the message")).toBeTruthy();
});

test("B-13.T23 draft with a final user check describes the check", async () => {
  renderApp("#/chat/check-last", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "check-last",
        invoiceDraft({
          steps: [
            { title: "Find", asksFirst: false },
            { title: "Review", asksFirst: false, checkedByYou: true },
          ],
          inputs: [],
        }),
      );
    },
  });
  expect(await screen.findByText("It runs on its own and you check the result.")).toBeTruthy();
  expect(screen.queryByText("Nothing. It runs without asking you.")).toBeNull();
});

test.each([
  ["en", "Changes files"],
  ["id", "Mengubah file"],
])("B-13.T27 draft permission identifies action and full place in %s", async (language, kind) => {
  renderApp("#/chat/t27", {
    scenario: "story-v2",
    language,
    setup(client) {
      const draft = invoiceDraft();
      draft.lists.onItsOwn = [
        {
          id: "write",
          sentence: "Reads the files in",
          effect: "local_write",
          place: { kind: "folder", value: "~/Documents", label: "Documents" },
          fixedPlace: true,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
      ];
      seedDraftChat(client, "t27", draft);
    },
  });
  expect(await screen.findByText(/Reads the files in/)).toBeTruthy();
  expect(screen.getByText(kind)).toBeTruthy();
  expect(screen.getByText("Reads the files in")).toBeTruthy();
  expect(screen.getByText("~/Documents")).toBeTruthy();
});

test("B-13.T29 draft shows action and place for a never-prefixed allowed touch", async () => {
  renderApp("#/chat/never-mind", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "never-mind",
        invoiceDraft({
          lists: {
            onItsOwn: [
              {
                id: "never-mind",
                sentence: "Writes files",
                effect: "local_write",
                place: { kind: "folder", value: "~/fd-walk-test/in", label: "in" },
                fixedPlace: true,
                alwaysAsks: false,
                declared: "runs_alone",
                list: "on_its_own",
              },
            ],
            asksFirst: [],
            never: [],
          },
        }),
      );
    },
  });
  expect(await screen.findByText("Writes files")).toBeTruthy();
  expect(screen.getByText("Changes files")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/in")).toBeTruthy();
});

test("R-30 draft shows input asks and choice labels under the existing detail", async () => {
  renderApp("#/chat/c-r30", {
    scenario: "story-v2",
    setup(client) {
      seedDraftChat(
        client,
        "c-r30",
        invoiceDraft({
          inputs: [
            {
              id: "tone",
              label: "Tone",
              ask: "How should it sound?",
              type: "choice",
              choices: [
                { key: "friendly", label: "Friendly" },
                { key: "formal", label: "Formal" },
              ],
              required: true,
              remember: false,
              line: "asks",
            },
            { id: "plain", label: "Plain", type: "text", required: true, remember: false, line: "asks" },
          ],
        }),
      );
    },
  });
  const card = await screen.findByRole("article");
  expect(within(card).getByText("Tone: Asks you")).toBeTruthy();
  expect(within(card).getByText("How should it sound?")).toBeTruthy();
  expect(within(card).getByText("Friendly, Formal")).toBeTruthy();
  expect(within(card).getByText("Plain: Asks you")).toBeTruthy();
});
