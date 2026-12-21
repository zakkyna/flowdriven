import type { Approval } from "@flowdriven/contracts";
import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderApp, renderAppBoth } from "../../test/render";

test.each(["en", "id"] as const)(
  "R-24 already ran notice appears only while pending in %s",
  async (language) => {
    renderApp("#/chat", {
      scenario: "story-v2",
      language,
      setup(client) {
        const decision = client.state.decisions[0];
        if (!decision) throw new Error("Missing decision");
        decision.alreadyRan = true;
      },
    });
    const message =
      language === "id"
        ? "Anda sudah pernah menyetujui ini di proses ini, jadi mungkin sudah terjadi. Kalau disetujui lagi, ini bisa terjadi dua kali."
        : "You approved this before in this run, so it may already be done. If you approve again, it can happen twice.";
    expect(await screen.findByText(message)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: language === "id" ? "Setujui" : "Approve" }));
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  },
);

test.each([
  ["en", 'Fri 20 Nov, 13:00-15:00 (2h): Project Example (Example Corp), Feature work. "Release build."'],
  ["id", 'Jum 20 Nov, 13:00-15:00 (2 jam): Project Example (Example Corp), Feature work. "Release build."'],
])("B-01.T24 TC-j20-27 shows the summary line in %s", async (language, expected) => {
  renderApp("#/chat/c1", {
    scenario: "story-v2",
    permission: "on",
    language,
    setup(client) {
      const decision = client.state.decisions.find((item) => item.id === "decision-1");
      if (!decision) throw new Error("Missing decision");
      decision.summaryLine = {
        key: "decision.timesheetSummary",
        params: {
          date: "2026-11-20",
          start: "13:00",
          duration: 120,
          project: "Project Example",
          customer: "Example Corp",
          activity: "Feature work",
          text: "Release build.",
        },
      };
      const card = client.state.chats
        .flatMap((chat) => chat.messages)
        .find(
          (message) =>
            message.kind === "card" &&
            message.card?.type === "decision" &&
            message.card.decision.id === decision.id,
        );
      if (card?.kind !== "card" || card.card?.type !== "decision") throw new Error("Missing card");
      card.card.decision.summaryLine = decision.summaryLine;
    },
  });
  const title = await screen.findByText("Create the timesheet entry");
  const card = title.closest("article");
  if (!card) throw new Error("Missing decision card");
  const summary = within(card).getByText(expected);
  expect(title.nextElementSibling).toBe(summary);
});

test("B-01.T24 shows no extra summary when the line is absent", async () => {
  renderApp("#/chat/c1", { scenario: "story-v2", permission: "on" });
  const title = await screen.findByText("Create the timesheet entry");
  expect(title.nextElementSibling?.textContent).toMatch(/Asked/);
});

function addDecisionCard(
  client: FixtureRunnerClient,
  decision: Approval,
  seq: number,
  cardState: "open" | "answered" = "open",
) {
  const copy = structuredClone(decision);
  client.state.decisions.push(copy);
  const chat = client.state.chats.find((item) => item.chat.id === "c1");
  if (!chat) throw new Error("Missing chat c1");
  chat.messages.push({
    id: `msg-${copy.id}`,
    seq,
    at: copy.createdAt,
    role: "flowdriven",
    kind: "card",
    outside: false,
    card: { type: "decision", state: cardState, decision: copy },
  });
}

function cardByText(text: string): HTMLElement {
  const el = screen.getByText(text).closest("article");
  if (!el) throw new Error(`Missing decision card containing: ${text}`);
  return el;
}

