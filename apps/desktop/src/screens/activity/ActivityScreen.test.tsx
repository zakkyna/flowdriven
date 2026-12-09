import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

test("TC-j25-03 empty Activity has three empty sections", async () => {
  renderApp("#/activity", { scenario: "empty" });
  const main = await screen.findByRole("main");
  expect(await within(main).findByText("Nothing needs you right now.")).toBeTruthy();
  expect(within(main).getByText("Nothing is running.")).toBeTruthy();
  expect(within(main).getByText("No activity to show.")).toBeTruthy();
});

test("TC-j25-01 Activity shows its sections in order", async () => {
  renderApp("#/activity", { scenario: "story-v2" });
  const main = await screen.findByRole("main");
  const needs = await within(main).findByRole("heading", { name: "Needs you" });
  const running = within(main).getByRole("heading", { name: "Running now" });
  const earlier = within(main).getByRole("heading", { name: "Earlier" });
  expect(needs.compareDocumentPosition(running) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(running.compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(main).getByText("Waiting for sign-in")).toBeTruthy();
});

test("TC-j25-02 Earlier offers filters", async () => {
  renderApp("#/activity", { scenario: "story-v2" });
  const problems = await screen.findByRole("button", { name: "Problems" });
  const section = () => {
    const earlier = within(screen.getByRole("main"))
      .getByRole("heading", { name: "Earlier" })
      .closest("section");
    if (!earlier) throw new Error("Missing Earlier section");
    return earlier;
  };
  fireEvent.click(problems);
  await waitFor(() => expect(section().querySelectorAll('a[href^="#/activity/"]')).toHaveLength(4));
  expect(within(section()).getByText("Waiting for sign-in")).toBeTruthy();
  expect(within(section()).getByText("Failed")).toBeTruthy();
  expect(within(section()).getByText("Stuck")).toBeTruthy();
  expect(within(section()).getByText("Stopped unexpectedly")).toBeTruthy();
  fireEvent.click(within(section()).getByRole("button", { name: "Finished" }));
  await waitFor(() => expect(within(section()).getByText("Build APK and upload it")).toBeTruthy());
  expect(within(section()).queryByText("Failed")).toBeNull();
  fireEvent.click(within(section()).getByRole("button", { name: "All" }));
  await waitFor(() => expect(within(section()).getByText("Failed")).toBeTruthy());
});

test("TC-j25-22 Stop calls runs.stop without a dialog", async () => {
  const { client } = renderApp("#/activity", { scenario: "story-v2" });
  const stop = await screen.findByRole("button", { name: "Stop" });
  expect(screen.queryByRole("dialog")).toBeNull();
  stop.click();
  expect(screen.queryByRole("dialog")).toBeNull();
  await vi.waitFor(() =>
    expect(client.calls).toContainEqual({ operation: "runs.stop", input: { runId: "run-supplier-running" } }),
  );
});

test("TC-j23-07 changed run is identified beside its decision", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-timesheet-wait");
      if (!run) throw new Error("Missing run");
      run.versionChanged = true;
    },
  });
  expect(
    await screen.findByText(
      "This flow changed after this run started. The run keeps the version you confirmed.",
    ),
  ).toBeTruthy();
});

test("TC-j25-46 waiting decision shows when it was asked", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    now: () => Date.parse("2026-11-21T12:00:00Z"),
    zone: "UTC",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.createdAt = "2026-11-20T07:41:00Z";
    },
  });
  expect(await screen.findByText("Asked yesterday 07:41")).toBeTruthy();
});

test("TC-j24-02 questions precede newest decisions and rail counts them", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const first = client.state.decisions[0];
      if (!first) throw new Error("Missing decision");
      first.summary = "Older decision";
      first.createdAt = "2026-11-20T01:00:00Z";
      client.state.decisions.push({
        ...structuredClone(first),
        id: "newer",
        summary: "Newer decision",
        createdAt: "2026-11-20T02:00:00Z",
      });
      client.state.chats.push({
        chat: {
          id: "scheduled",
          title: "Scheduled",
          updatedAt: "2026-11-20T03:00:00Z",
          from: "flowdriven",
          agent: "claude-code",
          model: "claude-sonnet-5-5",
          language: "en",
          waiting: true,
        },
        messages: [
          {
            id: "question",
            seq: 1,
            at: "2026-11-20T03:00:00Z",
            role: "flowdriven",
            kind: "card",
            outside: false,
            card: {
              type: "inputs_ask",
              state: "open",
              flowId: "example.fill-timesheet",
              name: "Fill timesheet",
              questionId: "question",
              missing: [{ inputId: "duration", label: "Duration", type: "duration" }],
              known: [],
              canUseLast: false,
            },
          },
        ],
        more: false,
        turn: { state: "idle", queued: 0 },
        composerText: "",
      });
    },
  });
  const question = await screen.findByText("Fill timesheet is waiting for your answer");
  const newer = screen.getByText("Newer decision");
  const older = screen.getByText("Older decision");
  expect(question.compareDocumentPosition(newer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "Answer in chat" })).toBeTruthy();
  expect(await screen.findByRole("link", { name: "Activity 3" })).toBeTruthy();
});

test("TC-j25-07 repeated runs explain the cause and offer Try again", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.state === "blocked");
      if (!run) throw new Error("Missing blocked run");
      run.cause = { code: "stuck_repeating" };
    },
  });
  const cause = await screen.findByText("The agent kept repeating itself.");
  const row = cause.parentElement;
  if (!row) throw new Error("Missing run row");
  expect(within(row).getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("TC-j25-03 Activity empty states appear in both languages", async () => {
  await renderAppBoth("#/activity", { scenario: "empty" }, async ({ language }) => {
    expect(
      await screen.findByText(
        language === "id" ? "Tidak ada yang perlu Anda lakukan sekarang." : "Nothing needs you right now.",
      ),
    ).toBeTruthy();
  });
});
