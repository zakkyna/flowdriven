import type { FixtureRunnerClient } from "@flowdriven/fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

function setup(client: FixtureRunnerClient) {
  const base = client.state.decisions[0];
  if (!base) throw new Error("Missing decision");
  const decisions = [0, 1, 2].map((index) => ({
    ...structuredClone(base),
    id: `email-${index}`,
    effect: "send" as const,
    riskyAction: "send" as const,
    fixedPlace: false,
    canAlwaysAllow: false,
    similarGroup: "emails",
    similarWaiting: 3,
    editable: true,
    summary: `Send email ${index}`,
    payload: {
      kind: "email" as const,
      to: [`person${index}@example.test`],
      cc: [`copy${index}@example.test`],
      subject: `Subject ${index}`,
      body: index === 0 ? `${"x".repeat(3900)}END-OF-BODY-1` : `Text ${index}${String.fromCodePoint(0x200b)}`,
    },
    outside: index === 2,
  }));
  client.state.decisions.splice(0, client.state.decisions.length, ...decisions);
}

test("TC-j24-22 batch dialog shows each full payload and confirms only on click", async () => {
  const { client } = renderApp("#/activity", { scenario: "story-v2", setup });
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "Approve all similar (3)" }))[0] as HTMLElement,
  );
  let dialog = screen.getByRole("dialog", { name: "Approve similar emails?" });
  for (let i = 0; i < 3; i++) {
    expect(dialog.textContent).toContain(`person${i}@example.test`);
    expect(dialog.textContent).toContain(`copy${i}@example.test`);
    expect(dialog.textContent).toContain(`Subject ${i}`);
  }
  expect(dialog.textContent).toContain("END-OF-BODY-1");
  expect(dialog.textContent).toContain("[U+200B hidden character]");
  expect(dialog.textContent).toContain("Approves these 3 emails in this run only. This is logged.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(client.calls.some((call) => call.operation === "approvals.resolveSimilar")).toBe(false);
  fireEvent.click(screen.getAllByRole("button", { name: "Approve all similar (3)" })[0] as HTMLElement);
  dialog = screen.getByRole("dialog", { name: "Approve similar emails?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Approve all 3" }));
  await waitFor(() =>
    expect(client.calls).toContainEqual({
      operation: "approvals.resolveSimilar",
      input: { runId: "run-timesheet-wait", group: "emails", approvalIds: ["email-0", "email-1", "email-2"] },
    }),
  );
  expect(await screen.findByText("Approved 3 similar emails")).toBeTruthy();
});

test("TC-j24-22 batch dialog appears in both languages", async () => {
  await renderAppBoth("#/activity", { scenario: "story-v2", setup }, async ({ language }) => {
    const buttons = await screen.findAllByRole("button", {
      name: language === "id" ? "Setujui semua yang serupa (3)" : "Approve all similar (3)",
    });
    fireEvent.click(buttons[0] as HTMLElement);
    expect(
      screen.getByRole("dialog", {
        name: language === "id" ? "Setujui email yang serupa?" : "Approve similar emails?",
      }),
    ).toBeTruthy();
  });
});