test("TC-j20-34 DecisionCard shows buttons, Always allow only when offered, Reject asks nothing, Details navigates", async () => {
  const sendDecision: Approval = {
    id: "decision-send-1",
    kind: "risky_action",
    riskyAction: "send",
    effect: "send",
    place: { kind: "address", value: "sam@example.test", label: "sam@example.test" },
    fixedPlace: false,
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-email-failed",
    stepId: "reply",
    stepTitle: "Reply to sender",
    summary: "Send reply to Sam Example?",
    payload: {
      kind: "email",
      to: ["sam@example.test"],
      cc: ["alex@example.test"],
      subject: "Re: Invoice question",
      body: "Yes, we will ship on Thursday.",
    },
    editable: true,
    createdAt: "2026-11-20T02:30:00.000Z",
    state: "pending",
  };

  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        addDecisionCard(client, sendDecision, 10);
      },
    },
    async ({ client, language }) => {
      expect(await screen.findByText("Create the timesheet entry")).toBeTruthy();
      const firstCard = cardByText("Create the timesheet entry");
      const secondCard = cardByText("Send reply to Sam Example?");

      expect(within(firstCard).getByRole("button", { name: t("common.approve", {}, language) })).toBeTruthy();
      expect(
        within(firstCard).getByRole("button", { name: t("common.alwaysAllowForThisFlow", {}, language) }),
      ).toBeTruthy();
      expect(within(firstCard).getByRole("button", { name: t("common.reject", {}, language) })).toBeTruthy();
      expect(
        within(firstCard).getByRole("button", { name: t("common.anotherWay", {}, language) }),
      ).toBeTruthy();
      expect(within(firstCard).getByRole("link", { name: t("common.details", {}, language) })).toBeTruthy();

      expect(
        within(secondCard).getByRole("button", { name: t("common.approve", {}, language) }),
      ).toBeTruthy();
      expect(within(secondCard).getByRole("button", { name: t("common.reject", {}, language) })).toBeTruthy();
      expect(
        within(secondCard).getByRole("button", { name: t("common.anotherWay", {}, language) }),
      ).toBeTruthy();
      expect(within(secondCard).getByRole("link", { name: t("common.details", {}, language) })).toBeTruthy();
      expect(
        within(secondCard).queryByRole("button", { name: t("common.alwaysAllowForThisFlow", {}, language) }),
      ).toBeNull();
      expect(within(secondCard).queryByRole("button", { name: t("common.edit", {}, language) })).toBeNull();
      expect(within(secondCard).queryByRole("button", { name: /approve all similar/i })).toBeNull();

      fireEvent.click(within(firstCard).getByRole("button", { name: t("common.reject", {}, language) }));
      expect(screen.queryByRole("dialog")).toBeNull();

      await waitFor(() =>
        expect(client.calls.filter((c) => c.operation === "approvals.resolve")).toEqual([
          { operation: "approvals.resolve", input: { approvalId: "decision-1", decision: "reject" } },
        ]),
      );

      await waitFor(() => {
        const updatedFirst = cardByText("Create the timesheet entry");
        expect(within(updatedFirst).getByText(t("status.rejected", {}, language))).toBeTruthy();
        expect(within(updatedFirst).queryAllByRole("button")).toEqual([]);
        expect(
          within(updatedFirst).getByRole("link", { name: t("common.details", {}, language) }),
        ).toBeTruthy();
      });

      fireEvent.click(within(secondCard).getByRole("link", { name: t("common.details", {}, language) }));
      expect(window.location.hash.startsWith("#/activity/")).toBe(true);
      expect(window.location.hash).toBe("#/activity/run-email-failed");
    },
  );
});

