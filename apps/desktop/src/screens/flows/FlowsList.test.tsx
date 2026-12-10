import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

const ids = [
  "TC-j21-01",
  "TC-j21-02",
  "TC-j21-03",
  "TC-j21-05",
  "TC-j21-07",
  "TC-j21-10",
  "TC-j21-23",
  "TC-j21-37",
  "TC-j21-41",
];
test("TC-j21-01 list in both languages", async () => {
  await renderAppBoth("#/flows", { scenario: "story-v2" }, async ({ client, language }) => {
    expect(
      await screen.findByText(
        language === "en"
          ? "Tasks you set up once. Run them whenever you like, or on a schedule."
          : "Pekerjaan yang Anda siapkan sekali. Jalankan kapan saja atau sesuai jadwal.",
      ),
    ).toBeTruthy();
    expect(client.calls.some((c) => c.operation === "flows.list")).toBe(true);
    expect(await within(screen.getByRole("main")).findAllByRole("article")).toHaveLength(5);
  });
});
for (const id of ids.slice(1))
  test(`${id} shows the flow list action`, async () => {
    renderApp("#/flows", { scenario: id === "TC-j21-41" ? "empty" : "story-v2" });
    expect(await screen.findByRole("button", { name: "Make a new flow" })).toBeTruthy();
    if (id === "TC-j21-41") expect(await screen.findByText("No flows yet")).toBeTruthy();
    if (id === "TC-j21-37") {
      fireEvent.click(screen.getByRole("button", { name: "Make a new flow" }));
      expect(within(screen.getByRole("dialog")).getByText("Choose how to start.")).toBeTruthy();
    }
  });

test("TC-j21-02 card states and one action each", async () => {
  renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      for (const flow of client.state.flows) {
        if (flow.summary.id === "example.weekly-supplier-report") {
          flow.summary.live = null;
          flow.summary.lastRun = { runId: "r1", state: "done", at: "2026-11-20T03:00:00.000Z" };
        }
        if (flow.summary.id === "example.build-apk") flow.summary.live = "running";
        if (flow.summary.id === "example.email-triage") flow.summary.state = "new";
        if (flow.summary.id === "example.job-review") flow.summary.state = "changed";
      }
    },
  });
  for (const [name, action, badge] of [
    ["Weekly supplier report", "Run", "Finished"],
    ["Build APK and upload it", "Running…", "Running now"],
    ["Fill timesheet", "See what's waiting", "Needs you"],
    ["Email triage", "Confirm first", "New: confirm it once"],
    ["Job review", "Confirm first", "Changed: confirm again"],
  ] as const) {
    const card = (await within(await screen.findByRole("main")).findByRole("link", { name })).closest(
      "article",
    );
    expect(card).toBeTruthy();
    const ui = within(card as HTMLElement);
    expect(ui.getByRole("button", { name: action })).toBeTruthy();
    expect(ui.getAllByRole("button")).toHaveLength(1);
    expect(ui.getByText(new RegExp(badge))).toBeTruthy();
  }
});

test("TC-j21-03 schedule, result, and missing answers", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((f) => f.summary.id === "example.fill-timesheet");
      if (flow)
        flow.summary.schedule = {
          type: "weekdays",
          time: "17:00",
          whenItsTime: "ask",
          needsAnswers: true,
          canUseLast: false,
        };
      const build = client.state.flows.find((f) => f.summary.id === "example.build-apk");
      if (build)
        build.summary.schedule = {
          type: "weekly",
          day: "mon",
          time: "08:00",
          whenItsTime: "ask",
          needsAnswers: false,
          canUseLast: false,
        };
      const job = client.state.flows.find((f) => f.summary.id === "example.job-review");
      if (job)
        job.summary.schedule = {
          type: "after",
          afterFlow: { id: "example.build-apk", name: "Build APK and upload it" },
          whenItsTime: "ask",
          needsAnswers: false,
          canUseLast: false,
        };
    },
  });
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Fill timesheet" })
  ).closest("article") as HTMLElement;
  expect(within(card).getByText("Every weekday at 17:00")).toBeTruthy();
  expect(within(card).getByText("Answer in chat")).toBeTruthy();
  expect(within(card).getByText("Asks you: Duration, What you did")).toBeTruthy();
  expect(screen.getByText("Every Monday at 08:00")).toBeTruthy();
  expect(screen.getByText("After Build APK and upload it finishes")).toBeTruthy();
  const report = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Weekly supplier report" })
  ).closest("article") as HTMLElement;
  expect(within(report).getByText("Only when I start it")).toBeTruthy();
  expect(within(report).getByText("Report")).toBeTruthy();
  expect(within(report).queryByText(/Asks you:/)).toBeNull();
  const flow = client.state.flows.find((f) => f.summary.id === "example.fill-timesheet");
  if (flow) flow.summary.asksFor = ["What you did"];
  act(() => client.emit({ type: "changed", topics: ["flows"] }));
  expect(await within(card).findByText("Asks you: What you did")).toBeTruthy();
});

