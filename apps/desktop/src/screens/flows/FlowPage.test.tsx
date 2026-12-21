import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

test("TC-j21-11 flow page sections in both languages", async () => {
  await renderAppBoth(
    "#/flows/example.fill-timesheet",
    { scenario: "story-v2" },
    async ({ client, language }) => {
      expect(await screen.findByRole("heading", { name: "Fill timesheet" })).toBeTruthy();
      for (const operation of ["flows.get", "rules.list", "readiness.check", "runs.list"]) {
        expect(client.calls.some((call) => call.operation === operation)).toBe(true);
      }
      expect(
        screen.getByRole("button", { name: language === "en" ? "Improve with chat" : "Perbaiki lewat chat" }),
      ).toBeTruthy();
    },
  );
});

test("TC-j21-28 delete needs confirmation", async () => {
  const { client } = renderApp("#/flows/example.weekly-supplier-report", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  const dialog = screen.getByRole("dialog", { name: "Delete Weekly supplier report?" });
  expect(within(dialog).getByText("This removes the flow from your list.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(client.calls.filter((call) => call.operation === "flows.delete")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  expect(await screen.findByText("This flow is running. Stop it first.")).toBeTruthy();
  expect(window.location.hash).toBe("#/flows/example.weekly-supplier-report");
});

test.each(["TC-j21-30", "TC-j24-17"])("%s revokes a standing rule without a dialog", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Ask me again" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.calls.filter((call) => call.operation === "rules.revoke")).toEqual([
    { operation: "rules.revoke", input: { ruleId: "rule-1" } },
  ]);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Ask me again" })).toBeNull());
  const asks = screen.getByRole("heading", { name: "Asks you first" }).closest("section") as HTMLElement;
  expect(within(asks).getByText("Log hours")).toBeTruthy();
});

test("TC-j21-38 permission off directs to Settings", async () => {
  renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2", permission: "off" });
  fireEvent.click(await screen.findByRole("button", { name: "Open Settings" }));
  expect(window.location.hash).toBe("#/settings");
});

test("TC-j21-39 unknown flow", async () => {
  renderApp("#/flows/example.nope", { scenario: "story-v2" });
  expect(await screen.findByText("Flow not found")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go to Flows" }));
  expect(window.location.hash).toBe("#/flows");
});

test.each(["TC-j23-01", "TC-j23-02"])("%s improve opens a flow chat", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Improve with chat" }));
  expect(await screen.findByText("What should change in Fill timesheet?")).toBeTruthy();
  expect(client.calls).toContainEqual({
    operation: "chats.create",
    input: { subject: { kind: "improve", flowId: "example.fill-timesheet" } },
  });
  expect(screen.getByRole("button", { name: "Also email me a summary" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Run it every weekday at 17:00" })).toBeTruthy();
});

test("TC-j23-17 changed flow offers confirmation", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (flow) flow.summary.state = "changed";
    },
  });
  expect(await screen.findByText("Changed: confirm again")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("dialog", { name: "Confirm Fill timesheet again?" })).toBeTruthy();
});

test("TC-j21-11 content and section order", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    permission: "off",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.summary.madeFromSkill = { skillId: "claude-code:timesheet-skill", name: "timesheet-skill" };
      flow.inputs.push({
        id: "note",
        label: "Note",
        type: "text",
        required: false,
        remember: false,
        line: "optional",
        example: "A note",
      });
      flow.inputs.push({
        id: "date",
        label: "Date",
        type: "date",
        required: false,
        remember: false,
        line: "default",
        default: { kind: "today" },
        example: "today",
      });
      client.state.runs = client.state.runs.filter((run) => run.flowId !== flow.summary.id);
    },
  });
  await screen.findByRole("heading", { name: "Fill timesheet" });
  const main = screen.getByRole("main");
  await waitFor(() => expect(client.calls.some((call) => call.operation === "runs.list")).toBe(true));
  const text = main.textContent ?? "";
  let position = -1;
  for (const label of [
    "What it does",
    "What it needs",
    "Shows the answer in the chat",
    "Does on its own",
    "Asks you first",
    "Never does",
    "Schedule",
    "Needs you",
    "Recent activity",
  ]) {
    const next = text.indexOf(label, position + 1);
    expect(next, label).toBeGreaterThan(position);
    position = next;
  }
  expect(text).toContain("Made from the skill timesheet-skill");
  expect(text).toContain("Remembers your last answer: Example Corp");
  expect(text).toContain("Default: Today");
  expect(text).toContain("Asks you");
  expect(text).toContain("Optional");
  expect(text).toContain("(you allowed this)");
  expect(text).toContain("No activity yet.");
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
});

