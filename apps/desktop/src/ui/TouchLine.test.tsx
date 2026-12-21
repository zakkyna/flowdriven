import type { TouchView } from "@flowdriven/contracts";
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { LanguageProvider } from "../shell/language";
import { TouchLine } from "./TouchLine";

const touch: TouchView = {
  id: "write",
  sentence: "Reads the invoices in ~/Documents/Invoices",
  effect: "local_write",
  place: { kind: "folder", value: "~/Documents", label: "Documents" },
  fixedPlace: true,
  alwaysAsks: false,
  declared: "runs_alone",
  list: "on_its_own",
};

test.each([
  ["en", "Changes files"],
  ["id", "Mengubah file"],
])("B-13.T27 full parent place remains separate in %s", (language, kind) => {
  const { container } = render(
    <LanguageProvider language={language}>
      <TouchLine touch={touch} />
    </LanguageProvider>,
  );
  expect(screen.getByText(kind)).toBeTruthy();
  expect(screen.getByText(touch.sentence)).toBeTruthy();
  expect(screen.getByText("~/Documents")).toBeTruthy();
  expect(screen.getByText("~/Documents").parentElement?.parentElement).toBe(container.firstElementChild);
});

test.each(["en", "id"])("B-13.T27 touch without place has no place line in %s", (language) => {
  const { container } = render(
    <LanguageProvider language={language}>
      <TouchLine touch={{ ...touch, place: undefined }} />
    </LanguageProvider>,
  );
  expect(container.firstElementChild?.children).toHaveLength(2);
  expect(screen.getByText(touch.sentence)).toBeTruthy();
});
