import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "../test/render";

test("TC-UI-17 reject and stop do not open dialogs", async () => {
  const { client } = renderApp("#/activity", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() =>
    expect(
      client.calls.some(
        (call) =>
          call.operation === "approvals.resolve" &&
          JSON.stringify(call.input).includes('"decision":"reject"'),
      ),
    ).toBe(true),
  );
  const runningSection = screen.getByRole("heading", { name: "Running now" }).closest("section");
  if (!runningSection) throw new Error("Missing running section");
  const running = within(runningSection).getByText("Weekly supplier report").closest("article");
  if (!running) throw new Error("Missing running card");
  fireEvent.click(within(running).getByRole("button", { name: "Stop" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(client.calls.some((call) => call.operation === "runs.stop")).toBe(true));
});

test("TC-UI-17 Ask me again acts immediately", async () => {
  const { client } = renderApp("#/flows/example.fill-timesheet", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Ask me again" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(client.calls.some((call) => call.operation === "rules.revoke")).toBe(true));
});

test("TC-UI-17 permission off requires confirmation", async () => {
  const { client } = renderApp("#/settings", { scenario: "story-v2", permission: "on" });
  fireEvent.click(await screen.findByRole("switch", { name: "FlowDriven may run your AI agents" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(client.calls.some((call) => call.operation === "settings.update")).toBe(false);
});

test("TC-UI-17 flow deletion requires confirmation", async () => {
  const { client } = renderApp("#/flows", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("link", { name: "Weekly supplier report" }));
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog", { name: "Delete Weekly supplier report?" })).toBeTruthy();
  expect(client.calls.some((call) => call.operation === "flows.delete")).toBe(false);
});
