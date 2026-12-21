// synthetic: written by hand, never recorded
// Synthetic fake script, written by hand; no real agent output is recorded.
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentProfile } from "./agent-profiles.ts";

type Status = "in_progress" | "completed" | "failed";
type FileChange = { path: string; kind: "add" | "update" | "delete"; content?: string };
type CodexUsage = {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
};
export type CodexItem =
  | { id: string; type: "agent_message" | "reasoning"; text: string }
  | {
      id: string;
      type: "command_execution";
      command: string;
      aggregated_output: string;
      exit_code: number | null;
      status: Status;
    }
  | { id: string; type: "file_change"; changes: FileChange[]; status: Status }
  | { id: string; type: "mcp_tool_call"; server: string; tool: string; arguments: unknown; status: Status }
  | { id: string; type: "web_search"; query: string; action: unknown }
  | { id: string; type: "todo_list"; items: unknown[] }
  | { id: string; type: "error"; message: string };

export type CodexEvent =
  | { type: "thread.started"; thread_id: string }
  | { type: "turn.started" }
  | { type: "item.started" | "item.updated" | "item.completed"; item: CodexItem }
  | { type: "turn.completed"; usage: CodexUsage }
  | { type: "turn.failed"; error: { message: string } }
  | { type: "error"; message: string }
  | { type: "approval_request"; id: string; item: CodexItem }
  | { type: "approval_answer"; id: string; decision: "approved" | "denied" };

export const CODEX_EVENT_TYPES = [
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

export const threadStarted = { type: "thread.started", thread_id: "synthetic-thread" } as const;
export const turnCompleted = {
  type: "turn.completed",
  usage: {
    input_tokens: 0,
    cached_input_tokens: 0,
    cache_write_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
  },
} as const;
export function codexResult(text: string): CodexEvent[] {
  return [{ type: "item.completed", item: { id: "answer", type: "agent_message", text } }, turnCompleted];
}
export function commandItem(id: string, command: string, status: Status = "in_progress"): CodexItem {
  return {
    id,
    type: "command_execution",
    command,
    aggregated_output: "",
    exit_code: status === "in_progress" ? null : status === "completed" ? 0 : 1,
    status,
  };
}
export function fileItem(id: string, changes: FileChange[], status: Status = "in_progress"): CodexItem {
  return { id, type: "file_change", changes, status };
}
export function mcpItem(id: string, server: string, tool: string, args: unknown): CodexItem {
  return { id, type: "mcp_tool_call", server, tool, arguments: args, status: "in_progress" };
}
export function approvalRequest(item: CodexItem): CodexEvent {
  return { type: "approval_request", id: item.id, item };
}

export type FakeCodexScript = {
  profile: AgentProfile;
  version?: string;
  signedIn?: boolean;
  statusStream?: "stdout" | "stderr";
  events?: unknown[];
  configToml?: string;
  commandEffects?: { outsideWrite: boolean; networkSocket: boolean };
  simulateFileWrites?: boolean;
  actions?: ("spawn_child" | "ignore_sigterm")[];
};
export type FakeCodexCall = { kind: "call"; args: string[]; cwd: string; env: string[]; prompt?: string };
export type FakeCodexLog =
  | FakeCodexCall
  | { kind: "child"; pid: number }
  | { kind: "answer"; id: string; decision: "approved" | "denied" }
  | {
      kind: "command";
      ran: boolean;
      sandboxed: boolean;
      blocked: boolean;
      effects?: FakeCodexScript["commandEffects"];
    };
export const FAKE_CODEX_PATH = fileURLToPath(new URL("./fake-codex.ts", import.meta.url));
export function makeFakeCodexHome(script: FakeCodexScript): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-codex-")));
  writeFakeCodexScript(home, script);
  if (script.configToml !== undefined) writeFileSync(join(home, "config.toml"), script.configToml);
  return home;
}
export function writeFakeCodexScript(home: string, script: FakeCodexScript): void {
  writeFileSync(join(home, "fake-codex.json"), JSON.stringify(script));
}
export function readFakeCodexCalls(home: string): FakeCodexCall[] {
  return readFakeCodexLog(home).filter((entry): entry is FakeCodexCall => entry.kind === "call");
}
export function readFakeCodexLog(home: string): FakeCodexLog[] {
  const path = join(home, "fake-codex.calls.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FakeCodexLog);
}
