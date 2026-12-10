import { MAX_LINE_BYTES, parseEvent, type StreamEvent } from "../claude/stream.ts";
import type { ModelUsage } from "../storage.ts";

export const CODEX_STREAM_TYPES = [
  "thread.started",
  "turn.started",
  "item.started",
  "item.updated",
  "item.completed",
  "turn.completed",
  "turn.failed",
  "error",
  "approval_request",
] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function codexItem(value: unknown): (StreamEvent & { id: string }) | undefined {
  return isRecord(value) && typeof value.id === "string" && typeof value.type === "string"
    ? { ...value, id: value.id, type: value.type }
    : undefined;
}

export function codexFailure(event: StreamEvent): "auth" | "quota" | "failed" {
  const message = event.type === "turn.failed" && isRecord(event.error) ? event.error.message : event.message;
  const text = typeof message === "string" ? message.toLowerCase() : "";
  if (text.includes("usage limit")) return "quota";
  if (text.includes("sign in again")) return "auth";
  return "failed";
}

export function codexUsage(value: unknown, model: string): ModelUsage[] {
  if (!isRecord(value)) return [];
  const count = (field: string) => {
    const n = value[field];
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.min(1e12, Math.floor(n)) : 0;
  };
  const cacheRead = count("cached_input_tokens");
  return [
    {
      model,
      input: Math.max(0, count("input_tokens") - cacheRead),
      cacheRead,
      cacheWrite: count("cache_write_input_tokens"),
      output: count("output_tokens"),
    },
  ];
}

export function parseCodexStream(lines: readonly string[]): {
  exit: "ok" | "auth" | "quota" | "failed";
  text: string;
  toolCalls: number;
  malformed: number;
} {
  const state = { text: "", toolCalls: 0, malformed: 0 };
  const tools = new Set<string>();
  for (const line of lines) {
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) break;
    const event = parseEvent(line);
    if (!event) {
      if (++state.malformed >= 3) break;
      continue;
    }
    if (event.type === "turn.completed") return { ...state, exit: "ok" };
    if (event.type === "error" || event.type === "turn.failed")
      return { ...state, exit: codexFailure(event) };
    if (event.type !== "item.started" && event.type !== "item.completed") continue;
    const item = codexItem(event.item);
    if (item?.type === "agent_message" && event.type === "item.completed" && typeof item.text === "string")
      state.text = item.text;
    if (item && ["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(item.type)) {
      tools.add(item.id);
      state.toolCalls = tools.size;
    }
  }
  return { ...state, exit: "failed" };
}
