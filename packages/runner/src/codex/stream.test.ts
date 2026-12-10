import { expect, test } from "vitest";
import { CODEX_EVENT_TYPES } from "../test-helpers/fake-codex-script.ts";

test("TC-AGT-22 parse events and fail safely", async () => {
  const { parseCodexStream, CODEX_STREAM_TYPES } = await import("./stream.ts");
  expect(CODEX_STREAM_TYPES).toEqual(CODEX_EVENT_TYPES);
  const lines = [
    { type: "thread.started", thread_id: "s" },
    { type: "item.completed", item: { id: "msg", type: "agent_message", text: "Hello" } },
    { type: "item.started", item: { id: "1", type: "command_execution", command: "ls" } },
    { type: "turn.completed", usage: {} },
  ].map((event) => JSON.stringify(event));
  expect(parseCodexStream(lines)).toMatchObject({ exit: "ok", text: "Hello", toolCalls: 1, malformed: 0 });
  expect(parseCodexStream([JSON.stringify({ type: "error", message: "Please sign in again." })]).exit).toBe(
    "auth",
  );
  expect(
    parseCodexStream([JSON.stringify({ type: "turn.failed", error: { message: "Reached usage limit." } })])
      .exit,
  ).toBe("quota");
  expect(parseCodexStream(["bad", ...lines])).toMatchObject({ exit: "ok", malformed: 1 });
  expect(parseCodexStream(["bad", "bad", "bad", ...lines]).exit).toBe("failed");
  expect(parseCodexStream(["x".repeat(8 * 1024 * 1024 + 1)]).exit).toBe("failed");
});
