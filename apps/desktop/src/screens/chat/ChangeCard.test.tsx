import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

const allowWrite = "Let this flow write in ~/fd-try/out on its own";
const changeWithPermission = (answered?: "save_change" | "cancel_change") => ({
  id: "change-permission",
  seq: 999,
  at: "2026-11-20T03:00:00.000Z",
  role: "flowdriven" as const,
  kind: "card" as const,
  outside: false,
  card: {
    type: "change" as const,
    ...(answered
      ? { state: "answered" as const, answer: { action: answered, at: "2026-11-20T03:01:00.000Z" } }
      : { state: "open" as const }),
    draft: {
      id: "draft-permission",
      kind: "change" as const,
      state: "drafted" as const,
      name: "Fill timesheet",
      nameAdjusted: false,
      flowId: "example.fill-timesheet",
      steps: [],
      inputs: [],
      result: "chat" as const,
      schedule: {
        type: "manual" as const,
        whenItsTime: "ask" as const,
        needsAnswers: false,
        canUseLast: false,
      },
      lists: { onItsOwn: [], asksFirst: [], never: [] },
      outside: false,
      assumptions: [],
      changes: [],
    },
  },
  chips: [
    {
      kind: "suggestion" as const,
      index: 0,
      label: { key: "chat.codexAllowWrite", params: { place: "~/fd-try/out" } },
    },
  ],
});

test("R-11(a) an open change keeps its permission button when a newer line follows", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push(changeWithPermission(), {
        id: "folder-changed",
        seq: 1000,
        at: "2026-11-20T03:01:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.codexWriteFolderChanged" },
        outside: false,
      });
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: allowWrite }));
  expect(screen.getAllByRole("button", { name: allowWrite })).toHaveLength(1);
  expect(client.calls.find((call) => call.operation === "chats.act")?.input).toEqual({
    chatId: "c1",
    messageId: "change-permission",
    action: "suggestion",
    values: { chip: 0 },
  });
});

test("R-20 shows the write explanation beside a write permission", async () => {
  const { container } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push(changeWithPermission());
    },
  });
  await screen.findByRole("button", { name: allowWrite });
  expect(container.textContent).toContain(t("chat.codexWriteExplanation"));
});

test("R-20 omits the write explanation beside a command permission only", async () => {
  const { container } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "command-permission",
        seq: 1001,
        at: "2026-11-20T03:02:00.000Z",
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.codexPermissionExplanation" },
        outside: false,
        chips: [
          {
            kind: "suggestion",
            index: 0,
            label: { key: "chat.codexAllowCommand", params: { place: "flutter build apk" } },
          },
        ],
      });
    },
  });
  await screen.findByRole("button", { name: /flutter build apk/ });
  expect(container.textContent).toContain(t("chat.codexPermissionExplanation"));
  expect(container.textContent).not.toContain(t("chat.codexWriteExplanation"));
});

test.each(["save_change", "cancel_change"] as const)(
  "R-11(a) a change answered with %s shows no permission button",
  async (answered) => {
    renderApp("#/chat/c1", {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push(changeWithPermission(answered));
      },
    });
    expect(await screen.findByText("Change to Fill timesheet:")).toBeTruthy();
    expect(screen.queryByRole("button", { name: allowWrite })).toBeNull();
  },
);

