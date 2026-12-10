import type { TouchView } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { neverList } from "./neverList";

test("B-18.T5 TC-j21-11 TC-j22-05 derives the same rows for saved and draft touches", () => {
  const touches: TouchView[] = [
    {
      id: "read",
      sentence: "Read",
      effect: "read",
      fixedPlace: false,
      alwaysAsks: false,
      declared: "runs_alone",
      list: "on_its_own",
    },
    {
      id: "blocked",
      sentence: "Never delete this entry",
      effect: "delete",
      fixedPlace: false,
      alwaysAsks: true,
      declared: "not_allowed",
      list: "never",
    },
  ];
  const rows = neverList(touches, (key) => t(key));
  expect(rows.map((row) => row.sentence)).toEqual([
    "Never delete this entry",
    "Sends messages",
    "Posts in public",
    "Pays for anything",
    "Deletes anything",
    "Merges code",
  ]);
  expect(
    neverList([...touches, ...rows.filter((row) => row.id.startsWith("never-"))], (key) => t(key)),
  ).toEqual(rows);
});
