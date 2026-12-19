import { screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";
import { WAIT } from "../../test/wait.ts";

test("TC-j25-05 run page shows the run and its steps without token counts", async () => {
  renderApp("#/activity/run-review-signin", {
    scenario: "story-v2",
    zone: "UTC",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-review-signin");
      if (!run) throw new Error("Missing run");
      run.flowName = "Job review";
      run.usage = [
        { harnessId: "claude-code", name: "Claude Code", calls: 1, tokens: 12345, wallSeconds: 1 },
      ];
      client.state.audit.push({
        id: 1,
        at: "2026-11-20T14:03:00Z",
        kind: "start_requested",
        runId: run.id,
        detail: { source: "schedule", outcome: "started", slotAt: "2026-11-20T14:00:00Z" },
      });
      run.cause = { code: "site_sign_in", params: { site: "Example Job Site" } };
      run.steps = [
        {
          stepId: "collect",
          title: "Collect job alerts",
          do: "worker",
          state: "passed",
          attempts: [],
          maxAttempts: 1,
          checks: [
            {
              type: "files",
              required: true,
              summary: "Found 6 job alerts.",
              verdict: "passed",
              evidence: "Found 6 job alerts.",
            },
          ],
        },
        {
          stepId: "read",
          title: "Read the job pages",
          do: "worker",
          state: "failed",
          attempts: [],
          maxAttempts: 1,
          checks: [
            {
              type: "files",
              required: true,
              summary: "Stopped at the sign-in page.",
              verdict: "failed",
              evidence: "Stopped at the sign-in page.",
            },
          ],
        },
      ];
    },
  });
  const main = await screen.findByRole("main");
  expect(await within(main).findByRole("heading", { name: "Job review" })).toBeTruthy();
  expect(within(main).getByRole("link", { name: "Back to Activity" })).toBeTruthy();
  expect(within(main).getByText("Waiting for sign-in")).toBeTruthy();
  expect(await within(main).findByText("Started by itself at 14:00.")).toBeTruthy();
  expect(
    within(main).getByText(
      "The Example Job Site asks you to sign in again in your browser. FlowDriven never passes a sign-in or robot check for you. The run waits up to 12 hours.",
    ),
  ).toBeTruthy();
  expect(within(main).getByRole("heading", { name: "Steps" })).toBeTruthy();
  expect(within(main).getByRole("meter", { name: /Step .* of 2/ })).toBeTruthy();
  expect(within(main).getByText("Collect job alerts")).toBeTruthy();
  expect(within(main).getByText("Read the job pages")).toBeTruthy();
  expect(within(main).getByText("Passed")).toBeTruthy();
  expect(within(main).getByText("Failed")).toBeTruthy();
  expect(within(main).getByText("Found 6 job alerts.")).toBeTruthy();
  expect(within(main).getByText("Stopped at the sign-in page.")).toBeTruthy();
  expect(within(main).getByRole("button", { name: "Sign in and continue" })).toBeTruthy();
  expect(main.textContent).not.toContain("run-review-signin");
  expect(main.textContent).not.toContain("tokens");
  expect(main.textContent).not.toContain("12345");
});

test("TC-j25-29 an unknown run offers a link back to Activity", async () => {
  renderApp("#/activity/run-does-not-exist", { scenario: "story-v2" });
  expect(await screen.findByText("This activity does not exist.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to Activity" }).getAttribute("href")).toBe("#/activity");
});

test("R-6 Activity shows when a run continued after a restart", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      client.state.audit.push({
        id: 100,
        at: "2026-11-20T07:41:00Z",
        kind: "run_continued_after_restart",
        runId: "run-apk-done",
        detail: {},
      });
    },
  });
  expect(await screen.findByText("Continued automatically after FlowDriven restarted.")).toBeTruthy();
});

test("TC-j25-06 shows the run cost without token numbers", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.costLine = { kind: "amount", usd: 0.42 };
    },
  });
  expect(await screen.findByText("$0.42")).toBeTruthy();
  expect(screen.getByRole("main").textContent).not.toContain("tokens");
});

