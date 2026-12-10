import type { RunDetail, RunSummary } from "@flowdriven/contracts";
import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

function makeRunSummary(overrides: Partial<RunSummary> & { id: string }): RunSummary {
  return {
    flowId: "example.build-apk",
    flowName: "Build APK and upload it",
    flowVersion: "1.0.0",
    flowHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    source: "chat",
    agent: "claude-code",
    model: "claude-sonnet-5-5",
    chatId: "c1",
    versionChanged: false,
    oneTime: false,
    project: "Project Example",
    state: "running",
    startedAt: "2026-11-20T02:30:00.000Z",
    ...overrides,
  };
}

function makeRunDetail(summary: RunSummary): RunDetail {
  return {
    ...summary,
    inputs: [],
    steps: [],
    approvalIds: [],
    outputs: [],
    usage: [],
    estimatedCostUsd: 0,
    notes: [],
    skippedStarts: [],
    attemptLog: [],
    decisionLines: [],
    costLine: { kind: "plan" },
    canRunAgain: true,
    canTryAgain: false,
  };
}

function seedRunsCard(
  client: FixtureRunnerClient,
  id: string,
  seq: number,
  runs: RunSummary[],
  mode: "single" | "chain" | "together" = "single",
) {
  const chat = client.state.chats.find((item) => item.chat.id === "c1");
  if (!chat) throw new Error("Missing chat c1");
  chat.messages.push({
    id,
    seq,
    at: "2026-11-20T02:30:00.000Z",
    role: "flowdriven",
    kind: "card",
    outside: false,
    card: {
      type: "runs",
      state: "open",
      mode,
      runs,
      notStarted: [],
    },
  });
}

test("TC-j20-53 TC-j20-25 run card shows name, state words with icon, track, step, agent, after-start and queued notice", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(client) {
      seedRunsCard(
        client,
        "msg-runs-states",
        10,
        [
          makeRunSummary({
            id: "run-queued",
            state: "queued",
            behind: { runId: "run-earlier", needsYou: true },
            waiting: { reason: "flow_overlap" },
          }),
          makeRunSummary({ id: "run-checking", state: "checking" }),
          makeRunSummary({
            id: "run-running",
            state: "running",
            currentStep: { index: 2, count: 4, title: "Build the APK" },
          }),
          makeRunSummary({ id: "run-waiting", state: "waiting_approval" }),
          makeRunSummary({
            id: "run-done",
            state: "done",
            reportFirstLine: "Uploaded app-release.apk",
          }),
          makeRunSummary({
            id: "run-after",
            flowId: "example.fill-timesheet",
            flowName: "Fill timesheet",
            state: "running",
            source: "after",
            startWords: { key: "run.startedAfter", params: { flow: "Build APK and upload it" } },
          }),
        ],
        "chain",
      );
    },
  });

  const stepLine = await screen.findByText("Step 2 of 4: Build the APK");
  const group = stepLine.closest("article")?.parentElement;
  if (!group) throw new Error("Missing run card group");
  const cards = within(group)
    .getAllByRole("link", { name: "Details" })
    .map((link) => link.closest("article"))
    .filter((card): card is HTMLElement => card !== null);
  expect(cards).toHaveLength(6);

  const [queuedCard, checkingCard, runningCard, waitingCard, doneCard, afterCard] = cards;
  if (!queuedCard || !checkingCard || !runningCard || !waitingCard || !doneCard || !afterCard) {
    throw new Error("Missing run cards");
  }

  for (const [card, badgeText] of [
    [queuedCard, "Waiting to start"],
    [checkingCard, "Starting"],
    [runningCard, "Running"],
    [waitingCard, "Needs you"],
    [doneCard, "Finished"],
  ] as const) {
    expect(within(card).getByText("Build APK and upload it")).toBeTruthy();
    expect(within(card).getByText("Claude Code · Sonnet 5.5")).toBeTruthy();
    const badgeTextNode = within(card).getByText(badgeText);
    expect(badgeTextNode.parentElement?.querySelector("svg")).toBeTruthy();
  }

  const meter = within(runningCard).getByRole("meter", { name: "Step 2 of 4" });
  expect(meter.getAttribute("aria-valuemin")).toBe("0");
  expect(meter.getAttribute("aria-valuemax")).toBe("4");
  expect(meter.getAttribute("aria-valuenow")).toBe("2");
  expect(within(runningCard).getByText("Step 2 of 4: Build the APK")).toBeTruthy();
  expect(within(runningCard).getByRole("button", { name: "Stop" })).toBeTruthy();

  expect(within(doneCard).queryByRole("button", { name: "Stop" })).toBeNull();
  expect(within(doneCard).getByText("Finished: Uploaded app-release.apk")).toBeTruthy();

  expect(within(queuedCard).getByText("Waiting for the earlier run of this flow")).toBeTruthy();
  expect(within(queuedCard).getByText("The earlier run needs you first.")).toBeTruthy();
  expect(within(queuedCard).getByRole("link", { name: "See what it needs" }).getAttribute("href")).toBe(
    "#/activity/run-earlier",
  );

  expect(
    within(afterCard).getByText("Started by itself after Build APK and upload it finished."),
  ).toBeTruthy();
});

