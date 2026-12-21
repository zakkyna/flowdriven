import type { FlowDetail } from "@flowdriven/contracts";
import { createFixtureRunnerClient, type FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { RunnerProvider } from "../../runner/runner-context";
import { LanguageProvider } from "../../shell/language";
import { renderApp, renderAppBoth } from "../../test/render";
import { ToastProvider } from "../../ui/Toast";
import { ConfirmDialog } from "./ConfirmDialog";

const H1 = `sha256:${"1".repeat(64)}`;
const NOW = "2026-11-20T03:00:00.000Z";

function seedConfirmSetup(
  client: FixtureRunnerClient,
  options: {
    declaredCreateAsAlone?: boolean;
    pinsNeeded?: FlowDetail["pinsNeeded"];
    state?: "new" | "changed";
    changes?: FlowDetail["changes"];
  } = {},
) {
  const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
  if (!flow) throw new Error("missing fill-timesheet flow");

  flow.hash = H1;
  flow.summary.state = options.state ?? "new";
  delete flow.confirmed;
  flow.steps = [
    {
      id: "read-notes",
      title: "Read the timesheet notes",
      kind: "worker",
      asksFirst: false,
      judgedOnly: true,
    },
    {
      id: "log-hours",
      title: "Create the timesheet entry in the timesheet service",
      kind: "worker",
      asksFirst: true,
      judgedOnly: true,
    },
  ];
  flow.touches = [
    {
      id: "read-notes",
      sentence: "Read the timesheet notes",
      effect: "read",
      fixedPlace: false,
      alwaysAsks: false,
      declared: "runs_alone",
      list: "on_its_own",
    },
    {
      id: "create-entry",
      sentence: "Create the timesheet entry in the timesheet service",
      effect: "change",
      place: { kind: "account", value: "timesheet-account", label: "Timesheet account" },
      fixedPlace: true,
      alwaysAsks: false,
      declared: options.declaredCreateAsAlone ? "runs_alone" : "asks_first",
      list: "asks_first",
    },
    {
      id: "delete-entry",
      sentence: "Delete a timesheet entry",
      effect: "delete",
      fixedPlace: false,
      alwaysAsks: true,
      declared: "not_allowed",
      list: "never",
    },
    {
      id: "email-summary",
      sentence: "Email me a summary",
      effect: "send",
      place: { kind: "address", value: "me@example.test", label: "your email" },
      fixedPlace: true,
      alwaysAsks: true,
      declared: "asks_first",
      list: "asks_first",
    },
  ];
  flow.lists = {
    onItsOwn: ["read-notes"],
    asksFirst: ["create-entry", "email-summary"],
    never: ["delete-entry"],
  };
  flow.confirmLists = {
    onItsOwn: ["read-notes"],
    asksFirst: ["create-entry", "email-summary"],
    never: ["delete-entry"],
  };
  flow.pinsNeeded = options.pinsNeeded ?? [];
  if (options.changes) flow.changes = options.changes;
  else delete flow.changes;

  client.state.chats.push({
    chat: {
      id: "chat-confirm-1",
      title: "Confirm Fill timesheet",
      updatedAt: NOW,
      from: "flowdriven",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      language: "en",
      waiting: true,
    },
    messages: [
      {
        id: "msg-confirm-1",
        seq: 0,
        at: NOW,
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "confirm",
          state: "open",
          flowId: "example.fill-timesheet",
          name: "Fill timesheet",
          hash: H1,
          // biome-ignore lint/suspicious/noThenProperty: contract names this field then.
          then: "start",
        },
      },
    ],
    more: false,
    turn: { state: "idle", queued: 0 },
    composerText: "",
  });
}

test("TC-j20-16 confirm dialog lists three groups, cancels cleanly, and confirms exact version", async () => {
  const { client } = renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client);
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));

  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  expect(within(dialog).getByRole("heading", { name: "What it does" })).toBeTruthy();
  const stepsList = within(dialog).getByRole("heading", { name: "What it does" }).nextElementSibling;
  expect(stepsList?.tagName).toBe("OL");
  expect(
    within(stepsList as HTMLElement)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["Read the timesheet notes", "Create the timesheet entry in the timesheet service"]);

  const onOwn = within(dialog).getByRole("heading", { name: "Does on its own" }).closest("section");
  const asksFirst = within(dialog).getByRole("heading", { name: "Asks you first" }).closest("section");
  const neverDoes = within(dialog).getByRole("heading", { name: "Never does" }).closest("section");
  expect(onOwn).not.toBeNull();
  expect(asksFirst).not.toBeNull();
  expect(neverDoes).not.toBeNull();

  if (onOwn) {
    expect(within(onOwn).getByText("Read the timesheet notes")).toBeTruthy();
    expect(within(onOwn).queryByText("Create the timesheet entry in the timesheet service")).toBeNull();
  }

  if (asksFirst) {
    const createItem = within(asksFirst)
      .getByText("Create the timesheet entry in the timesheet service")
      .closest("li");
    expect(createItem).not.toBeNull();
    if (createItem) expect(within(createItem).getByRole("button")).toBeTruthy();

    const emailItem = within(asksFirst).getByText("Email me a summary").closest("li");
    expect(emailItem).not.toBeNull();
    if (emailItem) {
      expect(within(emailItem).queryByRole("button")).toBeNull();
      expect(within(emailItem).queryByRole("checkbox")).toBeNull();
    }
  }

  if (neverDoes) {
    expect(within(neverDoes).getByText("Delete a timesheet entry")).toBeTruthy();
  }

  expect(within(dialog).getByText("You can change it later with Improve with chat.")).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.calls.filter((c) => c.operation === "chats.act" || c.operation === "flows.confirm")).toEqual(
    [],
  );

  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  const reopened = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  fireEvent.click(within(reopened).getByRole("button", { name: "Confirm" }));

  await waitFor(() => {
    expect(client.calls.filter((c) => c.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: {
          chatId: "chat-confirm-1",
          messageId: "msg-confirm-1",
          action: "confirm_flow",
          values: { hash: H1, onItsOwn: ["read-notes"] },
        },
      },
    ]);
  });
});

