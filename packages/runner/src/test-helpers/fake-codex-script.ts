// synthetic: written by hand, never recorded
// Synthetic fake script, written by hand; no real agent output is recorded.
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentProfile } from "./agent-profiles.ts";

export type CodexEvent =
  | { type: "session_start"; session: string }
  | {
      type: "configured";
      sandbox: string;
      model: string;
      approvalPolicy: string;
      mcpServers: string[];
      tier: string;
    }
  | { type: "message"; text: string }
  | { type: "tool_call"; id: string; tool: "command" | "file_read" | "file_write" | "mcp"; input: unknown }
  | { type: "tool_result"; id: string; ok: boolean }
  | { type: "approval_request"; id: string; tool: string; input: unknown }
  | { type: "error"; code: "auth" | "rate_limit"; resetsAt?: string }
  | { type: "result"; ok: boolean; text: string }
  | { type: "approval_answer"; id: string; decision: "approved" | "denied" };

export const CODEX_EVENT_TYPES = [
  "session_start",
  "configured",
  "message",
  "tool_call",
  "tool_result",
  "approval_request",
  "error",
  "result",
] as const;

export type FakeCodexScript = {
  profile: AgentProfile;
  version?: string;
  signedIn?: boolean;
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