test("TC-j20-37 Stop button on run card asks nothing, calls runs.stop, updates badge and hides Stop", async () => {
  const runningSummary = makeRunSummary({
    id: "run-stop-1",
    state: "running",
    currentStep: { index: 1, count: 3, title: "Build the APK" },
  });
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      c.state.runs.push(makeRunDetail(runningSummary));
      seedRunsCard(c, "msg-run-stop-1", 10, [runningSummary]);
    },
  });

  const stopButton = await screen.findByRole("button", { name: "Stop" });
  const card = stopButton.closest("article");
  if (!card) throw new Error("Missing run card");

  fireEvent.click(stopButton);
  expect(screen.queryByRole("dialog")).toBeNull();

  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "runs.stop")).toEqual([
      { operation: "runs.stop", input: { runId: "run-stop-1" } },
    ]),
  );
  expect(await within(card).findByText("Stopped by you")).toBeTruthy();
  expect(within(card).queryByRole("button", { name: "Stop" })).toBeNull();
});

test("TC-SR8-02 Stop needs no dialog and a second Stop changes nothing", async () => {
  const runningSummary = makeRunSummary({ id: "run-stop-2", state: "running" });
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      c.state.runs.push(makeRunDetail(runningSummary));
      seedRunsCard(c, "msg-run-stop-2", 10, [runningSummary]);
    },
  });

  const stopButton = await screen.findByRole("button", { name: "Stop" });
  fireEvent.click(stopButton);
  expect(screen.queryByRole("dialog")).toBeNull();

  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "runs.stop")).toEqual([
      { operation: "runs.stop", input: { runId: "run-stop-2" } },
    ]),
  );
  const second = await client.call("runs.stop", { runId: "run-stop-2" });
  expect(second.changed).toBe(false);
  expect(second.run.state).toBe("stopped");
});

test("TC-j31-09 run card keeps recorded agent and model after chats.setAgent and Details opens run route", async () => {
  const opusRun = makeRunSummary({
    id: "run-opus-1",
    state: "running",
    agent: "claude-code",
    model: "claude-opus-5-5",
  });
  const { client } = renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(c) {
      c.state.runs.push(makeRunDetail(opusRun));
      seedRunsCard(c, "msg-run-opus", 10, [opusRun]);
    },
  });

  const cardText = await screen.findByText("Claude Code · Opus 5.5");
  const card = cardText.closest("article");
  if (!card) throw new Error("Missing opus run card");

  await client.call("chats.setAgent", {
    chatId: "c1",
    agent: "claude-code",
    model: "claude-sonnet-5-5",
  });

  expect(await screen.findByText("Now using Claude Code · Sonnet 5.5")).toBeTruthy();
  expect(within(card).getByText("Claude Code · Opus 5.5")).toBeTruthy();

  fireEvent.click(within(card).getByRole("link", { name: "Details" }));
  await waitFor(() => expect(window.location.hash).toBe("#/activity/run-opus-1"));
});

test("TC-j20-67 repeating run card shows stuck state with icon and repetition message", async () => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language: "en",
    setup(client) {
      seedRunsCard(client, "msg-run-repeat", 10, [
        makeRunSummary({
          id: "run-repeating-1",
          state: "blocked",
          cause: { code: "stuck_repeating" },
        }),
      ]);
    },
  });

  const reason = await screen.findByText("The agent kept repeating itself.");
  const card = reason.closest("article");
  if (!card) throw new Error("Missing repeating run card");
  const stuckText = within(card).getByText("Stuck");
  expect(stuckText.parentElement?.querySelector("svg")).toBeTruthy();
});

test("run cards follow app language in English and Indonesian", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        seedRunsCard(client, "msg-run-both-1", 10, [
          makeRunSummary({
            id: "run-both-running",
            state: "running",
            currentStep: { index: 1, count: 2, title: "Build the APK" },
          }),
          makeRunSummary({
            id: "run-both-stuck",
            state: "blocked",
            cause: { code: "stuck_repeating" },
          }),
        ]);
      },
    },
    async ({ language }) => {
      const runningBadge = await screen.findByText(t("status.running", {}, language));
      const group = runningBadge.closest("article")?.parentElement;
      if (!group) throw new Error("Missing run card group");
      expect(
        within(group).getByText(
          t("chat.stepProgress", { current: 1, total: 2, title: "Build the APK" }, language),
        ),
      ).toBeTruthy();
      expect(within(group).getByRole("button", { name: t("common.stop", {}, language) })).toBeTruthy();
      expect(within(group).getAllByRole("link", { name: t("common.details", {}, language) })).toHaveLength(2);
      expect(within(group).getByText(t("status.blocked", {}, language))).toBeTruthy();
      expect(within(group).getByText(t("activity.stuckRepeating", {}, language))).toBeTruthy();
    },
  );
});