test("TC-j21-28 idle delete navigates to Flows", async () => {
  const { client } = renderApp("#/flows/example.weekly-supplier-report", {
    scenario: "story-v2",
    setup(client) {
      client.state.runs = client.state.runs.filter((run) => run.flowId !== "example.weekly-supplier-report");
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(window.location.hash).toBe("#/flows"));
  expect(client.calls.filter((call) => call.operation === "flows.delete")).toEqual([
    { operation: "flows.delete", input: { flowId: "example.weekly-supplier-report" } },
  ]);
});

test("TC-j21-38 requirement sign in calls readiness.install", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      client.state.readiness["example.fill-timesheet"] = {
        flowId: "example.fill-timesheet",
        flowName: "Fill timesheet",
        checkedAt: "2026-11-20T03:00:00.000Z",
        ready: false,
        items: [
          {
            requirementId: "timesheet",
            name: "timesheet service",
            type: "account",
            why: "Log hours",
            required: true,
            sensitive: false,
            state: "needs_login",
            detail: "Sign in to the timesheet service",
            route: { via: "native", risk: "official" },
            autoInstall: "guided",
            guide: { steps: ["Sign in"], commands: [], verified: false },
            checkedAt: "2026-11-20T03:00:00.000Z",
          },
        ],
      };
    },
  });
  expect(await screen.findByText("Sign in to the timesheet service")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sign in to timesheet service" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "readiness.install",
      input: { flowId: "example.fill-timesheet", requirementId: "timesheet" },
    }),
  );
});

test.each([
  ["17:00", false],
  ["09:00", true],
] as const)("TC-j23-02 weekday chip at %s", async (time, expected) => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.summary.schedule = {
        type: "weekdays",
        time,
        whenItsTime: "ask",
        needsAnswers: false,
        canUseLast: false,
      };
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Improve with chat" }));
  await screen.findByText("What should change in Fill timesheet?");
  expect(screen.getByRole("button", { name: "Also email me a summary" })).toBeTruthy();
  expect(!!screen.queryByRole("button", { name: "Run it every weekday at 17:00" })).toBe(expected);
});

test("TC-j23-17 skill change is shown in confirmation and cancel writes nothing", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.summary.state = "changed";
      flow.changes = [
        { sign: "~", text: "timesheet-skill", code: "skill_changed", skill: "timesheet-skill" },
      ];
    },
  });
  expect(await screen.findByText("The skill timesheet-skill changed")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet again?" });
  expect(within(dialog).getByText(/The skill timesheet-skill changed/)).toBeTruthy();
  for (const title of ["What changed", "What it does", "Does on its own", "Asks you first", "Never does"])
    expect(within(dialog).getByRole("heading", { name: title })).toBeTruthy();
  expect(within(dialog).queryByText(/Still allowed by your rule|Your rule ends/)).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(client.calls.filter((call) => call.operation === "flows.confirm")).toHaveLength(0);
  expect(screen.getByText("Changed: confirm again")).toBeTruthy();
});

