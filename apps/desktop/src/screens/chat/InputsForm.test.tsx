import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../../App";
import { t } from "../../i18n/t";
import { RunnerProvider } from "../../runner/runner-context";
import { LanguageProvider } from "../../shell/language";
import { renderApp, renderAppBoth } from "../../test/render";

function seed(client: FixtureRunnerClient, canUseLast = false) {
  const chat = client.state.chats.find((c) => c.chat.id === "c1");
  if (!chat) throw new Error("Missing chat");
  chat.messages.push({
    id: "question",
    seq: 100,
    at: "2026-11-19T12:00:00Z",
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
      known: [{ label: "Date", text: "2026-11-19" }],
      canUseLast,
    },
  });
}

async function openForm() {
  fireEvent.click(await screen.findByRole("button", { name: "Use a form" }));
  await screen.findByLabelText("Duration");
}

test("TC-j27-14 form fields and focus", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    zone: "UTC",
    setup: (c) => seed(c),
  });
  const questionText = "Fill timesheet: How long did you work? For example: 2 hours.";
  const questionNode = await screen.findByText(questionText);
  expect(questionNode.closest("article")).toBeNull();
  expect(screen.getByRole("button", { name: "2 hours" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Use a form" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();

  await openForm();

  expect(client.calls).toContainEqual({
    operation: "chats.act",
    input: { chatId: "c1", messageId: "question", action: "use_form" },
  });
  expect(screen.getByText(questionText)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use a form" })).toBeNull();
  expect(screen.queryByRole("button", { name: "2 hours" })).toBeNull();

  const heading = screen.getByRole("heading", { level: 3, name: "Fill timesheet" });
  const formCard = heading.closest("article");
  expect(formCard).toBeTruthy();
  if (!formCard) throw new Error("Missing form card");
  expect(within(formCard).getByText("Change anything, then Start.")).toBeTruthy();
  expect(Array.from(formCard.querySelectorAll("label")).map((el) => el.textContent)).toEqual([
    "Date (optional)",
    "Start (optional)",
    "Duration",
    "Customer (optional)",
    "Project (optional)",
    "Activity (optional)",
    "What you did",
  ]);
  const duration = within(formCard).getByLabelText("Duration");
  expect(duration.tagName).toBe("INPUT");
  expect(duration).toBe(document.activeElement);
  expect((within(formCard).getByLabelText("Date (optional)") as HTMLInputElement).value).toBe("Thu 19 Nov");
  expect((within(formCard).getByLabelText("Start (optional)") as HTMLInputElement).value).toBe(
    "next free time",
  );
  expect((within(formCard).getByLabelText("Customer (optional)") as HTMLInputElement).value).toBe(
    "Example Corp",
  );
  expect((within(formCard).getByLabelText("Project (optional)") as HTMLInputElement).value).toBe(
    "Project Example",
  );
  const activity = within(formCard).getByLabelText("Activity (optional)") as HTMLSelectElement;
  expect(activity.tagName).toBe("SELECT");
  expect(activity.options[0]?.text).toBe("Choose");
  expect(activity.value).toBe("feature_work");
  const did = within(formCard).getByLabelText("What you did") as HTMLTextAreaElement;
  expect(did.tagName).toBe("TEXTAREA");
  expect(Number(did.rows)).toBeGreaterThanOrEqual(3);
});

test("TC-j27-15 validates and makes submitted form read-only", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup: (c) => seed(c),
  });
  await openForm();
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  const duration = screen.getByLabelText("Duration");
  const did = screen.getByLabelText("What you did");
  const durationErrorId = duration.getAttribute("aria-describedby");
  const didErrorId = did.getAttribute("aria-describedby");
  expect(durationErrorId).toBeTruthy();
  expect(didErrorId).toBeTruthy();
  const durationError = durationErrorId ? document.getElementById(durationErrorId) : null;
  const didError = didErrorId ? document.getElementById(didErrorId) : null;
  expect(durationError?.textContent).toBe("Tell me how long you worked, for example 2 hours.");
  expect(durationError?.querySelector('svg[data-icon="alert"][aria-hidden="true"]')).toBeTruthy();
  expect(didError?.textContent).toBe("What did you work on?");
  expect(didError?.querySelector('svg[data-icon="alert"][aria-hidden="true"]')).toBeTruthy();
  expect(duration.getAttribute("aria-invalid")).toBe("true");
  expect(did.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(duration);
  expect(
    client.calls.filter(
      (c) => c.operation === "chats.act" && (c.input as { action: string }).action === "submit_form",
    ),
  ).toHaveLength(0);
  fireEvent.change(duration, { target: { value: "2 hours" } });
  fireEvent.change(did, { target: { value: "built the login page" } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() =>
    expect(
      client.calls.filter(
        (c) => c.operation === "chats.act" && (c.input as { action: string }).action === "submit_form",
      ),
    ).toHaveLength(1),
  );
  await waitFor(() => {
    for (const label of [
      "Date (optional)",
      "Start (optional)",
      "Duration",
      "Customer (optional)",
      "Project (optional)",
      "Activity (optional)",
      "What you did",
    ])
      expect((screen.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
  });
  const sent = client.calls.find(
    (c) => c.operation === "chats.act" && (c.input as { action: string }).action === "submit_form",
  );
  expect(sent?.input).toMatchObject({
    values: { fields: { date: "2026-11-19", duration: "2 hours", did: "built the login page" } },
  });
  expect(
    client.state.chats.find((c) => c.chat.id === "c1")?.messages.some((m) => m.card?.type === "runs"),
  ).toBe(true);
  const runCard = (await screen.findByText("Waiting to start")).closest("article");
  expect(runCard).toBeTruthy();
  if (!runCard) throw new Error("Missing run card");
  expect(within(runCard).getByText("Fill timesheet")).toBeTruthy();
  expect(within(runCard).getByText("Claude Code · Sonnet 5.5")).toBeTruthy();
  expect(within(runCard).getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(within(runCard).getByRole("link", { name: "Details" })).toBeTruthy();
});

test("TC-j30-13 form words use app language", async () => {
  await renderAppBoth(
    "#/chat/c1",
    { scenario: "story-v2", permission: "on", setup: (c) => seed(c) },
    async ({ language }) => {
      fireEvent.click(await screen.findByRole("button", { name: t("chat.useForm", {}, language) }));
      expect(await screen.findByRole("button", { name: t("chat.start", {}, language) })).toBeTruthy();
      expect(screen.getByRole("button", { name: t("common.cancel", {}, language) })).toBeTruthy();
      expect(
        screen.getByPlaceholderText(t("inputs.formExample", { example: "2 hours" }, language)),
      ).toBeTruthy();
    },
  );
});

test("TC-j30-14 chips use action codes in both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    { scenario: "story-v2", permission: "on", setup: (c) => seed(c) },
    async ({ language, client }) => {
      fireEvent.click(await screen.findByRole("button", { name: t("chat.useForm", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "question", action: "use_form" },
        }),
      );
      expect(client.calls.filter((c) => c.operation === "chats.send")).toHaveLength(0);
      expect(client.state.chats.find((c) => c.chat.id === "c1")?.chat.language).toBe("en");
    },
  );
});

test("TC-j30-14 suggestion, use_last_answers, and cancel chips call chats.act by code", async () => {
  await renderAppBoth(
    "#/chat/c1",
    { scenario: "story-v2", permission: "on", setup: (c) => seed(c, true) },
    async ({ language, client }) => {
      fireEvent.click(await screen.findByRole("button", { name: "2 hours" }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "question", action: "suggestion", values: { chip: 0 } },
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: t("schedule.useLast", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "question", action: "use_last_answers" },
        }),
      );
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      const card = chat?.messages.find((m) => m.id === "question")?.card;
      if (card) {
        card.state = "open";
        client.emit({ type: "changed", topics: ["chats"] });
      }
      fireEvent.click(await screen.findByRole("button", { name: t("common.cancel", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "chats.act",
          input: { chatId: "c1", messageId: "question", action: "cancel_question" },
        }),
      );
      expect(client.calls.filter((c) => c.operation === "chats.send")).toHaveLength(0);
      expect(chat?.chat.language).toBe("en");
    },
  );
});

test("TC-j27-28 form retains values on permission refusal", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "off",
    language: "en",
    setup: (c) => seed(c),
  });
  await openForm();
  fireEvent.change(screen.getByLabelText("Duration"), { target: { value: "2 hours" } });
  fireEvent.change(screen.getByLabelText("What you did"), { target: { value: "built the login page" } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(
    await screen.findByText("FlowDriven may not run your AI agents.", {}, { timeout: 5000 }),
  ).toBeTruthy();
  const turnOn = screen.getByRole("button", { name: "Turn on permission" });
  expect(turnOn).toBeTruthy();
  expect((screen.getByLabelText("Duration") as HTMLInputElement).value).toBe("2 hours");
  expect((screen.getByLabelText("What you did") as HTMLTextAreaElement).value).toBe("built the login page");
  expect((screen.getByLabelText("Duration") as HTMLInputElement).disabled).toBe(false);
  expect(
    client.state.chats.find((c) => c.chat.id === "c1")?.messages.some((m) => m.card?.type === "runs"),
  ).toBe(false);
  fireEvent.click(turnOn);
  expect(await screen.findByRole("dialog", { name: "Before you start" })).toBeTruthy();
});

test("TC-j30-13 changes words while the form stays open", async () => {
  const { client, rerender } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "id",
    setup: (c) => seed(c),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Pakai form" }));
  expect(await screen.findByPlaceholderText("Misalnya: 2 hours")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Mulai" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Batal" })).toBeTruthy();
  rerender(
    <RunnerProvider client={client}>
      <LanguageProvider language="en">
        <App />
      </LanguageProvider>
    </RunnerProvider>,
  );
  expect(await screen.findByPlaceholderText("For example: 2 hours")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Start" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(client.state.chats.find((c) => c.chat.id === "c1")?.chat.language).toBe("en");
});