test("TC-j25-08 sign in and continue resumes the run", async () => {
  const { client } = renderApp("#/activity/run-review-signin", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-review-signin");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "site_sign_in", params: { site: "Example Job Site" } };
    },
  });
  (await screen.findByRole("button", { name: "Sign in and continue" })).click();
  await vi.waitFor(
    () =>
      expect(client.calls).toContainEqual({
        operation: "runs.resume",
        input: { runId: "run-review-signin" },
      }),
    WAIT,
  );
});

test("TC-j25-14 still stuck keeps the cause and button", async () => {
  renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "usage_limit", params: { agent: "Claude Code", until: "14:05" } };
      client.state.resumeBlockers[run.id] = true;
    },
  });
  (await screen.findByRole("button", { name: "Try again" })).click();
  expect(
    await screen.findByText(
      "Still stuck: Claude Code has no usage left right now. It will be available again at 14:05.",
    ),
  ).toBeTruthy();
  expect(screen.getByText("Stuck")).toBeTruthy();
});

test("TC-j25-20 a deleted flow cannot be run again", async () => {
  renderApp("#/activity/run-email-failed", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-email-failed");
      if (!run) throw new Error("Missing run");
      client.state.flows = client.state.flows.filter((flow) => flow.summary.id !== run.flowId);
    },
  });
  expect(await screen.findByRole("button", { name: "Copy report" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
});

test("TC-j25-23 stopped runs offer Run again and Copy report", async () => {
  renderApp("#/activity/run-apk-stopped", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-stopped");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "stopped" };
    },
  });
  expect(await screen.findByText("You stopped this run.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Run again" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Copy report" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("TC-j25-28 copy report opens the report dialog", async () => {
  renderApp("#/activity/run-apk-done", { scenario: "story-v2" });
  (await screen.findByRole("button", { name: "Copy report" })).click();
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/Result: Finished/)).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Copy" })).toBeTruthy();
});

test("TC-j25-36 uses recorded steps without a version banner", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.versionChanged = true;
      run.steps = [
        {
          stepId: "old",
          title: "Old recorded step",
          do: "worker",
          state: "passed",
          attempts: [],
          maxAttempts: 1,
          checks: [],
        },
      ];
    },
  });
  expect(await screen.findByText("Old recorded step")).toBeTruthy();
  expect(screen.getByRole("main").textContent).not.toContain("earlier version");
});

test("TC-j25-37 outside evidence has a warning and no live link", async () => {
  const evidence = `Sign in at https://example.test/login and run curl https://example.test/x${String.fromCodePoint(0x200b)}`;
  renderApp("#/activity/run-review-signin", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-review-signin");
      if (!run) throw new Error("Missing run");
      run.steps = [
        {
          stepId: "read",
          title: "Read",
          do: "worker",
          state: "failed",
          attempts: [],
          maxAttempts: 1,
          checks: [{ type: "files", required: true, summary: "Read", verdict: "failed", evidence }],
          outside: true,
        },
      ];
    },
  });
  expect(await screen.findByText("Includes text from an email or web page")).toBeTruthy();
  expect(screen.getByText(/U\+200B hidden character/)).toBeTruthy();
  expect(screen.queryByRole("link", { name: /example.test/ })).toBeNull();
});

test("TC-j25-39 renders decision lines", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.decisionLines = [{ key: "report.approvedOnce", params: { title: "Submit the entry" } }];
    },
  });
  expect(await screen.findByText("You approved once: Submit the entry.")).toBeTruthy();
});

test("TC-j25-40 shows the run's own agent and model", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.agent = "codex";
      run.model = "gpt-6.1-sol";
    },
  });
  expect(await screen.findByText("Codex · GPT-6.1 Sol")).toBeTruthy();
});

test("TC-j25-41 queued run links to the earlier run that needs you", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.state = "queued";
      run.behind = { runId: "run-timesheet-wait", needsYou: true };
    },
  });
  expect(await screen.findByText("The earlier run needs you first.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "See what it needs" }).getAttribute("href")).toBe(
    "#/activity/run-timesheet-wait",
  );
});

test("TC-j25-44 waiting decisions show their held payload", async () => {
  renderApp("#/activity/run-timesheet-wait", { scenario: "story-v2" });
  expect(await screen.findByText("Log work for Project Example")).toBeTruthy();
});

