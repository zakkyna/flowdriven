import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

test.each(["en", "id"] as const)(
  "R-24 already ran notice appears only while pending in %s",
  async (language) => {
    renderApp("#/activity", {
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

function setupEmail(client: FixtureRunnerClient) {
  const decision = client.state.decisions[0];
  if (!decision) throw new Error("Missing decision");
  Object.assign(decision, {
    effect: "send",
    riskyAction: "send",
    fixedPlace: false,
    canAlwaysAllow: false,
    place: { kind: "address", value: `https://ex${String.fromCodePoint(0xe4)}mple.test/pay`, label: "site" },
    flowName: "Email triage",
    summary: "Send reply to Sam Example?",
    outside: true,
    payload: {
      kind: "email",
      to: ["Sam Example"],
      subject: "Re: Invoice question",
      body: `hello${String.fromCodePoint(0x200b)} https://example.com/pay`,
    },
    editable: true,
  });
}

test("TC-j24-03 the whole held email is visible as safe text", async () => {
  renderApp("#/activity", { scenario: "story-v2", setup: setupEmail });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing decision card");
  const view = within(card);
  expect(view.getByText("Email triage")).toBeTruthy();
  expect(view.getByText("Sam Example")).toBeTruthy();
  expect(view.getByText("Re: Invoice question")).toBeTruthy();
  expect(card.textContent).toContain("[U+200B hidden character]");
  expect(card.textContent).toContain("https://example.com/pay");
  expect(view.queryByRole("link", { name: /example.com\/pay/ })).toBeNull();
  for (const name of ["Approve", "Edit", "Reject"]) expect(view.getByRole("button", { name })).toBeTruthy();
});

test("TC-j24-52 non-ASCII place has its ASCII form and is not a link", async () => {
  renderApp("#/activity", { scenario: "story-v2", setup: setupEmail });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing decision card");
  expect(card.textContent).toContain("xn--");
  expect(within(card).queryByRole("link", { name: /xn--/ })).toBeNull();
});

test("TC-j30-38 decisions use Indonesian controls but retain the author's title", async () => {
  renderApp("#/activity", { scenario: "story-v2", language: "id", setup: setupEmail });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing decision card");
  expect(within(card).getByRole("button", { name: "Setujui" })).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Tolak" })).toBeTruthy();
});

test("TC-j24-25 edit cancels without a call and saves typed text", async () => {
  const { client } = renderApp("#/activity", { scenario: "story-v2", setup: setupEmail });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing decision card");
  const view = within(card);
  fireEvent.click(view.getByRole("button", { name: "Edit" }));
  const input = view.getByRole("textbox", { name: "Edit reply" });
  fireEvent.change(input, { target: { value: "Updated reply" } });
  fireEvent.click(view.getByRole("button", { name: "Cancel edit" }));
  expect(client.calls.some((call) => call.operation === "approvals.resolve")).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "Edit" }));
  fireEvent.change(view.getByRole("textbox", { name: "Edit reply" }), { target: { value: "Updated reply" } });
  fireEvent.click(view.getByRole("button", { name: "Save and approve" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "approvals.resolve",
      input: {
        approvalId: "decision-1",
        decision: "edit",
        editedText: "Updated reply",
        editedSubject: "Re: Invoice question",
      },
    }),
  );
});

test("TC-j24-07 every approval says the run continues", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      setupEmail(client);
      const first = client.state.decisions[0];
      if (!first) throw new Error("Missing decision");
      first.summary = "Email 1";
      client.state.decisions.push(
        { ...structuredClone(first), id: "email-2", summary: "Email 2" },
        { ...structuredClone(first), id: "email-3", summary: "Email 3" },
      );
    },
  });
  for (const [title, toast] of [
    ["Email 1", "Approved. The run continues."],
    ["Email 2", "Approved. The run continues."],
    ["Email 3", "Approved. The run continues."],
  ] as const) {
    const card = (await screen.findByText(title)).closest("article");
    if (!card) throw new Error("Missing card");
    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    expect((await screen.findAllByText(toast)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
});

test("TC-j24-09 rejecting sends and posts is immediate", async () => {
  const { client } = renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      setupEmail(client);
      const first = client.state.decisions[0];
      if (!first) throw new Error("Missing decision");
      first.summary = "Send email";
      client.state.decisions.push({
        ...structuredClone(first),
        id: "post-1",
        summary: "Post update",
        riskyAction: "post",
        effect: "post",
        payload: { kind: "post", platform: "site", text: "Update", media: [] },
        editable: false,
      });
    },
  });
  for (const [title, message] of [
    ["Send email", "Rejected. Nothing was sent."],
    ["Post update", "Rejected. Nothing was posted."],
  ] as const) {
    const card = (await screen.findByText(title)).closest("article");
    if (!card) throw new Error("Missing card");
    fireEvent.click(within(card).getByRole("button", { name: "Reject" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(message)).toBeTruthy();
  }
  expect(
    client.calls.filter((call) => call.operation === "approvals.resolve").map((call) => call.input),
  ).toEqual([
    { approvalId: "decision-1", decision: "reject" },
    { approvalId: "post-1", decision: "reject" },
  ]);
});

