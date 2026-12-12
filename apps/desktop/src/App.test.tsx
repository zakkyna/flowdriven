import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "./test/render";

const oldHashPattern = /^#\/(builder|inbox|runs|readiness|harnesses)(\/|$)/;

function oldRouteLinks(): string[] {
  return Array.from(document.querySelectorAll("a[href]"))
    .map((el) => el.getAttribute("href") ?? "")
    .filter((href) => oldHashPattern.test(href));
}

test("TC-UI-30 and TC-j21-01 render the new routes and Welcome screen, no old-route links, and TC-j01-02 redirects bare chat", async () => {
  const cases: [string, string][] = [
    ["#/chat", "Chats"],
    ["#/chat/chat-1", "Chats"],
    ["#/flows", "Flows"],
    ["#/flows/example.fill-timesheet", "Fill timesheet"],
    ["#/activity", "Activity"],
    ["#/activity/run-apk-done", "Build APK and upload it"],
    ["#/skills", "Skills"],
    ["#/settings", "Settings"],
    ["#/welcome", "Welcome to FlowDriven"],
  ];
  for (const [hash, title] of cases) {
    const view = renderApp(hash);
    const heading = await screen.findByRole("heading", { level: 1, name: title });
    if (hash === "#/chat") {
      const newest = [...view.client.state.chats].sort((a, b) =>
        b.chat.updatedAt.localeCompare(a.chat.updatedAt),
      )[0];
      expect(window.location.hash).toBe(`#/chat/${newest?.chat.id}`);
    } else expect(window.location.hash, hash).toBe(hash);
    if (hash === "#/activity/run-apk-done") {
      await waitFor(() =>
        expect(view.client.calls).toContainEqual({
          operation: "runs.status",
          input: { runId: "run-apk-done" },
        }),
      );
      expect(screen.getByRole("link", { name: "Back to Activity" })).toBeTruthy();
    }
    if (hash === "#/activity") {
      await waitFor(() =>
        expect(view.client.calls).toContainEqual({ operation: "activity.summary", input: { filter: "all" } }),
      );
      expect(await screen.findByRole("heading", { name: "Needs you" })).toBeTruthy();
    }
    if (hash === "#/flows") {
      await waitFor(() => expect(view.client.calls).toContainEqual({ operation: "flows.list", input: {} }));
      expect(screen.getByRole("button", { name: "Make a new flow" })).toBeTruthy();
    }
    expect(heading.getAttribute("tabindex"), hash).toBe("-1");
    expect(document.activeElement, hash).toBe(heading);
    expect(document.title, hash).toBe(`${title} - FlowDriven`);
    expect(oldRouteLinks(), hash).toEqual([]);
    expect(screen.queryByRole("navigation", { name: "Main" }), hash).toBeNull();
    expect(screen.queryByRole("link", { name: "New flow" }), hash).toBeNull();
    expect(screen.queryByRole("link", { name: /Inbox/ }), hash).toBeNull();
    view.unmount();
  }
});

test("TC-UI-30 renders the not-found page for unknown hashes with no old-route link and no redirect", async () => {
  renderApp("#/nowhere");
  expect(window.location.hash).toBe("#/nowhere");
  const heading = await screen.findByRole("heading", { level: 1, name: "Page not found" });
  expect(heading.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(heading);
  expect(document.title).toBe("Page not found - FlowDriven");
  expect(screen.getByText("The page you requested could not be found.")).toBeTruthy();
  expect(oldRouteLinks()).toEqual([]);
});

test("skip link is first, targets main without an extra landmark, and route changes move heading focus", async () => {
  renderApp("#/flows");
  const skip = await screen.findByRole("link", { name: "Skip to content" });
  expect(document.querySelector("a")).toBe(skip);
  expect(skip.getAttribute("href")).toBe("#main-content");
  const main = screen.getByRole("main");
  expect(main.id).toBe("main-content");
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(screen.queryByRole("complementary")).toBeNull();

  fireEvent.click(skip);
  expect(window.location.hash).toBe("#/flows");
  expect(document.activeElement).toBe(main);

  act(() => {
    window.location.hash = "#/activity";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  const nextHeading = screen.getByRole("heading", { level: 1, name: "Activity" });
  expect(document.activeElement).toBe(nextHeading);
  expect(document.title).toBe("Activity - FlowDriven");
});

test("TC-UI-30 renders LegacyApp under the legacy provider for old routes and TC-j01-02 redirects empty and root hashes", async () => {
  const legacyHashes = [
    "",
    "#/",
    "#/builder",
    "#/inbox",
    "#/runs",
    "#/harnesses",
    "#/readiness/example.fill-timesheet",
  ];
  for (const hash of legacyHashes) {
    const view = renderApp(hash);
    if (hash === "" || hash === "#/") {
      expect(await screen.findByRole("heading", { level: 1, name: "Chats" })).toBeTruthy();
      expect(window.location.hash).toMatch(/^#\/chat\//);
      expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
      view.unmount();
      continue;
    }
    expect(window.location.hash, hash).toBe(hash);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(nav, hash).toBeTruthy();
    if (hash === "#/runs") {
      expect(await within(nav).findByRole("link", { name: "Inbox, 5 waiting" })).toBeTruthy();
    }
    view.unmount();
  }
});