test("TC-j21-11 new flow shows confirm and no inputs", async () => {
  renderApp("#/flows/example.email-triage", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.email-triage");
      if (!flow) throw new Error("fixture flow missing");
      flow.summary.state = "new";
      flow.inputs = [];
      flow.result.kind = "report";
    },
  });
  expect(await screen.findByText("Check this flow once, then confirm it.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Confirm" })).toBeTruthy();
  expect(screen.getByText("Nothing. It runs without asking you.")).toBeTruthy();
  expect(screen.getByText("Leaves a report in Activity")).toBeTruthy();
});

test.each([
  ["needs_login", "Sign in to Claude Code", "agents.signIn"],
  ["not_installed", "Set up Claude Code", "agents.setUp"],
] as const)("TC-j21-25 agent %s action", async (state, label, operation) => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const agent = client.state.agents.find((item) => item.id === "claude-code");
      if (!agent) throw new Error("fixture agent missing");
      agent.state = state;
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: label }));
  await waitFor(() => expect(client.calls).toContainEqual({ operation, input: { agentId: "claude-code" } }));
});

test("TC-j23-01 suggestion sends the selected chip", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Improve with chat" }));
  fireEvent.click(await screen.findByRole("button", { name: "Also email me a summary" }));
  await waitFor(() =>
    expect(
      client.calls.some(
        (call) =>
          call.operation === "chats.act" &&
          typeof call.input === "object" &&
          call.input !== null &&
          "action" in call.input &&
          call.input.action === "suggestion",
      ),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(
      client.state.chats.some((chat) =>
        chat.messages.some(
          (message) => message.role === "person" && message.line?.key === "chat.improveSummary",
        ),
      ),
    ).toBe(true),
  );
  expect((await screen.findAllByText("Also email me a summary")).length).toBeGreaterThan(1);
});

test("TC-j23-17 confirm submits the changed hash and allowed touches", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.summary.state = "changed";
    },
  });
  const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
  if (!flow) throw new Error("fixture flow missing");
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet again?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "flows.confirm",
      input: { flowId: "example.fill-timesheet", hash: flow.hash, onItsOwn: flow.confirmLists.onItsOwn },
    }),
  );
  await waitFor(() => expect(screen.queryByText("Changed: confirm again")).toBeNull());
});

test("TC-j23-06 saved change appears under Asks you first", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.touches.push({
        id: "email-summary",
        sentence: "Email me a summary",
        effect: "send",
        fixedPlace: false,
        alwaysAsks: true,
        declared: "asks_first",
        list: "asks_first",
      });
      flow.lists.asksFirst.push("email-summary");
    },
  });
  const asks = (await screen.findByRole("heading", { name: "Asks you first" })).closest(
    "section",
  ) as HTMLElement;
  expect(within(asks).getByText("Email me a summary")).toBeTruthy();
  expect(screen.queryByText("Changed: confirm again")).toBeNull();
});

test("TC-j23-17 matching rule remains and changed place asks after confirmation", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      const rule = client.state.rules.find((item) => item.id === "rule-1");
      if (!flow || !rule) throw new Error("fixture missing");
      flow.summary.state = "changed";
      flow.confirmLists.onItsOwn.push("log-hours");
      const other = { ...rule, id: "rule-2", touchId: "save-report", sentence: "Save report" };
      client.state.rules.push(other);
      flow.rules.push(other);
      flow.touches.push({
        id: "save-report",
        sentence: "Save report",
        effect: "change",
        place: { kind: "account", value: "other-account", label: "Other account" },
        fixedPlace: true,
        alwaysAsks: false,
        declared: "asks_first",
        list: "asks_first",
      });
      flow.confirmLists.asksFirst.push("save-report");
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Confirm" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Fill timesheet again?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(client.state.rules.map((rule) => rule.id)).toContain("rule-1"));
  await waitFor(() => expect(client.state.rules.map((rule) => rule.id)).not.toContain("rule-2"));
  const own = screen.getByRole("heading", { name: "Does on its own" }).closest("section") as HTMLElement;
  const asks = screen.getByRole("heading", { name: "Asks you first" }).closest("section") as HTMLElement;
  expect(await within(own).findByText("Log hours (you allowed this)")).toBeTruthy();
  expect(await within(asks).findByText("Save report")).toBeTruthy();
});

