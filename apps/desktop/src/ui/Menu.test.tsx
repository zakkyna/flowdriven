import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Menu, type MenuGroup } from "./Menu";

afterEach(cleanup);

function makeGroups(onChoose: (value: string) => void): MenuGroup[] {
  return [
    {
      id: "claude-code",
      label: "Claude Code",
      items: [
        {
          id: "claude-opus-5-5",
          label: "Opus 5.5",
          role: "menuitemradio",
          checked: false,
          onSelect: () => onChoose("claude-opus-5-5"),
        },
        {
          id: "claude-sonnet-5-5",
          label: "Sonnet 5.5",
          role: "menuitemradio",
          checked: true,
          onSelect: () => onChoose("claude-sonnet-5-5"),
        },
        {
          id: "claude-haiku-5-5",
          label: "Haiku 5.5",
          role: "menuitemradio",
          checked: false,
          onSelect: () => onChoose("claude-haiku-5-5"),
        },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      items: [
        {
          id: "gpt-6.1-sol",
          label: "GPT-6.1 Sol",
          role: "menuitemradio",
          checked: false,
          onSelect: () => onChoose("gpt-6.1-sol"),
        },
        {
          id: "gpt-6.1-terra",
          label: "GPT-6.1 Terra",
          role: "menuitemradio",
          checked: false,
          onSelect: () => onChoose("gpt-6.1-terra"),
        },
        {
          id: "gpt-6-luna",
          label: "GPT-6 Luna",
          role: "menuitemradio",
          checked: false,
          onSelect: () => onChoose("gpt-6-luna"),
        },
      ],
    },
  ];
}

test("TC-UI-18 A menu has the menu roles and the arrow keys work", () => {
  const onChoose = vi.fn();
  render(
    <Menu
      label="Claude Code · Sonnet 5.5"
      ariaLabel="Claude Code · Sonnet 5.5"
      groups={makeGroups(onChoose)}
    />,
  );

  const button = screen.getByRole("button", { name: "Claude Code · Sonnet 5.5" });
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();

  button.focus();
  fireEvent.keyDown(button, { key: "Enter" });

  expect(button.getAttribute("aria-expanded")).toBe("true");
  const menu = screen.getByRole("menu");
  const claudeGroup = within(menu).getByRole("group", { name: "Claude Code" });
  const codexGroup = within(menu).getByRole("group", { name: "Codex" });
  expect(within(claudeGroup).getAllByRole("menuitemradio")).toHaveLength(3);
  expect(within(codexGroup).getAllByRole("menuitemradio")).toHaveLength(3);

  const radios = within(menu).getAllByRole("menuitemradio");
  expect(radios).toHaveLength(6);
  expect(radios[0]?.getAttribute("aria-checked")).toBe("false");
  expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(radios[0]);

  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(radios[1]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(radios[2]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(radios[1]);

  fireEvent.keyDown(menu, { key: "End" });
  expect(document.activeElement).toBe(radios[5]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(radios[5]);

  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(radios[0]);
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(radios[0]);

  fireEvent.keyDown(menu, { key: "Enter" });
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(onChoose).toHaveBeenCalledWith("claude-opus-5-5");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();
});

test("TC-UI-19 Escape and Tab close a menu and focus returns", () => {
  const onChoose = vi.fn();
  render(
    <div>
      <button type="button">Outside target</button>
      <Menu
        label="Claude Code · Sonnet 5.5"
        ariaLabel="Claude Code · Sonnet 5.5"
        groups={makeGroups(onChoose)}
      />
    </div>,
  );

  const button = screen.getByRole("button", { name: "Claude Code · Sonnet 5.5" });

  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const menu1 = screen.getByRole("menu");
  fireEvent.keyDown(menu1, { key: "Escape" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onChoose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);

  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  const menu2 = screen.getByRole("menu");
  fireEvent.keyDown(menu2, { key: "Tab" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onChoose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);

  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Outside target" }));
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onChoose).not.toHaveBeenCalled();
});

test("B-17.T10(d) placement uses scroll container bounds and chooses the larger side", async () => {
  const { computeMenuPlacement } = await import("./Menu");
  expect(
    computeMenuPlacement({ left: 20, right: 120, top: 700, bottom: 736 }, 375, 812, 16, 280, 52),
  ).toMatchObject({ direction: "above", maxHeight: 632 });
  expect(
    computeMenuPlacement({ left: 20, right: 120, top: 100, bottom: 136 }, 375, 812, 16, 280, 52),
  ).toMatchObject({ direction: "below", maxHeight: 660 });
});
