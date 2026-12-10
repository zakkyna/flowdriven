import { expect, test } from "vitest";
import { CODEX_EVENT_TYPES } from "../test-helpers/fake-codex-script.ts";

test("TC-AGT-22 parse events and fail safely", async () => {
  const { parseCodexStream, CODEX_STREAM_TYPES } = await import("./stream.ts");
  expect(CODEX_STREAM_TYPES).toEqual(CODEX_EVENT_TYPES);
  const lines = [
    { type: "session_start", session: "s" },
    { type: "message", text: "Hello" },
    { type: "tool_call", id: "1", tool: "file_read", input: {} },
    { type: "result", ok: true, text: "Hello" },
  ].map((event) => JSON.stringify(event));
  expect(parseCodexStream(lines)).toMatchObject({ exit: "ok", text: "Hello", toolCalls: 1, malformed: 0 });
  expect(parseCodexStream([JSON.stringify({ type: "error", code: "auth" })]).exit).toBe("auth");
  expect(parseCodexStream([JSON.stringify({ type: "error", code: "rate_limit" })]).exit).toBe("quota");
  expect(parseCodexStream(["bad", ...lines])).toMatchObject({ exit: "ok", malformed: 1 });
  expect(parseCodexStream(["bad", "bad", "bad", ...lines]).exit).toBe("failed");
  expect(parseCodexStream(["x".repeat(8 * 1024 * 1024 + 1)]).exit).toBe("failed");
});
