import { fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "../test/render";

test("TC-IPC-21 runner.info is the first and only call on version mismatch", async () => {
  const quit = vi.fn();
  const { client } = renderApp("#/chat", { scenario: "story-v2", contractVersion: 1, quit });
  expect(
    await screen.findByText("FlowDriven needs an update: the app and its engine do not match."),
  ).toBeTruthy();
  expect(client.calls.map((call) => call.operation)).toEqual(["runner.info"]);
  fireEvent.click(screen.getByRole("button", { name: "Quit" }));
  expect(quit).toHaveBeenCalledOnce();
});
