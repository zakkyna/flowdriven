import { fireEvent, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "../test/render";

test.each([
  [{ contractVersion: 1 }, "FlowDriven needs an update: the app and its engine do not match."],
  [{ infoError: "data_folder_locked" }, "FlowDriven is already open somewhere else."],
  [{ infoError: "store_newer" }, "This data was made by a newer FlowDriven. Update FlowDriven to open it."],
  [{ infoError: "backup_failed" }, "FlowDriven could not back up its data, so it changed nothing."],
  [
    { infoError: "migration_failed" },
    "FlowDriven could not update its data. Nothing was changed, and a copy is in the backups folder.",
  ],
  [{ infoError: "engine_restart_limit" }, "The engine stopped and cannot be restarted. Restart FlowDriven."],
  [{ infoError: "contract_mismatch" }, "FlowDriven needs an update: the app and its engine do not match."],
] as const)("TC-j01-12 blocks the shell for %o", async (options, message) => {
  const quit = vi.fn();
  const { client } = renderApp("", { ...options, quit });
  expect(await screen.findByText(message)).toBeTruthy();
  expect(client.calls.map((call) => call.operation)).toEqual(["runner.info"]);
  fireEvent.click(screen.getByRole("button", { name: "Quit" }));
  expect(quit).toHaveBeenCalledOnce();
});
