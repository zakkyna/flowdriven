import type { CardView } from "@flowdriven/contracts";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "../../test/render";

function seedForm(card: Extract<CardView, { type: "form" }>, zone?: string, language: "en" | "id" = "en") {
  return renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language,
    zone,
    setup(client) {
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "form-msg",
        seq: 100,
        at: "2026-11-19T12:00:00Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card,
      });
    },
  });
}

test("TC-j29-14 skill file form sends its values", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(client) {
      const chat = client.state.chats.find((c) => c.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "skill-question",
        seq: 100,
        at: "2026-11-19T12:00:00Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        line: { key: "chat.chooseFileAndFillIn" },
        language: "en",
        card: {
          type: "form",
          state: "open",
          flowId: "skill-1",
          name: "PDF skill",
          questionId: "skill-question",
          fields: [
            { inputId: "file", label: "File", type: "file", required: true },
            { inputId: "pages", label: "Pages", type: "text", required: false },
          ],
        },
      });
    },
  });
  expect(await screen.findByText("Choose the file and fill in the details.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use a form" })).toBeNull();
  fireEvent.change(screen.getByLabelText("File"), { target: { value: "/tmp/report.pdf" } });
  fireEvent.change(screen.getByLabelText("Pages (optional)"), { target: { value: "1-3" } });
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() =>
    expect(
      client.calls.filter(
        (c) => c.operation === "chats.act" && (c.input as { action: string }).action === "submit_form",
      ),
    ).toEqual([
      {
        operation: "chats.act",
        input: {
          chatId: "c1",
          messageId: "skill-question",
          action: "submit_form",
          values: { fields: { file: "/tmp/report.pdf", pages: "1-3" } },
        },
      },
    ]),
  );
});

test("date field shows shortDate across zones and submits edited text when changed", async () => {
  const { client } = seedForm(
    {
      type: "form",
      state: "open",
      flowId: "example.fill-timesheet",
      name: "Fill timesheet",
      questionId: "q1",
      fields: [{ inputId: "date", label: "Date", type: "date", required: false, value: "2026-11-19" }],
    },
    "America/New_York",
  );
  const dateInput = (await screen.findByLabelText("Date (optional)")) as HTMLInputElement;
  expect(dateInput.value).toBe("Thu 19 Nov");
  fireEvent.change(dateInput, { target: { value: "yesterday" } });
  expect(dateInput.value).toBe("yesterday");
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "chats.act",
      input: {
        chatId: "c1",
        messageId: "form-msg",
        action: "submit_form",
        values: { fields: { date: "yesterday" } },
      },
    }),
  );
});

test("outside form values are described until edited", async () => {
  seedForm({
    type: "form",
    state: "open",
    flowId: "example.fill-timesheet",
    name: "Fill timesheet",
    questionId: "q1",
    fields: [
      { inputId: "customer", label: "Customer", type: "text", required: true, value: "Acme", outside: true },
      { inputId: "notes", label: "Notes", type: "text", required: false, value: "Mine" },
    ],
  });
  const customer = await screen.findByLabelText("Customer");
  const note = screen.getByText(
    "This came from an email or a web page. Read it first: once you send the form, it counts as your own words.",
  );
  expect(customer.getAttribute("aria-describedby")).toContain(note.id);
  expect(screen.getByLabelText("Notes (optional)").getAttribute("aria-describedby")).toBeNull();
  fireEvent.change(customer, { target: { value: "Reviewed" } });
  expect(
    screen.queryByText(
      "This came from an email or a web page. Read it first: once you send the form, it counts as your own words.",
    ),
  ).toBeNull();
  fireEvent.change(customer, { target: { value: "Acme" } });
  expect(
    screen.getByText(
      "This came from an email or a web page. Read it first: once you send the form, it counts as your own words.",
    ),
  ).toBeTruthy();
});

test.each([
  ["en", "Fill timesheet"],
  ["id", "Isi timesheet"],
] as const)(
  "the outside note comes back when the shown words are typed again (%s)",
  async (language, name) => {
    seedForm(
      {
        type: "form",
        state: "open",
        flowId: "example.fill-timesheet",
        name,
        questionId: "q1",
        fields: [
          { inputId: "day", label: "Day", type: "date", required: true, value: "2026-11-19", outside: true },
          {
            inputId: "time",
            label: "Time",
            type: "duration",
            required: true,
            value: "1h 30m",
            outside: true,
          },
        ],
      },
      "Asia/Jakarta",
      language,
    );
    for (const label of ["Day", "Time"]) {
      const field = (await screen.findByLabelText(label)) as HTMLInputElement;
      const shown = field.value;
      expect(shown).not.toBe("2026-11-19");
      expect(field.getAttribute("aria-describedby")).toMatch(/-outside$/);
      fireEvent.change(field, { target: { value: `${shown}x` } });
      expect(field.getAttribute("aria-describedby")).toBeNull();
      fireEvent.change(field, { target: { value: shown } });
      expect(field.getAttribute("aria-describedby")).toMatch(/-outside$/);
    }
  },
);

test("runner-returned FieldProblem items render alert icon, error sentence, and focus first invalid field", async () => {
  const { client } = seedForm({
    type: "form",
    state: "open",
    flowId: "example.fill-timesheet",
    name: "Fill timesheet",
    questionId: "q1",
    fields: [
      { inputId: "duration", label: "Duration", type: "duration", required: true, value: "0" },
      { inputId: "count", label: "Count", type: "number", required: true, value: "50" },
    ],
  });
  const originalCall = client.call.bind(client);
  vi.spyOn(client, "call").mockImplementation(async (op, input) => {
    if (op === "chats.act") {
      return {
        card: {
          type: "form",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          questionId: "q1",
          fields: [],
        },
        posted: [],
        fields: [
          { inputId: "duration", problem: "zero" },
          { inputId: "count", problem: "out_of_range", params: { min: 1, max: 30 } },
        ],
      } as never;
    }
    return originalCall(op, input);
  });

  fireEvent.click(await screen.findByRole("button", { name: "Start" }));
  const durationError = await screen.findByText("How long? Zero hours can't be logged.");
  expect(durationError.querySelector('svg[data-icon="alert"][aria-hidden="true"]')).toBeTruthy();
  const countError = screen.getByText("Enter a number from 1 to 30.");
  expect(countError.querySelector('svg[data-icon="alert"][aria-hidden="true"]')).toBeTruthy();
  expect(screen.getByLabelText("Duration").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Count").getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(screen.getByLabelText("Duration"));
});

test("pre-filled choice label selects matching option and Cancel calls cancel_question", async () => {
  const { client } = seedForm({
    type: "form",
    state: "open",
    flowId: "example.fill-timesheet",
    name: "Fill timesheet",
    questionId: "q1",
    fields: [
      {
        inputId: "activity",
        label: "Activity",
        type: "choice",
        required: false,
        value: "Feature work",
        choices: [
          { key: "meeting", label: "Meeting" },
          { key: "bug_fix", label: "Bug fix" },
          { key: "feature_work", label: "Feature work" },
        ],
      },
    ],
  });
  const select = (await screen.findByLabelText("Activity (optional)")) as HTMLSelectElement;
  expect(select.value).toBe("feature_work");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "chats.act",
      input: { chatId: "c1", messageId: "form-msg", action: "cancel_question" },
    }),
  );
});