test("TC-j21-05 starts a run with source and shows the notice", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      const f = client.state.flows.find((f) => f.summary.id === "example.weekly-supplier-report");
      if (f) f.summary.live = null;
    },
  });
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Weekly supplier report" })
  ).closest("article") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Run" }));
  expect(await screen.findByText("Started Weekly supplier report. Follow it in Activity.")).toBeTruthy();
  expect(client.calls).toContainEqual({
    operation: "flows.start",
    input: { flowId: "example.weekly-supplier-report", source: "flows" },
  });
  expect(window.location.hash).toBe("#/flows");
  expect(
    ((await within(card).findByRole("button", { name: "Running…" })) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("TC-j21-07 missing details opens the question chat", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      const f = client.state.flows.find((f) => f.summary.id === "example.fill-timesheet");
      if (f) f.summary.live = null;
    },
  });
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Fill timesheet" })
  ).closest("article") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Run" }));
  await screen.findByRole("heading", { name: "Chats" });
  expect(window.location.hash).toMatch(/^#\/chat\//);
  expect(client.calls).toContainEqual({
    operation: "flows.start",
    input: { flowId: "example.fill-timesheet", source: "flows" },
  });
  expect(screen.queryByText(/Started Fill timesheet/)).toBeNull();
});

test("TC-j21-10 confirmation calls flows.confirm before Run appears", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      const f = client.state.flows.find((f) => f.summary.id === "example.email-triage");
      if (f) f.summary.state = "new";
    },
  });
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Email triage" })
  ).closest("article") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Confirm first" }));
  const dialog = await screen.findByRole("dialog", { name: "Confirm Email triage?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(await within(card).findByRole("button", { name: "Run" })).toBeTruthy();
  expect(within(card).queryByText("New: confirm it once")).toBeNull();
  expect(
    client.calls.some(
      (c) =>
        c.operation === "flows.confirm" &&
        typeof c.input === "object" &&
        c.input !== null &&
        "flowId" in c.input &&
        c.input.flowId === "example.email-triage",
    ),
  ).toBe(true);
});

test("TC-j21-23 permission refusal opens the permission dialog", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    permission: "off",
    setup(client) {
      const f = client.state.flows.find((f) => f.summary.id === "example.weekly-supplier-report");
      if (f) f.summary.live = null;
    },
  });
  const count = client.state.runs.length;
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Weekly supplier report" })
  ).closest("article") as HTMLElement;
  fireEvent.click(within(card).getByRole("button", { name: "Run" }));
  expect(await screen.findByText("FlowDriven may not run your AI agents.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Turn on permission" }));
  const dialog = screen.getByRole("dialog", { name: "Before you start" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Give permission" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "settings.update",
      input: { patch: { agentPermission: "on" } },
    }),
  );
  expect(client.state.runs).toHaveLength(count);
  expect(window.location.hash).toBe("#/flows");
});

test("TC-j21-37 opening choice does not create chat", async () => {
  const { client } = renderApp("#/flows", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  expect(client.calls.filter((c) => c.operation === "chats.create")).toHaveLength(0);
  expect(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Describe it in chat" }),
  ).toBeTruthy();
});

test("TC-j21-41 empty screen has no cards and opens the choice", async () => {
  const { container } = renderApp("#/flows", { scenario: "empty" });
  expect(await screen.findByText("No flows yet")).toBeTruthy();
  expect(container.querySelectorAll("article")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Make a new flow" }));
  expect(within(screen.getByRole("dialog")).getByText("Choose how to start.")).toBeTruthy();
});

test("TC-j21-02 failed and stopped results and waiting navigation", async () => {
  const { client } = renderApp("#/flows", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((f) => f.summary.id === "example.weekly-supplier-report");
      if (flow) {
        flow.summary.live = null;
        flow.summary.lastRun = { runId: "r1", state: "failed", at: "2026-11-20T03:00:00.000Z" };
      }
    },
  });
  const card = (
    await within(await screen.findByRole("main")).findByRole("link", { name: "Weekly supplier report" })
  ).closest("article") as HTMLElement;
  expect(within(card).getByText("Failed")).toBeTruthy();
  const flow = client.state.flows.find((f) => f.summary.id === "example.weekly-supplier-report");
  if (flow?.summary.lastRun) flow.summary.lastRun.state = "stopped";
  act(() => client.emit({ type: "changed", topics: ["runs"] }));
  expect(await within(card).findByText("Stopped by you")).toBeTruthy();
  const waiting = (
    await within(screen.getByRole("main")).findByRole("link", { name: "Fill timesheet" })
  ).closest("article") as HTMLElement;
  fireEvent.click(within(waiting).getByRole("button", { name: "See what's waiting" }));
  expect(window.location.hash).toBe("#/activity");
});

test("TC-j21-41 rail search in an empty app finds nothing", async () => {
  renderApp("#/flows", { scenario: "empty" });
  expect(await screen.findByText("No flows yet")).toBeTruthy();
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  const dialog = screen.getByRole("dialog", { name: "Search" });
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "anything" } });
  expect(await within(dialog).findByText('Nothing found for "anything".')).toBeTruthy();
  expect(within(dialog).queryByRole("option")).toBeNull();
});

test("TC-j21-37 Improve with chat creates a chat for this flow", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Improve with chat" }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/chat\//));
  expect(client.calls.filter((call) => call.operation === "chats.create")).toEqual([
    { operation: "chats.create", input: { subject: { kind: "improve", flowId: "example.fill-timesheet" } } },
  ]);
});
