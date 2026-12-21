import type { Notice } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { createFakeNoticeSink } from "./notice-sink.ts";

test("fake notice sink records every notice and clear in order", () => {
  const sink = createFakeNoticeSink();
  const first: Notice = {
    id: "one",
    kind: "approval_waiting",
    title: { key: "notice.decisionTitle" },
    body: { key: "notice.decisionBody" },
    language: "en",
    target: { screen: "run", runId: "run-1" },
  };
  const second: Notice = {
    id: "two",
    kind: "run_blocked",
    title: { key: "notice.problemTitle" },
    body: { key: "notice.problemBody" },
    language: "en",
    target: { screen: "run", runId: "run-1" },
  };
  expect(sink.notices).toEqual([]);
  expect(sink.clears).toEqual([]);
  sink.send(first);
  sink.send(second);
  sink.clear("question:q-1");
  sink.clear("approval:ap-1");
  expect(sink.notices).toEqual([first, second]);
  expect(sink.clears).toEqual(["question:q-1", "approval:ap-1"]);
});
