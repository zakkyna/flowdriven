import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "../../test/render";

test("TC-UI-10 outside chat text uses the safe renderer", async () => {
  const openLink = vi.fn().mockResolvedValue({ ok: true, result: { opened: true } });
  const original = Reflect.get(window, "flowdrivenShell");
  Object.assign(window, { flowdrivenShell: { ...original, window: { ...original?.window, openLink } } });
  try {
    const { client } = renderApp("#/chat/c-outside", { scenario: "story-v2" });
    const log = await screen.findByRole("log");
    expect(log.querySelector("img")).toBeNull();
    expect(log.textContent).toContain('<img src=x onerror="window.__hit = 1">');
    expect(within(log).getAllByText("Includes text from an email or web page")).toHaveLength(1);
    const links = within(log).getAllByRole("link");
    expect(links).toHaveLength(1);
    fireEvent.click(within(log).getByRole("link", { name: "https://example.com/a" }));
    expect(openLink).toHaveBeenCalledWith("https://example.com/a");
    expect(Reflect.get(window, "__hit")).toBeUndefined();
    expect(
      client.calls.filter(({ operation }) =>
        ["approvals.resolve", "flows.confirm", "settings.update"].includes(operation),
      ),
    ).toEqual([]);
  } finally {
    Object.assign(window, { flowdrivenShell: original });
  }
});
