import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderAppBoth } from "../../test/render";

test("TC-UI-11 flow names stay literal", async () => {
  await renderAppBoth(
    "#/flows",
    {
      scenario: "story-v2",
      setup(client) {
        const flow = client.state.flows[0];
        if (flow) flow.summary.name = "<b>Weekly</b> report";
      },
    },
    async ({ container }) => {
      expect(await screen.findByText("<b>Weekly</b> report")).toBeTruthy();
      expect(container.querySelector("b")).toBeNull();
    },
  );
});

test("TC-UI-11 rail search renders the same literal name", async () => {
  await renderAppBoth(
    "#/flows",
    {
      scenario: "story-v2",
      setup(client) {
        const flow = client.state.flows[0];
        if (flow) {
          flow.summary.name = "<b>Weekly</b> report";
          flow.summary.summary = "";
        }
      },
    },
    async ({ container, language }) => {
      expect(await screen.findByText("<b>Weekly</b> report")).toBeTruthy();
      fireEvent.keyDown(document, { key: "k", metaKey: true });
      const dialog = screen.getByRole("dialog", { name: language === "en" ? "Search" : "Cari" });
      const input = within(dialog).getByRole("combobox");
      fireEvent.change(input, { target: { value: "<b>Weekly</b> report" } });
      const result = await within(dialog).findByRole("option", { name: "<b>Weekly</b> report" });
      expect(result.textContent).toBe("<b>Weekly</b> report");
      expect(container.querySelector("b")).toBeNull();
    },
  );
});
