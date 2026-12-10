import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import type { Writable } from "node:stream";
import { afterEach, expect, test } from "vitest";
import { exampleAgentProfile } from "./agent-profiles.ts";
import {
  CODEX_EVENT_TYPES,
  type CodexEvent,
  FAKE_CODEX_PATH,
  makeFakeCodexHome,
  readFakeCodexCalls,
  readFakeCodexLog,
} from "./fake-codex-script.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function run(home: string, args: string[], input = "") {
  return spawnSync(FAKE_CODEX_PATH, args, {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH },
    input,
    encoding: "utf8",
  });
}
test("the fake uses injected status commands and outputs", () => {
  const profile = {
    ...exampleAgentProfile,
    status: {
      args: ["check", "login"],
      signedIn: { stdout: "yes!\n", exitCode: 0 },
      signedOut: { stdout: "no!\n", exitCode: 7 },
    },
  };
  const home = makeFakeCodexHome({ profile, signedIn: false });
  homes.push(home);
  const result = run(home, profile.status.args);
  expect(result.stdout).toBe("no!\n");
  expect(result.status).toBe(7);
  expect(run(home, exampleAgentProfile.status.args).status).toBe(3);
});
test("the fake replays injected events and records exact run arguments and stdin", () => {
  const profile = { ...exampleAgentProfile, run: ["perform", "--stream"] };
  const home = makeFakeCodexHome({
    profile,
    events: [{ type: "started" }, { type: "result", text: "done" }],
  });
  homes.push(home);
  const args = [...profile.run, "-s", "workspace-write", "-m", "example-model"];
  const result = run(home, args, "synthetic prompt");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('{"type":"started"}\n{"type":"result","text":"done"}\n');
  expect(readFakeCodexCalls(home)).toEqual([
    { kind: "call", args, cwd: home, env: ["HOME", "PATH"], prompt: "synthetic prompt" },
  ]);
});

test("the fake answers the injected model list command", () => {
  const profile = { ...exampleAgentProfile, modelsCommand: ["catalog", "models"] };
  const home = makeFakeCodexHome({ profile });
  homes.push(home);
  const result = run(home, ["catalog", "models"]);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("example-model\nexample-fast\n");
});

test("the fake Codex events use the hand-typed exec JSON shapes", () => {
  const events: CodexEvent[] = [
    { type: "session_start", session: "synthetic-session" },
    {
      type: "configured",
      sandbox: "workspace-write",
      model: "gpt-6.1-terra",
      approvalPolicy: "on-request",
      mcpServers: ["synthetic-server"],
      tier: "enforced",
    },
    { type: "message", text: "Synthetic progress." },
    { type: "tool_call", id: "call-1", tool: "command", input: { command: "echo synthetic" } },
    { type: "tool_result", id: "call-1", ok: true },
    { type: "approval_request", id: "call-2", tool: "mcp", input: { server: "synthetic-server" } },
    { type: "error", code: "rate_limit", resetsAt: "synthetic-time" },
    { type: "result", ok: true, text: "Synthetic result." },
  ];
  const answer: CodexEvent = { type: "approval_answer", id: "call-2", decision: "approved" };
  expect(events.map(({ type }) => type)).toEqual(CODEX_EVENT_TYPES);
  expect(answer).toEqual({ type: "approval_answer", id: "call-2", decision: "approved" });
});

test("the fake replays resume events and reads approval answers from fd 3", async () => {
  const profile = { ...exampleAgentProfile, run: ["exec", "--json"], resume: ["exec", "resume"] };
  const home = makeFakeCodexHome({
    profile,
    events: [{ type: "configured", sandbox: "workspace-write", model: "example-model" }],
  });
  homes.push(home);
  const args = [...profile.resume, "-s", "workspace-write", "-m", "example-model"];
  const child = spawn(FAKE_CODEX_PATH, args, {
    cwd: home,
    env: { HOME: home, PATH: process.env.PATH },
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  const closed = new Promise<number | null>((resolve) => child.once("close", (code) => resolve(code)));
  child.stdin.end("synthetic prompt\n");
  (child.stdio[3] as Writable).end('{"type":"approval_answer","id":"call-1","decision":"approved"}\n');
  expect(await closed).toBe(0);
  expect(stdout).toBe('{"type":"configured","sandbox":"workspace-write","model":"example-model"}\n');
  expect(readFakeCodexLog(home)).toContainEqual({ kind: "answer", id: "call-1", decision: "approved" });
});

test("the fake writes optional synthetic config into its home without adding it to argv", () => {
  const profile = { ...exampleAgentProfile };
  const home = makeFakeCodexHome({ profile, configToml: "model = 'synthetic-model'\n" });
  homes.push(home);
  const args = ["--version"];
  expect(readFileSync(`${home}/config.toml`, "utf8")).toBe("model = 'synthetic-model'\n");
  expect(run(home, args).status).toBe(0);
  expect(readFakeCodexCalls(home)[0]?.args).toEqual(args);
});