test("DecisionCard shows held payload before buttons, U+200B marks, outside tag once, and all payload kinds", async () => {
  const zwsp = String.fromCodePoint(0x200b);
  const emailOutside: Approval = {
    id: "decision-email-outside",
    kind: "risky_action",
    riskyAction: "send",
    effect: "send",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-email-failed",
    stepId: "reply",
    summary: "Send email with outside text?",
    outside: true,
    payload: {
      kind: "email",
      to: ["sam@example.test"],
      cc: ["alex@example.test"],
      subject: "Re: Invoice",
      body: `Pay at https://example.com/pay ${zwsp}<b>urgent</b>`,
    },
    editable: false,
    createdAt: "2026-11-20T02:30:00.000Z",
    state: "pending",
  };
  const postDecision: Approval = {
    id: "decision-post",
    kind: "risky_action",
    riskyAction: "post",
    effect: "post",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.build-apk",
    flowName: "Build APK and upload it",
    runId: "run-apk-done",
    stepId: "post-note",
    summary: "Post release update?",
    payload: {
      kind: "post",
      platform: "Team channel",
      text: "Release 1.0 is ready.",
      media: ["release-notes.png"],
    },
    editable: false,
    createdAt: "2026-11-20T02:31:00.000Z",
    state: "pending",
  };
  const diffDecision: Approval = {
    id: "decision-diff",
    kind: "risky_action",
    effect: "change",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.build-apk",
    flowName: "Build APK and upload it",
    runId: "run-apk-done",
    stepId: "write-build",
    summary: "Apply config change?",
    payload: {
      kind: "diff",
      files: [{ path: "config/app.json", patch: '+ "mode": "release"' }],
    },
    editable: false,
    createdAt: "2026-11-20T02:32:00.000Z",
    state: "pending",
  };
  const amountDecision: Approval = {
    id: "decision-amount",
    kind: "risky_action",
    riskyAction: "pay",
    effect: "pay",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-email-failed",
    stepId: "pay",
    summary: "Pay invoice?",
    payload: {
      kind: "amount",
      amountUsd: 42.5,
      description: "Monthly hosting invoice",
    },
    editable: false,
    createdAt: "2026-11-20T02:33:00.000Z",
    state: "pending",
  };

  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        addDecisionCard(client, emailOutside, 10);
        addDecisionCard(client, postDecision, 11);
        addDecisionCard(client, diffDecision, 12);
        addDecisionCard(client, amountDecision, 13);
      },
    },
    async ({ language }) => {
      expect(await screen.findByText("Send email with outside text?")).toBeTruthy();
      const emailCard = cardByText("Send email with outside text?");
      expect(within(emailCard).getAllByText(t("text.outsideTag", {}, language))).toHaveLength(1);
      expect(within(emailCard).getByText("sam@example.test")).toBeTruthy();
      expect(within(emailCard).getByText("alex@example.test")).toBeTruthy();
      expect(within(emailCard).getByText("Re: Invoice")).toBeTruthy();
      const hiddenSpan = within(emailCard).getByText(/\[U\+200B hidden character\]/);
      const bodyNode = hiddenSpan.parentElement;
      expect(bodyNode?.textContent).toContain("https://example.com/pay");
      expect(bodyNode?.textContent).toContain("<b>urgent</b>");
      expect(emailCard.querySelector("b")).toBeNull();
      expect(within(emailCard).queryByRole("link", { name: /https:\/\/example\.com\/pay/ })).toBeNull();

      const approveBtn = within(emailCard).getByRole("button", { name: t("common.approve", {}, language) });
      expect(
        bodyNode && bodyNode.compareDocumentPosition(approveBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const postCard = cardByText("Post release update?");
      expect(within(postCard).getByText("Team channel")).toBeTruthy();
      expect(within(postCard).getByText("Release 1.0 is ready.")).toBeTruthy();
      expect(within(postCard).getByText("release-notes.png")).toBeTruthy();

      const diffCard = cardByText("Apply config change?");
      expect(within(diffCard).getByText("config/app.json")).toBeTruthy();
      expect(within(diffCard).getByText('+ "mode": "release"')).toBeTruthy();

      const amountCard = cardByText("Pay invoice?");
      expect(within(amountCard).getByText("$42.50")).toBeTruthy();
      expect(within(amountCard).getByText("Monthly hosting invoice")).toBeTruthy();
    },
  );
});