test("TC-j25-45 repeating run shows both attempts and every note state", async () => {
  const { client } = renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    now: () => Date.parse("2026-11-21T12:00:00Z"),
    zone: "UTC",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "stuck_repeating" };
      run.attemptLog = [
        { step: 1, attempt: 1, reason: "repeated_call", count: 4, evidence: "same call", outside: false },
        { step: 1, attempt: 2, reason: "repeated_error", count: 3, evidence: "same error", outside: false },
      ];
      run.notes = [
        {
          id: "one",
          text: "Use the latest file",
          at: "2026-11-20T07:41:00Z",
          state: "waiting",
          outside: false,
        },
        {
          id: "two",
          text: "Use the blue folder",
          at: "2026-11-20T08:41:00Z",
          state: "used",
          fromStep: 2,
          outside: false,
        },
        {
          id: "three",
          text: "Use the old file",
          at: "2026-11-20T09:41:00Z",
          state: "not_used",
          outside: false,
        },
      ];
    },
  });
  expect(await screen.findByText("The agent kept repeating itself.")).toBeTruthy();
  expect(
    screen.getByText("FlowDriven stopped each attempt early, so your AI agent's quota was not wasted."),
  ).toBeTruthy();
  expect(
    screen.getByText("Attempt 1 stopped early: it did the same thing 4 times (same call)."),
  ).toBeTruthy();
  expect(screen.getByText("Attempt 2 stopped early: the same error 3 times (same error).")).toBeTruthy();
  for (const words of [
    "Use the latest file",
    "Use the blue folder",
    "Use the old file",
    "Waits for the next step",
    "Used from step 2",
    "Not used: the run ended first",
    "Yesterday 07:41",
    "Yesterday 08:41",
    "Yesterday 09:41",
  ])
    expect(screen.getByText(words)).toBeTruthy();
  screen.getByRole("button", { name: "Try again" }).click();
  await vi.waitFor(
    () => expect(client.calls.filter((call) => call.operation === "runs.resume")).toHaveLength(1),
    WAIT,
  );
});

test("TC-j25-47 waiting run shows its skipped start history", async () => {
  renderApp("#/activity/run-timesheet-wait", {
    scenario: "story-v2",
    now: () => Date.parse("2026-11-21T12:00:00Z"),
    zone: "UTC",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-timesheet-wait");
      if (!run) throw new Error("Missing run");
      run.skippedStarts = [{ at: "2026-11-21T07:30:00Z", runId: run.id }];
    },
  });
  expect(await screen.findByText("This run waits for you.")).toBeTruthy();
  expect(screen.getByText("It waits until you answer. Nothing is turned down by itself.")).toBeTruthy();
  expect(
    screen.getByText("Today 07:30: the scheduled start was skipped because this run still waits for you."),
  ).toBeTruthy();
});

test("TC-SR7-07 run page reads the audit log in plain words", async () => {
  const { client } = renderApp("#/activity/run-apk-done", { scenario: "story-v2" });
  await vi.waitFor(
    () => expect(client.calls).toContainEqual({ operation: "audit.list", input: { runId: "run-apk-done" } }),
    WAIT,
  );
});

test("TC-SR8-08 interrupted sending step warns before retry", async () => {
  renderApp("#/activity/run-timesheet-interrupted", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-timesheet-interrupted");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "crash", params: { step: "send" } };
      run.steps = [
        {
          stepId: "send",
          title: "Send reply",
          do: "worker",
          state: "interrupted",
          attempts: [],
          maxAttempts: 1,
          checks: [],
        },
      ];
    },
  });
  expect(
    await screen.findByText("This step may have sent: Send reply. Check before you choose Try again."),
  ).toBeTruthy();
});

test("TC-j25-28 copies the exact report and selects it when clipboard access fails", async () => {
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  try {
    renderApp("#/activity/run-apk-done", { scenario: "story-v2" });
    (await screen.findByRole("button", { name: "Copy report" })).click();
    const dialog = await screen.findByRole("dialog");
    const report = dialog.querySelector("pre")?.textContent;
    expect(report).toContain("Result: Finished");
    const copy = within(dialog).getByRole("button", { name: "Copy" });
    copy.click();
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(report), WAIT);
    copy.click();
    expect(await within(dialog).findByText("Press Cmd+C to copy")).toBeTruthy();
    expect(window.getSelection()?.toString()).toBe(report);
  } finally {
    write.mockRestore();
  }
});

