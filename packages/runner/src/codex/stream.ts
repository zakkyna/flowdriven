export const CODEX_STREAM_TYPES = [
  "session_start",
  "configured",
  "message",
  "tool_call",
  "tool_result",
  "approval_request",
  "error",
  "result",
] as const;
export function parseCodexStream(lines: readonly string[]): {
  exit: "ok" | "auth" | "quota" | "failed";
  text: string;
  toolCalls: number;
  malformed: number;
} {
  const state: {
    exit: "ok" | "auth" | "quota" | "failed";
    text: string;
    toolCalls: number;
    malformed: number;
  } = { exit: "failed", text: "", toolCalls: 0, malformed: 0 };
  for (const line of lines) {
    if (Buffer.byteLength(line) > 8 * 1024 * 1024) return { ...state, exit: "failed" };
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      event = undefined;
    }
    if (
      !event ||
      typeof event !== "object" ||
      Array.isArray(event) ||
      !("type" in event) ||
      typeof event.type !== "string"
    ) {
      if (++state.malformed >= 3) return { ...state, exit: "failed" };
      continue;
    }
    if (event.type === "message" && "text" in event && typeof event.text === "string")
      state.text += event.text;
    if (event.type === "tool_call") state.toolCalls++;
    if (event.type === "error" && "code" in event) {
      if (event.code === "auth") return { ...state, exit: "auth" };
      if (event.code === "rate_limit") return { ...state, exit: "quota" };
    }
    if (event.type === "result" && "ok" in event) state.exit = event.ok === true ? "ok" : "failed";
  }
  return state;
}