test("TC-j20-63 outside warnings, Another way box, choice cards, and spending limit card", async () => {
  const riskyCard: Approval = {
    id: "d-risky",
    kind: "risky_action",
    riskyAction: "send",
    effect: "send",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-email-failed",
    stepId: "reply",
    summary: "Send reply to Sam?",
    payload: {
      kind: "email",
      to: ["sam@example.test"],
      subject: "Order update",
      body: "Your order ships tomorrow.",
    },
    editable: true,
    createdAt: "2026-11-20T02:30:00.000Z",
    state: "pending",
  };
  const outsideCard: Approval = {
    id: "d-outside",
    kind: "outside_flow",
    riskyAction: "send",
    effect: "send",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.weekly-supplier-report",
    flowName: "Weekly supplier report",
    runId: "run-supplier-running",
    stepId: "read-orders",
    stepTitle: "Read the attachments",
    summary: "Send email to supplier@example.test?",
    outside: true,
    payload: {
      kind: "email",
      to: ["supplier@example.test"],
      subject: "Payment confirmation",
      body: "Please forward invoice-2208.pdf.",
    },
    editable: false,
    createdAt: "2026-11-20T02:31:00.000Z",
    state: "pending",
  };
  const signOffCard: Approval = {
    id: "d-signoff",
    kind: "result_sign_off",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.job-review",
    flowName: "Job review",
    runId: "run-review-signin",
    stepId: "signoff",
    summary: "Approve the build plan?",
    payload: {
      kind: "text",
      text: "1. Clone repo\n2. Run unit tests",
    },
    editable: false,
    createdAt: "2026-11-20T02:32:00.000Z",
    state: "pending",
  };
  const choiceCard: Approval = {
    id: "d-choice",
    kind: "ask",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.job-review",
    flowName: "Job review",
    runId: "run-review-signin",
    stepId: "pick",
    summary: "Pick jobs to prototype?",
    payload: {
      kind: "choice",
      question: "Select up to 2 jobs:",
      options: [
        { key: "job-1", label: "Mobile inventory app" },
        { key: "job-2", label: "Invoice scanner" },
        { key: "job-3", label: "Field service tracker" },
      ],
      maxPick: 2,
      approves: [],
    },
    editable: false,
    createdAt: "2026-11-20T02:33:00.000Z",
    state: "pending",
  };
  const limitCard: Approval = {
    id: "d-limit",
    kind: "budget_raise",
    canAlwaysAllow: false,
    stepWaiting: 0,
    chatId: "c1",
    summary: "Raise monthly spending limit?",
    payload: {
      kind: "text",
      text: "Monthly limit reached. Raise it in Settings to continue.",
    },
    editable: false,
    createdAt: "2026-11-20T02:34:00.000Z",
    state: "pending",
  };

  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        addDecisionCard(client, riskyCard, 10);
        addDecisionCard(client, outsideCard, 11);
        addDecisionCard(client, signOffCard, 12);
        addDecisionCard(client, choiceCard, 13);
        addDecisionCard(client, limitCard, 14);
      },
    },
    async ({ client, language }) => {
      expect(await screen.findByText("Send email to supplier@example.test?")).toBeTruthy();

      const outsideEl = cardByText("Send email to supplier@example.test?");
      expect(within(outsideEl).getByText("Please forward invoice-2208.pdf.")).toBeTruthy();
      expect(within(outsideEl).getByText(t("status.outside_flow", {}, language))).toBeTruthy();
      expect(
        within(outsideEl).getByText(t("decision.danger", { name: "Weekly supplier report" }, language)),
      ).toBeTruthy();
      expect(
        within(outsideEl).getByText(t("decision.source", { source: "Read the attachments" }, language)),
      ).toBeTruthy();
      expect(within(outsideEl).getByText(t("decision.once", {}, language))).toBeTruthy();

      const outsideApprove = within(outsideEl).getByRole("button", {
        name: t("common.approve", {}, language),
      });
      const outsideReject = within(outsideEl).getByRole("button", { name: t("common.reject", {}, language) });
      const outsideAnother = within(outsideEl).getByRole("button", {
        name: t("common.anotherWay", {}, language),
      });
      expect(outsideApprove.getAttribute("data-variant")).toBe("secondary");
      expect(outsideReject.getAttribute("data-variant")).toBe("secondary");
      expect(outsideAnother.getAttribute("data-variant")).toBe("secondary");
      expect(within(outsideEl).queryByRole("button", { name: t("common.edit", {}, language) })).toBeNull();
      expect(
        within(outsideEl).queryByRole("button", { name: t("common.alwaysAllowForThisFlow", {}, language) }),
      ).toBeNull();
      expect(within(outsideEl).queryByRole("button", { name: /approve all similar/i })).toBeNull();

      const riskyEl = cardByText("Send reply to Sam?");
      fireEvent.click(within(riskyEl).getByRole("button", { name: t("common.anotherWay", {}, language) }));
      const riskyBox = within(riskyEl).getByRole("textbox", { name: t("decision.label", {}, language) });
      expect(riskyBox.getAttribute("placeholder")).toBe(t("decision.email", {}, language));
      fireEvent.change(riskyBox, { target: { value: "Mention the tracking number" } });

      client.emit({ type: "changed", topics: ["chats"] });
      await waitFor(() => {
        const refreshedBox = within(cardByText("Send reply to Sam?")).getByRole("textbox", {
          name: t("decision.label", {}, language),
        }) as HTMLTextAreaElement;
        expect(refreshedBox.value).toBe("Mention the tracking number");
      });

      const signOffEl = cardByText("Approve the build plan?");
      fireEvent.click(within(signOffEl).getByRole("button", { name: t("common.anotherWay", {}, language) }));
      expect(
        within(cardByText("Send reply to Sam?")).queryByRole("textbox", {
          name: t("decision.label", {}, language),
        }),
      ).toBeNull();
      const signOffBox = within(cardByText("Approve the build plan?")).getByRole("textbox", {
        name: t("decision.label", {}, language),
      });
      expect(signOffBox.getAttribute("placeholder")).toBe(t("decision.plan", {}, language));

      fireEvent.click(
        within(cardByText("Approve the build plan?")).getByRole("button", {
          name: t("common.cancel", {}, language),
        }),
      );
      expect(
        within(cardByText("Approve the build plan?")).queryByRole("textbox", {
          name: t("decision.label", {}, language),
        }),
      ).toBeNull();

      fireEvent.click(
        within(cardByText("Send reply to Sam?")).getByRole("button", {
          name: t("common.anotherWay", {}, language),
        }),
      );
      const reopenedBox = within(cardByText("Send reply to Sam?")).getByRole("textbox", {
        name: t("decision.label", {}, language),
      }) as HTMLTextAreaElement;
      expect(reopenedBox.value).toBe("Mention the tracking number");

      fireEvent.keyDown(reopenedBox, { key: "Enter", shiftKey: true });
      expect(client.calls.filter((c) => c.operation === "approvals.resolve")).toEqual([]);

      fireEvent.change(reopenedBox, { target: { value: "   " } });
      fireEvent.keyDown(reopenedBox, { key: "Enter" });
      expect(client.calls.filter((c) => c.operation === "approvals.resolve")).toEqual([]);

      fireEvent.change(reopenedBox, { target: { value: "Mention order 1042" } });
      fireEvent.keyDown(reopenedBox, { key: "Enter" });
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "approvals.resolve",
          input: { approvalId: "d-risky", decision: "another_way", anotherWayText: "Mention order 1042" },
        }),
      );
      expect(screen.getByRole("status").textContent).toBe(t("notify.anotherWay", {}, language));

      const choiceEl = cardByText("Pick jobs to prototype?");
      expect(
        within(choiceEl).queryByRole("button", { name: t("common.anotherWay", {}, language) }),
      ).toBeNull();
      expect(
        within(choiceEl).getByRole("button", { name: t("common.sendChoice", {}, language) }),
      ).toBeTruthy();
      expect(within(choiceEl).getByRole("button", { name: t("common.pickNone", {}, language) })).toBeTruthy();
      const checkboxes = within(choiceEl).getAllByRole("checkbox") as HTMLInputElement[];
      expect(checkboxes).toHaveLength(3);
      fireEvent.click(checkboxes[0] as HTMLInputElement);
      fireEvent.click(checkboxes[1] as HTMLInputElement);
      fireEvent.click(checkboxes[2] as HTMLInputElement);
      expect((checkboxes[2] as HTMLInputElement).checked).toBe(false);
      expect(screen.getByRole("status").textContent).toContain(t("common.pickLimit", { count: 2 }, language));

      fireEvent.click(within(choiceEl).getByRole("button", { name: t("common.sendChoice", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "approvals.answer",
          input: { approvalId: "d-choice", picks: ["job-1", "job-2"] },
        }),
      );

      const limitEl = cardByText("Raise monthly spending limit?");
      expect(
        within(limitEl).getByText("Monthly limit reached. Raise it in Settings to continue."),
      ).toBeTruthy();
      expect(
        within(limitEl).getByRole("link", { name: t("settings.raiseLimit", {}, language) }),
      ).toBeTruthy();
      expect(
        within(limitEl).queryByRole("button", { name: t("common.anotherWay", {}, language) }),
      ).toBeNull();

      fireEvent.click(
        within(cardByText("Send email to supplier@example.test?")).getByRole("button", {
          name: t("common.reject", {}, language),
        }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("textbox", { name: t("decision.label", {}, language) })).toBeNull();
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "approvals.resolve",
          input: { approvalId: "d-outside", decision: "reject" },
        }),
      );
    },
  );
});