test("TC-j25-09 shows pages read after resuming sign-in", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.steps = [
        {
          stepId: "read",
          title: "Read",
          do: "worker",
          state: "passed",
          attempts: [],
          maxAttempts: 1,
          checks: [],
          pagesRead: 4,
        },
      ];
      client.state.audit.push({
        id: 1,
        at: run.startedAt,
        kind: "run_resumed",
        runId: run.id,
        detail: { outcome: "resumed" },
      });
    },
  });
  expect(await screen.findByText("Read 4 job pages after you signed in.")).toBeTruthy();
});

test("TC-j25-41 queued run behind a running run does not ask for attention", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-done");
      if (!run) throw new Error("Missing run");
      run.state = "queued";
      run.behind = { runId: "run-supplier-running", needsYou: false };
    },
  });
  expect(await screen.findByText("Waiting for the earlier run of this flow")).toBeTruthy();
  expect(screen.queryByText("The earlier run needs you first.")).toBeNull();
  expect(screen.queryByRole("link", { name: "See what it needs" })).toBeNull();
});

test("TC-SR8-08 interrupted read-only step has no sending warning", async () => {
  renderApp("#/activity/run-timesheet-interrupted", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-timesheet-interrupted");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "crash" };
    },
  });
  expect((await screen.findAllByText("Stopped unexpectedly")).length).toBeGreaterThanOrEqual(1);
  expect(screen.queryByText(/This step may have sent/)).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test.each([
  ["agent_signed_out", { agent: "Codex" }, "Sign in to Codex", "agents.signIn"],
  ["agent_not_set_up", { agent: "Codex" }, "Set up Codex", "agents.setUp"],
  ["usage_limit", { agent: "Claude Code", until: "14:05" }, "Try again", "runs.resume"],
  ["checks_failing", { step: "Build the APK" }, "Try again", "runs.resume"],
  ["limits_not_applied", { agent: "Claude Code" }, "Try again", "runs.resume"],
  ["crash", {}, "Try again", "runs.resume"],
] as const)("TC-j25-08 %s calls its action", async (code, params, label, operation) => {
  const { client } = renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code, params };
      if (code === "agent_signed_out") run.state = "needs_login";
      if (code === "agent_signed_out" || code === "agent_not_set_up") run.agent = "codex";
    },
  });
  (await screen.findByRole("button", { name: label })).click();
  const input = operation.startsWith("agents.") ? { agentId: "codex" } : { runId: "run-supplier-blocked" };
  await vi.waitFor(() => expect(client.calls).toContainEqual({ operation, input }), WAIT);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("TC-j25-08 permission opens the Before you start dialog without changing permission", async () => {
  const { client } = renderApp("#/activity/run-apk-stopped", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-stopped");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "permission_off" };
    },
  });
  (await screen.findByRole("button", { name: "Turn on permission" })).click();
  expect(await screen.findByRole("dialog", { name: "Before you start" })).toBeTruthy();
  expect(client.calls.some((call) => call.operation === "settings.update")).toBe(false);
});

test("TC-j25-06 plan billing is included", async () => {
  renderApp("#/activity/run-apk-done", { scenario: "story-v2" });
  expect(await screen.findByText("Included in your plan")).toBeTruthy();
});

test("TC-j25-37 shows runner-marked hidden characters", async () => {
  renderApp("#/activity/run-review-signin", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-review-signin");
      if (!run) throw new Error("Missing run");
      run.steps = [
        {
          stepId: "read",
          title: "Read",
          do: "worker",
          state: "failed",
          attempts: [],
          maxAttempts: 1,
          checks: [
            {
              type: "files",
              required: true,
              summary: "Read",
              verdict: "failed",
              evidence: "outside[U+200B]text",
            },
          ],
          outside: true,
        },
      ];
    },
  });
  expect(await screen.findByText(/\[U\+200B hidden character\]/)).toBeTruthy();
});