test("TC-j24-53 outside decision shows warning and Another way without primary approval", async () => {
  const { client } = renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      setupEmail(client);
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.kind = "outside_flow";
      decision.editable = false;
    },
  });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing card");
  const view = within(card);
  expect(view.getByText("Not in this flow")).toBeTruthy();
  expect(card.textContent).toContain("Approve lets it do this once, in this run only.");
  expect(view.getByRole("button", { name: "Approve" }).getAttribute("data-variant")).toBe("secondary");
  expect(view.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(view.queryByRole("button", { name: /Approve all similar/ })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Another way" }));
  const input = view.getByLabelText("What should the agent do instead?");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(client.calls.some((call) => call.operation === "approvals.resolve")).toBe(false);
  fireEvent.change(input, { target: { value: "Write only a summary" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "approvals.resolve",
      input: { approvalId: "decision-1", decision: "another_way", anotherWayText: "Write only a summary" },
    }),
  );
});

test("TC-j24-13 always allow acts without dialog and records the rule", async () => {
  const { client } = renderApp("#/activity", { scenario: "story-v2", permission: "on" });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing card");
  fireEvent.click(within(card).getByRole("button", { name: "Always allow for this flow" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    await screen.findByText(
      "Done. Fill timesheet now does this by itself. Undo it on the flow page with Ask me again.",
    ),
  ).toBeTruthy();
  expect(client.state.decisions.find((item) => item.id === "decision-1")?.state).toBe("allowed_always");
});

test("TC-j24-52 ASCII place appears once as plain text", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      setupEmail(client);
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.place = { kind: "site", value: "https://example.test/pay", label: "site" };
    },
  });
  const card = (await screen.findByText("Send reply to Sam Example?")).closest("article");
  if (!card) throw new Error("Missing card");
  expect(card.textContent?.match(/https:\/\/example\.test\/pay/g)).toHaveLength(1);
  expect(within(card).queryByRole("link", { name: "https://example.test/pay" })).toBeNull();
});

test("TC-j30-38 decision actions appear in both languages", async () => {
  await renderAppBoth("#/activity", { scenario: "story-v2", setup: setupEmail }, async ({ language }) => {
    expect(
      await screen.findByRole("button", { name: language === "id" ? "Setujui" : "Approve" }),
    ).toBeTruthy();
  });
});

test("B-19.T13 TC-j24-03 shows the full account place above the buttons", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.place = { kind: "account", value: "cloud-storage:Invoices", label: "Invoices" };
    },
  });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing decision card");
  const place = within(card).getByText("cloud-storage:Invoices");
  expect(
    place.compareDocumentPosition(within(card).getByRole("button", { name: "Approve" })) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test.each([
  ["folder", "~/Invoices", { kind: "folder", value: "~/Invoices", label: "Invoices folder" }],
  ["command", "git status", { kind: "command", value: "git status", label: "Git status" }],
] as const)("B-19.T13 TC-j24-03 shows the full %s place once", async (_kind, value, place) => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.place = place;
      decision.payload = { kind: "text", text: "Review this change" };
    },
  });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing decision card");
  expect(within(card).getByText(value)).toBeTruthy();
  expect(card.textContent?.split(value)).toHaveLength(2);
});