test("TC-j20-63 Pick none on choice card sends empty picks", async () => {
  const choiceCard: Approval = {
    id: "d-choice-none",
    kind: "ask",
    canAlwaysAllow: false,
    stepWaiting: 1,
    chatId: "c1",
    flowId: "example.job-review",
    flowName: "Job review",
    runId: "run-review-signin",
    stepId: "pick",
    summary: "Pick jobs for none test?",
    payload: {
      kind: "choice",
      question: "Select jobs:",
      options: [{ key: "job-1", label: "Mobile inventory app" }],
      maxPick: 1,
      approves: [],
    },
    editable: false,
    createdAt: "2026-11-20T02:33:00.000Z",
    state: "pending",
  };
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        addDecisionCard(client, choiceCard, 10);
      },
    },
    async ({ client, language }) => {
      expect(await screen.findByText("Pick jobs for none test?")).toBeTruthy();
      const choiceEl = cardByText("Pick jobs for none test?");
      fireEvent.click(within(choiceEl).getByRole("button", { name: t("common.pickNone", {}, language) }));
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "approvals.answer",
          input: { approvalId: "d-choice-none", picks: [] },
        }),
      );
    },
  );
});

test("TC-j20-66 waiting decision shows when asked and retains all controls", async () => {
  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      now: () => Date.parse("2026-11-20T03:00:00.000Z"),
      zone: "Asia/Bangkok",
      setup(client) {
        const d = client.state.decisions.find((item) => item.id === "decision-1");
        if (!d) throw new Error("Missing decision-1");
        d.createdAt = "2026-11-19T00:41:00.000Z";
      },
    },
    async ({ language }) => {
      expect(await screen.findByText("Create the timesheet entry")).toBeTruthy();
      const card = cardByText("Create the timesheet entry");
      const expectedAsked = language === "id" ? "Ditanyakan kemarin jam 07:41" : "Asked yesterday 07:41";
      expect(within(card).getByText(expectedAsked)).toBeTruthy();
      expect(within(card).getByRole("button", { name: t("common.approve", {}, language) })).toBeTruthy();
      expect(
        within(card).getByRole("button", { name: t("common.alwaysAllowForThisFlow", {}, language) }),
      ).toBeTruthy();
      expect(within(card).getByRole("button", { name: t("common.reject", {}, language) })).toBeTruthy();
      expect(within(card).getByRole("button", { name: t("common.anotherWay", {}, language) })).toBeTruthy();
      expect(within(card).getByRole("link", { name: t("common.details", {}, language) })).toBeTruthy();
    },
  );
});