test("TC-j23-06 saving a change updates the flow page", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("fixture chat missing");
      chat.messages.push({
        id: "page-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "page-draft",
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
                  sentence: "Email me a summary",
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
  fireEvent.click(await screen.findByRole("button", { name: "Save change" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save change" })).toBeNull());
  window.location.hash = "#/flows/example.fill-timesheet";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  const asks = (await screen.findByRole("heading", { name: "Asks you first" })).closest(
    "section",
  ) as HTMLElement;
  expect(await within(asks).findByText("Email me a summary")).toBeTruthy();
  expect(screen.queryByText("Changed: confirm again")).toBeNull();
});

test("B-19.T7(a) TC-j21-11 description has valid HTML", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
    await screen.findByText("Fill timesheet", { selector: "[class*='description'] *" });
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

test("B-19.T7(c) TC-j21-11 ready flow has no needs-you section", async () => {
  renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2", permission: "on" });
  await screen.findByRole("heading", { name: "Recent activity" });
  expect(screen.queryByRole("heading", { name: "Needs you" })).toBeNull();
});

test("B-18.T5 TC-j21-11 empty action lists say Nothing in both languages", async () => {
  await renderAppBoth(
    "#/flows/example.fill-timesheet",
    {
      scenario: "story-v2",
      setup(client) {
        const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
        if (!flow) throw new Error("fixture flow missing");
        flow.touches = [];
      },
    },
    async ({ language }) => {
      await screen.findByRole("heading", {
        name: language === "en" ? "Does on its own" : "Dilakukan sendiri",
      });
      expect(screen.getAllByText(language === "en" ? "Nothing" : "Tidak ada")).toHaveLength(2);
    },
  );
});

test.each(["installing", "waiting_login", "unknown"] as const)(
  "B-19.T7(c) TC-j21-11 agent %s remains visible",
  async (state) => {
    renderApp("#/flows/example.fill-timesheet", {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        const agent = client.state.agents.find((item) => item.id === "claude-code");
        if (!agent) throw new Error("fixture agent missing");
        agent.state = state;
      },
    });
    await screen.findByRole("heading", { name: "Recent activity" });
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
  },
);

test.each([false, true])("B-18.T5 TC-j21-11 derives never rows with send=%s", async (send) => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.touches = [
        {
          id: "read",
          sentence: "Read",
          effect: "read",
          fixedPlace: false,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
        {
          id: "write",
          sentence: "Write",
          effect: "local_write",
          fixedPlace: false,
          alwaysAsks: false,
          declared: "asks_first",
          list: "asks_first",
        },
        ...(send
          ? [
              {
                id: "send",
                sentence: "Send",
                effect: "send" as const,
                fixedPlace: false,
                alwaysAsks: true,
                declared: "asks_first" as const,
                list: "asks_first" as const,
              },
            ]
          : []),
        {
          id: "forbidden",
          sentence: "Never delete this entry",
          effect: "delete",
          fixedPlace: false,
          alwaysAsks: true,
          declared: "not_allowed",
          list: "never",
        },
      ];
    },
  });
  const section = (await screen.findByRole("heading", { name: "Never does" })).closest(
    "section",
  ) as HTMLElement;
  const rows = within(section)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
  expect(rows).toEqual([
    "Deletes Never delete this entry",
    ...(send ? [] : ["Sends messages"]),
    "Posts in public",
    "Pays for anything",
    "Deletes anything",
    "Merges code",
  ]);
});

test("B-13.T23 TC-j21-11 saved flow shows its required result check", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("fixture flow missing");
      flow.touches = [];
      const step = flow.manifest.steps[0];
      if (!step) throw new Error("fixture step missing");
      step.checks = [{ type: "user", summary: "Review result", required: true }];
    },
  });
  const heading = await screen.findByRole("heading", { name: "Asks you first" });
  const section = heading.closest("section");
  if (!section) throw new Error("missing section");
  expect(within(section).getByText("You check the result of: Fill timesheet")).toBeTruthy();
  expect(within(section).queryByText("Nothing")).toBeNull();
});

