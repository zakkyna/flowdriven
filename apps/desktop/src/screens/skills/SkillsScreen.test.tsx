import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

test("TC-j26-01 lists skills with origin, use and last use", async () => {
  renderApp("#/skills", { scenario: "story-v2", language: "en", zone: "UTC" });
  for (const name of ["timesheet-skill", "Weekly report writer", "Spreadsheet helper"])
    expect(await screen.findByText(name)).toBeTruthy();
  for (const text of [
    "Claude Code",
    "Comes with FlowDriven",
    "More skills",
    "Used by: Fill timesheet",
    "Used by: Weekly supplier report",
    "Used by: Email triage",
    "Last used: Wed 18 Nov",
    "Last used: Tue 17 Nov",
    "Last used: Sun 1 Nov",
  ])
    expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByRole("button", { name: /Make a flow/ })).toHaveLength(3);
  expect(screen.queryByText("Update available")).toBeNull();
});

test("TC-j26-02 expands and collapses one skill", async () => {
  renderApp("#/skills", { scenario: "story-v2" });
  await screen.findByText("timesheet-skill");
  const expand = screen.getByRole("button", { name: /Expand.*timesheet-skill/i });
  fireEvent.click(expand);
  const collapse = screen.getByRole("button", { name: /Collapse.*timesheet-skill/i });
  expect(collapse.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(collapse);
  expect(screen.getByRole("button", { name: /Expand.*timesheet-skill/i }).getAttribute("aria-expanded")).toBe(
    "false",
  );
});

test("TC-j29-01 makes a flow and opens its chat", async () => {
  const { client } = renderApp("#/skills", { scenario: "story-v2", language: "en" });
  const call = vi.spyOn(client, "call");
  await screen.findByText("timesheet-skill");
  const row = screen.getByText("timesheet-skill").closest("article");
  if (!row) throw new Error("missing skill row");
  fireEvent.click(within(row).getByRole("button", { name: /Make a flow/i }));
  expect(await screen.findByText("Make a flow from the timesheet-skill skill")).toBeTruthy();
  expect(call.mock.calls.filter(([name]) => name === "skills.makeFlow")).toEqual([
    ["skills.makeFlow", { skillId: "timesheet-skill" }],
  ]);
});

test("Skills screen in both languages", async () => {
  await renderAppBoth("#/skills", { scenario: "story-v2" }, async () => {
    expect(await screen.findByText("timesheet-skill")).toBeTruthy();
  });
});

test("permission off offers the permission dialog without navigating", async () => {
  renderApp("#/skills", { scenario: "story-v2", language: "en", permission: "off" });
  fireEvent.click(await screen.findByRole("button", { name: "Make a flow from timesheet-skill" }));
  expect(await screen.findByText("FlowDriven may not run your AI agents.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Turn on permission" }));
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(window.location.hash).toBe("#/skills");
});