test("TC-j23-03 TC-j23-04 TC-j23-06 change card offers save", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "change-test",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "draft-test",
            kind: "change",
            state: "drafted",
            name: "Fill timesheet",
            nameAdjusted: false,
            flowId: "example.fill-timesheet",
            steps: [{ title: "Email me a summary", asksFirst: true }],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: {
              onItsOwn: [],
              asksFirst: [
                {
                  id: "email-summary",
                  sentence: "Emails you a summary",
                  effect: "send",
                  fixedPlace: true,
                  alwaysAsks: true,
                  declared: "asks_first",
                  list: "asks_first",
                },
              ],
              never: [],
            },
            outside: false,
            assumptions: [],
            changes: [{ sign: "+", text: "Email me a summary" }],
          },
        },
      });
    },
  });
  const button = await screen.findByRole("button", { name: "Save change" });
  expect(screen.getByText("Change to Fill timesheet:")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(screen.getByText("Emails you a summary")).toBeTruthy();
  const before = client.state.flows.find((flow) => flow.summary.id === "example.fill-timesheet")?.hash;
  expect(await screen.findByText(/asks you first before sending/)).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByText("Save change").closest('[data-tone="ok"]')).not.toBeNull());
  expect(screen.queryByRole("button", { name: "Save change" })).toBeNull();
  expect(await screen.findAllByText("Saved. The change applies from the next run.")).not.toHaveLength(0);
  await waitFor(() =>
    expect(client.state.flows.find((flow) => flow.summary.id === "example.fill-timesheet")?.hash).not.toBe(
      before,
    ),
  );
  expect(
    client.state.flows.find((flow) => flow.summary.id === "example.fill-timesheet")?.lists.asksFirst,
  ).toContain("email-summary");
  expect(client.state.flows.find((flow) => flow.summary.id === "example.fill-timesheet")?.summary.state).toBe(
    "confirmed",
  );
  expect(client.calls.filter((call) => call.operation === "chats.act")).toHaveLength(1);
});

test("TC-j23-28 deleted flow has no actions", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "deleted-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "flow_deleted",
          draft: {
            id: "draft-deleted",
            kind: "change",
            state: "drafted",
            name: "Fill timesheet",
            nameAdjusted: false,
            steps: [],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: { onItsOwn: [], asksFirst: [], never: [] },
            outside: false,
            assumptions: [],
            changes: [],
          },
        },
      });
    },
  });
  expect(await screen.findByText("Change to a deleted flow:")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save change" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("TC-j23-24 failed improve turn offers retry", async () => {
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.chat.subject = { kind: "improve", flowId: "example.fill-timesheet" };
      chat.messages.push({
        id: "failed-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: { type: "turn_failed", state: "open", forMessageId: "original", failure: "not_understood" },
      });
    },
  });
  expect(await screen.findByText("I could not make that change.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "chats.act")).toEqual([
      { operation: "chats.act", input: { chatId: "c1", messageId: "failed-change", action: "retry_turn" } },
    ]),
  );
});

test("ChangeCard uses both languages", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "change-test",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "change",
            state: "open",
            draft: {
              id: "draft-test",
              kind: "change",
              state: "drafted",
              name: "Fill timesheet",
              nameAdjusted: false,
              flowId: "example.fill-timesheet",
              steps: [{ title: "Email me a summary", asksFirst: true }],
              inputs: [],
              result: "chat",
              schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
              lists: { onItsOwn: [], asksFirst: [], never: [] },
              outside: false,
              assumptions: [],
              changes: [{ sign: "+", text: "Email me a summary" }],
            },
          },
        });
      },
    },
    async ({ language }) => {
      expect(await screen.findByRole("button", { name: t("chat.saveChange", {}, language) })).toBeTruthy();
    },
  );
});

test.each(["post", "pay", "delete", "merge", "change"] as const)(
  "TC-j23-04 new %s touch asks first",
  async (effect) => {
    renderApp("#/chat/c1", {
      scenario: "story-v2",
      setup(client) {
        const chat = client.state.chats.find((item) => item.chat.id === "c1");
        if (!chat) throw new Error("Missing chat");
        chat.messages.push({
          id: "touch-change",
          seq: 999,
          at: "2026-11-20T03:00:00.000Z",
          role: "flowdriven",
          kind: "card",
          outside: false,
          card: {
            type: "change",
            state: "open",
            draft: {
              id: "draft-touch",
              kind: "change",
              state: "drafted",
              name: "Fill timesheet",
              nameAdjusted: false,
              flowId: "example.fill-timesheet",
              steps: [],
              inputs: [],
              result: "chat",
              schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
              lists: {
                onItsOwn: [],
                asksFirst: [
                  {
                    id: "new-touch",
                    sentence: "Perform the action",
                    effect,
                    fixedPlace: false,
                    alwaysAsks: true,
                    declared: "asks_first",
                    list: "asks_first",
                  },
                ],
                never: [],
              },
              outside: false,
              assumptions: [],
              changes: [{ sign: "+", text: "Perform the action" }],
            },
          },
        });
      },
    });
    expect(await screen.findByText("+ Perform the action (asks you first)")).toBeTruthy();
  },
);

