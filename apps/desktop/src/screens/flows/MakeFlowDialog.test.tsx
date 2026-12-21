import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp, renderAppBoth } from "../../test/render";

for (const id of ["TC-j22-01", "TC-j22-02"])
  test(id, async () => {
    await renderAppBoth("#/flows", { scenario: "story-v2" }, async ({ language }) => {
      fireEvent.click(
        await screen.findByRole("button", { name: language === "en" ? "Make a new flow" : /flow baru/i }),
      );
      expect(within(screen.getByRole("dialog")).getAllByRole("button")).toHaveLength(3);
    });
  });

test("TC-j22-01 cancel and skill choice", async () => {
  const { client } = renderApp("#/flows", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  let dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText("Choose how to start.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(client.calls.filter((c) => c.operation === "chats.create")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Make a new flow" }));
  dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "From a skill" }));
  expect(window.location.hash).toBe("#/skills");
});

test("TC-j22-02 make chat posts and acts on the suggestion index", async () => {
  const { client } = renderApp("#/flows", { scenario: "story-v2" });
  fireEvent.click(await screen.findByRole("button", { name: "Make a new flow" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Describe it in chat" }));
  expect(await screen.findByText("Tell me what it should do, in your own words.")).toBeTruthy();
  expect(client.calls.filter((c) => c.operation === "chats.create")).toEqual([
    { operation: "chats.create", input: { subject: { kind: "make" } } },
  ]);
  const chip = await screen.findByRole("button", {
    name: "Every Friday, collect the invoices from my email into a spreadsheet",
  });
  fireEvent.click(chip);
  await waitFor(() =>
    expect(
      client.calls.some(
        (c) =>
          c.operation === "chats.act" &&
          typeof c.input === "object" &&
          c.input !== null &&
          "action" in c.input &&
          c.input.action === "suggestion" &&
          "values" in c.input &&
          JSON.stringify(c.input.values) === '{"chip":0}',
      ),
    ).toBe(true),
  );
  expect(
    (await screen.findAllByText("Every Friday, collect the invoices from my email into a spreadsheet"))
      .length,
  ).toBeGreaterThanOrEqual(2);
  expect(screen.queryByText(/In this prototype/)).toBeNull();
});