test("B-19.T13 TC-j24-03 an empty choice still shows its place", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.place = { kind: "account", value: "cloud-storage:Invoices", label: "Invoices" };
      decision.payload = { kind: "choice", question: "", options: [], maxPick: 1, approves: [] };
    },
  });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing decision card");
  expect(within(card).getByText("cloud-storage:Invoices")).toBeTruthy();
});

test("B-19.T13 a decision without a place shows no empty place line", async () => {
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.place = undefined;
      decision.payload = { kind: "text", text: "Review this change" };
    },
  });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing decision card");
  const payload = Array.from(card.querySelectorAll("div")).find((element) =>
    element.className.includes("payload"),
  );
  expect(payload?.textContent).toBe("Review this change");
});

test("B-19.T11 / TC-j24-03 a long approval title is readable in full", async () => {
  const title = `Approve the result of "Write list.md in ~/fd-walk-target/${"long-path".repeat(8)}"`;
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.summary = title;
    },
  });
  expect(await screen.findByText(title)).toBeTruthy();
});

test("B-19.T11 / TC-j24-03 a shortened approval shows the full step title", async () => {
  const title = `Write ${"long ".repeat(50)}~/fd-walk-target/list.md`;
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.kind = "result_sign_off";
      decision.summary = 'Approve the result of "Write long…"';
      decision.stepTitle = title;
    },
  });
  expect(await screen.findByText(`Approve the result of "${title}"`)).toBeTruthy();
});

test.each([
  ["en", "approved", "Approved", "Needs you"],
  ["id", "approved", "Disetujui", "Perlu Anda"],
  ["en", "approved_edited", "Approved with edits", "Needs you"],
  ["id", "approved_edited", "Disetujui dengan perubahan", "Perlu Anda"],
  ["en", "rejected", "Rejected", "Needs you"],
  ["id", "rejected", "Ditolak", "Perlu Anda"],
  ["en", "allowed_always", "Always allowed", "Needs you"],
  ["id", "allowed_always", "Selalu diizinkan", "Perlu Anda"],
] as const)(
  "B-19.T12 / TC-j24-03 decided %s %s shows its outcome once",
  async (language, state, outcome, waiting) => {
    renderApp("#/activity/run-timesheet-wait", {
      scenario: "story-v2",
      language,
      setup(client) {
        const decision = client.state.decisions[0];
        if (!decision) throw new Error("Missing decision");
        decision.state = state;
      },
    });
    const card = (await screen.findByText("Create the timesheet entry")).closest("article");
    if (!card) throw new Error("Missing decision card");
    expect(within(card).queryByText(waiting)).toBeNull();
    const status = within(card).getAllByText(outcome);
    expect(status).toHaveLength(1);
    expect(status[0]?.parentElement?.querySelector("svg")).toBeTruthy();
  },
);

test.each([
  ["en", "Needs you"],
  ["id", "Perlu Anda"],
] as const)("B-19.T12 / TC-j24-03 waiting %s shows Needs you", async (language, waiting) => {
  renderApp("#/activity/run-timesheet-wait", { scenario: "story-v2", language });
  const card = (await screen.findByText("Create the timesheet entry")).closest("article");
  if (!card) throw new Error("Missing decision card");
  expect(within(card).getByText(waiting)).toBeTruthy();
});

test("R-1 approval title includes the complete step path", async () => {
  const title = `Write ~/fd-try/${"long-folder/".repeat(20)}list.md`;
  renderApp("#/activity", {
    scenario: "story-v2",
    setup(client) {
      const decision = client.state.decisions[0];
      if (!decision) throw new Error("Missing decision");
      decision.kind = "result_sign_off";
      decision.summary = 'Approve the result of "Write ~/fd-try/long-folder/…"';
      decision.stepTitle = title;
    },
  });
  expect(await screen.findByText(`Approve the result of "${title}"`)).toBeTruthy();
});