test.each(["en", "id"])("TC-SR7-07 audit records are rendered safely in %s", async (language) => {
  const words =
    language === "en"
      ? [
          "Waiting for your approval: Forward the message.",
          "You approved once: Forward the message.",
          "Done by your rule: Read files.",
          "This action was not allowed.",
          "You stopped this run.",
          "The step did not run because the limits did not take effect.",
        ]
      : [
          "Menunggu persetujuan Anda: Forward the message.",
          "Anda menyetujui sekali: Forward the message.",
          "Dilakukan sesuai aturan Anda: Read files.",
          "Tindakan ini tidak diizinkan.",
          "Anda menghentikan proses ini.",
          "Langkah tidak berjalan karena batasan tidak diterapkan.",
        ];
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    language,
    setup(client) {
      const kinds = [
        "call_held",
        "decision_made",
        "rule_used",
        "tool_denied",
        "run_stopped",
        "limits_not_applied",
      ];
      kinds.forEach((kind, index) => {
        client.state.audit.push({
          id: index + 1,
          at: "2026-11-20T07:41:00Z",
          kind,
          runId: "run-apk-done",
          detail: { title: index === 2 ? "Read files" : "Forward the message", decision: "approve" },
        });
      });
    },
  });
  for (const word of words) expect(await screen.findByText(word)).toBeTruthy();
  const body = screen.getByRole("main").textContent ?? "";
  expect(body).not.toContain("call_held");
  expect(body).not.toContain("12345");
});

test("TC-j25-47 decision states when it was asked", async () => {
  renderApp("#/activity/run-timesheet-wait", {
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

test("TC-j25-29 unknown run in both languages", async () => {
  await renderAppBoth("#/activity/run-does-not-exist", { scenario: "story-v2" }, async ({ language }) => {
    expect(
      await screen.findByText(
        language === "id" ? "Aktivitas yang Anda cari tidak ditemukan." : "This activity does not exist.",
      ),
    ).toBeTruthy();
  });
});

test("TC-j25-44 outside decision, Another way and honest report lines in both languages", async () => {
  await renderAppBoth(
    "#/activity/run-timesheet-wait",
    {
      scenario: "story-v2",
      setup(client) {
        const decision = client.state.decisions[0];
        const run = client.state.runs.find((item) => item.id === "run-timesheet-wait");
        if (!decision || !run) throw new Error("Missing run or decision");
        Object.assign(decision, {
          kind: "outside_flow",
          effect: "send",
          riskyAction: "send",
          canAlwaysAllow: false,
          editable: false,
          outside: true,
          stepTitle: "Read the message",
          summary: "Send reply?",
          payload: { kind: "email", to: ["Sam Example"], subject: "Question", body: "Full message body" },
        });
        run.decisionLines = [
          { key: "report.approvedOnce", params: { title: "Send reply" } },
          { key: "report.anotherWay", params: { text: "Write a summary" } },
        ];
      },
    },
    async ({ language }) => {
      const card = (await screen.findByText("Send reply?")).closest("article");
      if (!card) throw new Error("Missing decision card");
      const view = within(card);
      expect(view.getByText("Full message body")).toBeTruthy();
      expect(view.getByText("Sam Example")).toBeTruthy();
      expect(
        view.getByText(
          language === "id"
            ? "Kalau disetujui, ini dilakukan sekali saja, hanya di proses ini."
            : "Approve lets it do this once, in this run only.",
        ),
      ).toBeTruthy();
      expect(
        view
          .getByRole("button", { name: language === "id" ? "Setujui" : "Approve" })
          .getAttribute("data-variant"),
      ).toBe("secondary");
      expect(
        view.queryByRole("button", { name: /Always allow|Selalu izinkan|Approve all similar/ }),
      ).toBeNull();
      view.getByRole("button", { name: language === "id" ? "Cara lain" : "Another way" }).click();
      expect(await view.findByRole("textbox")).toBeTruthy();
      expect(
        screen.getByText(
          language === "id" ? "Anda menyetujui sekali: Send reply." : "You approved once: Send reply.",
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(
          language === "id"
            ? "Anda meminta cara lain: Write a summary."
            : "You asked for another way: Write a summary.",
        ),
      ).toBeTruthy();
      screen.getByRole("button", { name: language === "id" ? "Salin laporan" : "Copy report" }).click();
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(
        language === "id" ? "Anda menyetujui sekali: Send reply." : "You approved once: Send reply.",
      );
      expect(dialog.textContent).toContain(
        language === "id"
          ? "Anda meminta cara lain: Write a summary."
          : "You asked for another way: Write a summary.",
      );
    },
  );
});

test("TC-j25-08 a missing requirement opens its flow", async () => {
  renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "requirement_missing", params: { name: "Supplier reports folder" } };
    },
  });
  (await screen.findByRole("button", { name: "Fix it" })).click();
  await vi.waitFor(() => expect(window.location.hash).toBe("#/flows/example.weekly-supplier-report"), WAIT);
});

test("TC-j25-08 a flow needing confirmation opens the confirm dialog", async () => {
  renderApp("#/activity/run-timesheet-interrupted", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-timesheet-interrupted");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "flow_not_confirmed", params: { flow: "Fill timesheet" } };
    },
  });
  (await screen.findByRole("button", { name: "Confirm" })).click();
  expect(await screen.findByRole("dialog", { name: "Confirm Fill timesheet?" })).toBeTruthy();
});