test("R-23 confirm dialog shows input questions and choice labels", async () => {
  renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client);
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing fill-timesheet flow");
      flow.inputs = [
        {
          id: "client",
          label: "Client name",
          type: "text",
          required: true,
          remember: false,
          line: "asks",
          default: { kind: "value", value: "Acme" },
        },
        {
          id: "report",
          label: "Report type",
          default: { kind: "today" },
          type: "choice",
          choices: [
            { key: "short", label: "Short" },
            { key: "long", label: "Long" },
          ],
          required: true,
          remember: false,
          line: "asks",
        },
      ];
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  const heading = within(dialog).getByRole("heading", { name: "It asks you for" });
  const section = heading.closest("section");
  expect(section).not.toBeNull();
  if (section) {
    expect(within(section).getByText("Client name")).toBeTruthy();
    expect(within(section).getByText("Report type: Short, Long")).toBeTruthy();
    expect(within(section).getByText("If you do not answer: Acme")).toBeTruthy();
    expect(within(section).getByText("If you do not answer: Today")).toBeTruthy();
  }
});

test("R-23 confirm dialog omits the input section when the flow has no inputs", async () => {
  renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client);
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing fill-timesheet flow");
      flow.inputs = [];
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  expect(within(dialog).queryByRole("heading", { name: "It asks you for" })).toBeNull();
});

test("moving a fixed-place change touch under Does on its own includes it in confirm_flow", async () => {
  const { client } = renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client);
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  const asksFirst = within(dialog).getByRole("heading", { name: "Asks you first" }).closest("section");
  expect(asksFirst).not.toBeNull();
  if (!asksFirst) return;
  const createItem = within(asksFirst)
    .getByText("Create the timesheet entry in the timesheet service")
    .closest("li");
  expect(createItem).not.toBeNull();
  if (!createItem) return;

  fireEvent.click(within(createItem).getByRole("button"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

  await waitFor(() => {
    expect(client.calls.filter((c) => c.operation === "chats.act")).toEqual([
      {
        operation: "chats.act",
        input: {
          chatId: "chat-confirm-1",
          messageId: "msg-confirm-1",
          action: "confirm_flow",
          values: { hash: H1, onItsOwn: ["read-notes", "create-entry"] },
        },
      },
    ]);
  });
});

test("confirm dialog derives initial placement from confirmLists and never pre-selects declared runs_alone change", async () => {
  renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client, { declaredCreateAsAlone: true });
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  const onOwn = within(dialog).getByRole("heading", { name: "Does on its own" }).closest("section");
  const asksFirst = within(dialog).getByRole("heading", { name: "Asks you first" }).closest("section");
  expect(
    onOwn && within(onOwn).queryByText("Create the timesheet entry in the timesheet service"),
  ).toBeNull();
  expect(
    asksFirst && within(asksFirst).getByText("Create the timesheet entry in the timesheet service"),
  ).toBeTruthy();
});

test("confirm dialog lists missing folder pins and keeps Confirm disabled", async () => {
  const { client } = renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client, {
        pinsNeeded: [{ requirementId: "p1", label: "Invoices folder", access: "read_write" }],
      });
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  expect(within(dialog).getByText("Invoices folder")).toBeTruthy();
  expect((within(dialog).getByRole("button", { name: "Confirm" }) as HTMLButtonElement).disabled).toBe(true);
  expect(client.calls.filter((c) => c.operation === "chats.act")).toEqual([]);
});

test("changed flow shows Confirm again title and What changed section", async () => {
  renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client, {
        state: "changed",
        changes: [{ sign: "+", text: "Email me a summary" }],
      });
    },
  });

  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet again?" });
  expect(within(dialog).getByRole("heading", { name: "What changed" })).toBeTruthy();
  expect(within(dialog).getByText("+ Email me a summary")).toBeTruthy();
});