test("B-13.T21 change shows the draft's checked result", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "check-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "check-draft",
            kind: "change",
            state: "drafted",
            name: "Review",
            nameAdjusted: false,
            steps: [{ title: "Review result", asksFirst: false, checkedByYou: true }],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: { onItsOwn: [], asksFirst: [], never: [] },
            outside: false,
            assumptions: [],
            changes: [],
          },
        },
      });
    },
  });
  expect(await screen.findByText("You check the result of: Review result")).toBeTruthy();
});

test("B-13.T22 change shows complete paths for read and write folders", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "folder-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "folder-change-draft",
            kind: "change",
            state: "drafted",
            name: "Folders",
            nameAdjusted: false,
            steps: [],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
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
            outside: false,
            assumptions: [],
            changes: [],
          },
        },
      });
    },
  });
  expect(await screen.findByText("Reads the in folder")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/in")).toBeTruthy();
  expect(screen.getByText("Writes the out folder")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/out")).toBeTruthy();
});

test("B-18.T5 TC-j23-06 derived never rows are not new", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "never-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "never-draft",
            kind: "change",
            state: "drafted",
            name: "Fill timesheet",
            nameAdjusted: false,
            flowId: "example.fill-timesheet",
            steps: [],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: {
              onItsOwn: [],
              asksFirst: [],
              never: (["send", "post", "pay", "delete", "merge"] as const).map((effect) => ({
                id: `never-${effect}`,
                sentence: "",
                effect,
                fixedPlace: false,
                alwaysAsks: true,
                declared: "not_allowed" as const,
                list: "never" as const,
              })),
            },
            outside: false,
            assumptions: [],
            changes: [],
          },
        },
      });
    },
  });
  await screen.findByRole("button", { name: "Save change" });
  await waitFor(() =>
    expect(screen.getByText("Sends messages").closest("li")?.textContent).toBe("Sends messages"),
  );
  for (const label of ["Posts in public", "Pays for anything", "Deletes anything", "Merges code"])
    expect(screen.getByText(label).closest("li")?.textContent).toBe(label);
});

test("B-13.T26 shows the new description in the change list", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "summary-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "summary-draft",
            kind: "change",
            state: "drafted",
            name: "Fill timesheet",
            nameAdjusted: false,
            flowId: "example.fill-timesheet",
            steps: [],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: { onItsOwn: [], asksFirst: [], never: [] },
            outside: false,
            assumptions: [],
            changes: [{ sign: "~", text: "Lists names and sizes" }],
          },
        },
      });
    },
  });
  expect(await screen.findByText("~ Lists names and sizes")).toBeTruthy();
});

test.each([
  ["en", "Changes files"],
  ["id", "Mengubah file"],
])("B-13.T27 change permission identifies action and full place in %s", async (language, kind) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    language,
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("Missing chat");
      chat.messages.push({
        id: "folder-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "folder-change-draft",
            kind: "change",
            state: "drafted",
            name: "Folders",
            nameAdjusted: false,
            steps: [],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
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
              ],
              asksFirst: [
                {
                  id: "write",
                  sentence: "Reads the files in",
                  effect: "local_write",
                  place: { kind: "folder", value: "~/Documents", label: "out" },
                  fixedPlace: false,
                  alwaysAsks: false,
                  declared: "asks_first",
                  list: "asks_first",
                },
              ],
              never: [],
            },
            outside: false,
            assumptions: [],
            changes: [],
          },
        },
      });
    },
  });
  expect(await screen.findByText(/Reads the files in/)).toBeTruthy();
  expect(screen.getByText(kind)).toBeTruthy();
  expect(screen.getByText("Reads the files in")).toBeTruthy();
  expect(screen.getByText("~/Documents")).toBeTruthy();
});