test("TC-j25-08 Raise limit opens the spending dialog", async () => {
  renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "spending_limit" };
    },
  });
  (await screen.findByRole("button", { name: "Raise limit" })).click();
  expect(await screen.findByLabelText("Monthly limit ($)")).toBeTruthy();
});

test("TC-j25-12 expired sign-in wait offers Try again", async () => {
  const { client } = renderApp("#/activity/run-review-signin", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-review-signin");
      if (!run) throw new Error("Missing run");
      run.state = "blocked";
      run.cause = { code: "site_sign_in", params: { site: "Example Job Site" } };
    },
  });
  (await screen.findByRole("button", { name: "Try again" })).click();
  await vi.waitFor(
    () =>
      expect(client.calls).toContainEqual({
        operation: "runs.resume",
        input: { runId: "run-review-signin" },
      }),
    WAIT,
  );
});

test("TC-j25-14 a successful retry shows the resumed toast", async () => {
  renderApp("#/activity/run-supplier-blocked", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-supplier-blocked");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "usage_limit", params: { agent: "Claude Code", until: "14:05" } };
      delete client.state.resumeBlockers[run.id];
    },
  });
  (await screen.findByRole("button", { name: "Try again" })).click();
  expect(await screen.findByText("Run resumed")).toBeTruthy();
  expect(screen.queryByText(/Still stuck:/)).toBeNull();
});

test("TC-j25-08 Run again uses the earlier run as input", async () => {
  const { client } = renderApp("#/activity/run-apk-stopped", {
    scenario: "story-v2",
    setup(client) {
      const run = client.state.runs.find((item) => item.id === "run-apk-stopped");
      if (!run) throw new Error("Missing run");
      run.cause = { code: "stopped" };
    },
  });
  (await screen.findByRole("button", { name: "Run again" })).click();
  await vi.waitFor(
    () =>
      expect(client.calls).toContainEqual({
        operation: "flows.start",
        input: { flowId: "example.build-apk", source: "again", fromRunId: "run-apk-stopped" },
      }),
    WAIT,
  );
});

test("TC-j25-08 Run again opens the confirmation in chat", async () => {
  renderApp("#/activity/run-apk-stopped", {
    scenario: "story-v2",
    setup(client) {
      const flow = client.state.flows.find((item) => item.summary.id === "example.build-apk");
      if (!flow) throw new Error("Missing flow");
      flow.summary.state = "changed";
    },
  });
  (await screen.findByRole("button", { name: "Run again" })).click();
  await vi.waitFor(() => expect(window.location.hash).toMatch(/^#\/chat\//), WAIT);
});

test("B-19.T10 / TC-SR7-07 names commands and folds repeated actions", async () => {
  renderApp("#/activity/run-apk-done", {
    scenario: "story-v2",
    setup(client) {
      ["one", "two", "three"].forEach((command, index) => {
        client.state.audit.push({
          id: 100 + index,
          at: "2026-11-20T07:41:00Z",
          kind: "command_run",
          runId: "run-apk-done",
          detail: { command },
        });
        client.state.audit.push({
          id: 110 + index,
          at: "2026-11-20T07:41:00Z",
          kind: "grant_used",
          runId: "run-apk-done",
          detail: { tool: "Read" },
        });
      });
    },
  });
  expect(await screen.findByText("Used Read (3 times)")).toBeTruthy();
  for (const command of ["one", "two", "three"])
    expect(await screen.findByText(`Ran a command: ${command}`)).toBeTruthy();
});