test("B-13.T24(b) TC-j21-11 What it needs mentions the result check", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      const step = flow?.manifest.steps[0];
      if (!flow || !step) throw new Error("fixture flow or step missing");
      flow.inputs = [];
      step.checks = [{ type: "user", summary: "Review result", required: true }];
    },
  });
  const heading = await screen.findByRole("heading", { name: "What it needs" });
  const section = heading.closest("section");
  if (!section) throw new Error("missing section");
  expect(within(section).queryByText("Nothing. It runs without asking you.")).toBeNull();
  expect(within(section).getByText("It runs on its own and you check the result.")).toBeTruthy();
});

test.each([
  ["en", "Changes files"],
  ["id", "Mengubah file"],
])("B-13.T27 flow permission identifies action and full place in %s", async (language, kind) => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    language,
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing flow");
      flow.touches = [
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
    },
  });
  expect(await screen.findByText("Reads the files in")).toBeTruthy();
  expect(screen.getByText(kind)).toBeTruthy();
  expect(screen.getByText("Reads the files in")).toBeTruthy();
  expect(screen.getByText("~/Documents")).toBeTruthy();
});

test("B-13.T29 flow page shows the folder and action for a never-prefixed allowed touch", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("missing flow");
      flow.touches = [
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
      ];
    },
  });
  expect(await screen.findByText("Writes files")).toBeTruthy();
  expect(screen.getByText("Changes files")).toBeTruthy();
  expect(screen.getByText("~/fd-walk-test/in")).toBeTruthy();
});

test("R-1 own actions name the full folder in their sentence", async () => {
  renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
      if (!flow) throw new Error("Missing flow");
      flow.touches = [
        {
          id: "read-folder",
          sentence: "Reads the in folder",
          effect: "read",
          place: { kind: "folder", label: "in", value: "~/fd-try/in" },
          fixedPlace: true,
          alwaysAsks: false,
          declared: "runs_alone",
          list: "on_its_own",
        },
      ];
    },
  });
  const section = (await screen.findByRole("heading", { name: "Does on its own" })).closest(
    "section",
  ) as HTMLElement;
  expect(within(section).getByText("Reads ~/fd-try/in")).toBeTruthy();
  expect(within(section).queryByText("Reads the in folder")).toBeNull();
});

test("R-1 saved change keeps its touch labels on the flow page", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    setup(client) {
      const chat = client.state.chats.find((item) => item.chat.id === "c1");
      if (!chat) throw new Error("fixture chat missing");
      chat.messages.push({
        id: "page-change",
        seq: 999,
        at: "2026-11-20T03:00:00.000Z",
        role: "flowdriven",
        kind: "card",
        outside: false,
        card: {
          type: "change",
          state: "open",
          draft: {
            id: "page-draft",
            kind: "change",
            state: "drafted",
            name: "Fill timesheet",
            nameAdjusted: false,
            flowId: "example.fill-timesheet",
            steps: [{ title: "Send the saved report", asksFirst: true }],
            inputs: [],
            result: "chat",
            schedule: { type: "manual", whenItsTime: "ask", needsAnswers: false, canUseLast: false },
            lists: {
              onItsOwn: [],
              asksFirst: [
                {
                  id: "email-summary",
                  sentence: "Send the saved report",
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
            changes: [{ sign: "+", text: "Send the saved report" }],
          },
        },
      });
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Save change" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save change" })).toBeNull());
  window.location.hash = "#/flows/example.fill-timesheet";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  const asks = (await screen.findByRole("heading", { name: "Asks you first" })).closest(
    "section",
  ) as HTMLElement;
  expect(await within(asks).findByText("Send the saved report")).toBeTruthy();
  expect(within(asks).getByText("Sends a message")).toBeTruthy();
  expect(within(asks).queryByText("Email me a summary")).toBeNull();
});