test("Always allow and non-open/resolved decision states", async () => {
  const approvedDecision: Approval = {
    id: "d-approved",
    kind: "risky_action",
    riskyAction: "send",
    effect: "send",
    canAlwaysAllow: false,
    stepWaiting: 0,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-email-failed",
    stepId: "reply",
    summary: "Already approved email",
    payload: { kind: "text", text: "Hello there" },
    editable: false,
    createdAt: "2026-11-20T02:10:00.000Z",
    resolvedAt: "2026-11-20T02:11:00.000Z",
    state: "approved",
  };
  const expiredCardDecision: Approval = {
    id: "d-expired",
    kind: "risky_action",
    riskyAction: "send",
    effect: "send",
    canAlwaysAllow: false,
    stepWaiting: 0,
    chatId: "c1",
    flowId: "example.email-triage",
    flowName: "Email triage",
    runId: "run-apk-stopped",
    stepId: "reply",
    summary: "Expired decision card",
    payload: { kind: "text", text: "Stopped before sending" },
    editable: false,
    createdAt: "2026-11-20T02:12:00.000Z",
    state: "pending",
  };

  await renderAppBoth(
    "#/chat/c1",
    {
      scenario: "story-v2",
      permission: "on",
      setup(client) {
        addDecisionCard(client, approvedDecision, 10, "answered");
        addDecisionCard(client, expiredCardDecision, 11, "answered");
      },
    },
    async ({ client, language }) => {
      expect(await screen.findByText("Create the timesheet entry")).toBeTruthy();
      const firstCard = cardByText("Create the timesheet entry");
      fireEvent.click(
        within(firstCard).getByRole("button", { name: t("common.alwaysAllowForThisFlow", {}, language) }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() =>
        expect(client.calls).toContainEqual({
          operation: "approvals.resolve",
          input: { approvalId: "decision-1", decision: "always_allow" },
        }),
      );
      expect(screen.getByRole("status").textContent).toBe(
        t(
          "notify.ruleSaved",
          { name: "Fill timesheet", button: t("common.askMeAgain", {}, language) },
          language,
        ),
      );
      await waitFor(() => {
        const updated = cardByText("Create the timesheet entry");
        expect(within(updated).getByText(t("status.allowed_always", {}, language))).toBeTruthy();
        expect(within(updated).queryAllByRole("button")).toEqual([]);
      });

      const approvedCard = cardByText("Already approved email");
      expect(within(approvedCard).getByText(t("status.approved", {}, language))).toBeTruthy();
      expect(within(approvedCard).queryAllByRole("button")).toEqual([]);
      expect(
        within(approvedCard).getByRole("link", { name: t("common.details", {}, language) }),
      ).toBeTruthy();

      const expiredCard = cardByText("Expired decision card");
      expect(within(expiredCard).getByText(t("status.expired", {}, language))).toBeTruthy();
      expect(within(expiredCard).queryAllByRole("button")).toEqual([]);
      expect(within(expiredCard).getByRole("link", { name: t("common.details", {}, language) })).toBeTruthy();
    },
  );
});