test("renderAppBoth renders ConfirmDialog headings and buttons in English and Bahasa Indonesia", async () => {
  await renderAppBoth(
    "#/chat/chat-confirm-1",
    {
      scenario: "story-v2",
      setup(client) {
        seedConfirmSetup(client);
      },
    },
    async ({ language }) => {
      fireEvent.click(await screen.findByRole("button", { name: t("common.confirm", {}, language) }));
      const dialog = await screen.findByRole("dialog", {
        name: t("common.confirmName", { name: "Fill timesheet" }, language),
      });
      for (const key of [
        "common.whatItDoes",
        "common.doesOnItsOwn",
        "common.asksYouFirst",
        "common.neverDoes",
      ] as const) {
        expect(within(dialog).getByRole("heading", { name: t(key, {}, language) })).toBeTruthy();
      }
      expect(within(dialog).getByRole("button", { name: t("common.confirm", {}, language) })).toBeTruthy();
      expect(within(dialog).getByRole("button", { name: t("common.cancel", {}, language) })).toBeTruthy();
    },
  );
});

test("ConfirmDialog without chatTarget calls flows.confirm with flowId, hash, and onItsOwn", async () => {
  const client = createFixtureRunnerClient({ scenario: "story-v2" });
  const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
  if (!flow) throw new Error("missing fill-timesheet flow");
  flow.hash = H1;
  flow.summary.state = "new";
  delete flow.confirmed;
  flow.touches = [
    {
      id: "read-notes",
      sentence: "Read the timesheet notes",
      effect: "read",
      fixedPlace: false,
      alwaysAsks: false,
      declared: "runs_alone",
      list: "on_its_own",
    },
  ];
  flow.lists = { onItsOwn: ["read-notes"], asksFirst: [], never: [] };
  flow.confirmLists = { onItsOwn: ["read-notes"], asksFirst: [], never: [] };

  let closed = 0;
  render(
    <RunnerProvider client={client}>
      <LanguageProvider language="en">
        <ToastProvider>
          <ConfirmDialog
            open={true}
            flowId="example.fill-timesheet"
            onClose={() => {
              closed += 1;
            }}
          />
        </ToastProvider>
      </LanguageProvider>
    </RunnerProvider>,
  );

  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  await waitFor(() => {
    expect((within(dialog).getByRole("button", { name: "Confirm" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

  await waitFor(() => {
    expect(client.calls.filter((c) => c.operation === "flows.confirm")).toEqual([
      {
        operation: "flows.confirm",
        input: { flowId: "example.fill-timesheet", hash: H1, onItsOwn: ["read-notes"] },
      },
    ]);
  });
  expect(closed).toBe(1);
});

test.each([
  ["en", "Changes files"],
  ["id", "Mengubah file"],
])("B-13.T27 confirmation identifies action and full place in %s", async (language, kind) => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    language,
    setup(client) {
      seedConfirmSetup(client);
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing flow");
      flow.touches[0] = {
        id: "write",
        sentence: "Reads the files in",
        effect: "local_write",
        place: { kind: "folder", value: "~/Documents", label: "Documents" },
        fixedPlace: true,
        alwaysAsks: false,
        declared: "runs_alone",
        list: "on_its_own",
      };
      flow.confirmLists.onItsOwn = ["write"];
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: language === "en" ? "Confirm" : "Konfirmasi" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(kind)).toBeTruthy();
  expect(within(dialog).getByText("Reads the files in")).toBeTruthy();
  expect(within(dialog).getByText("~/Documents")).toBeTruthy();
});

test.each([
  ["once with a command", true],
  ["never without one", false],
])("R-30 confirm dialog shows distinct input asks, and the command note %s", async (_label, command) => {
  renderApp("#/chat/chat-confirm-1", {
    scenario: "story-v2",
    setup(client) {
      seedConfirmSetup(client);
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing fill-timesheet flow");
      flow.inputs = [
        {
          id: "client",
          label: "Client",
          ask: "Which client?",
          type: "text",
          required: true,
          remember: false,
          line: "asks",
        },
        {
          id: "same",
          label: "Project",
          ask: " Project ",
          type: "text",
          required: true,
          remember: false,
          line: "asks",
        },
        { id: "none", label: "Date", type: "text", required: true, remember: false, line: "asks" },
      ];
      const touch = flow.touches.find((item) => item.id === "read-notes");
      if (!touch) throw new Error("missing read touch");
      if (!command) return;
      touch.effect = "run_command";
      touch.sentence = "Run command";
      touch.place = { kind: "command", value: "x", label: "command" };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" });
  expect(within(dialog).getByText("Which client?")).toBeTruthy();
  expect(within(dialog).getAllByText("Project")).toHaveLength(1);
  expect(within(dialog).queryByText("Date", { selector: "p" })).toBeNull();
  expect(within(dialog).queryAllByText(t("flows.commandNote"))).toHaveLength(command ? 1 : 0);
});
