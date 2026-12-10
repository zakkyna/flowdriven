import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import type { Writable } from "node:stream";
import { afterEach, expect, test } from "vitest";
import { exampleAgentProfile } from "./agent-profiles.ts";
import {
  approvalRequest,
  CODEX_EVENT_TYPES,
  type CodexEvent,
  codexResult,
  commandItem,
  FAKE_CODEX_PATH,
  fileItem,
  makeFakeCodexHome,
  readFakeCodexCalls,
  readFakeCodexLog,
  threadStarted,
  turnCompleted,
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
test("B-22.T14 fake status can be written to stderr", () => {
  const script = { profile: exampleAgentProfile, signedIn: true, statusStream: "stderr" as const };
  const home = makeFakeCodexHome(script);
  homes.push(home);
  const result = run(home, script.profile.status.args);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(script.profile.status.signedIn.stdout);
  expect(result.status).toBe(0);
});

test("the fake replays injected events and records exact run arguments and stdin", () => {
  const profile = { ...exampleAgentProfile, run: ["perform", "--stream"] };
  const home = makeFakeCodexHome({
    profile,
    events: [threadStarted, ...codexResult("done")],
  });
  homes.push(home);
  const args = [...profile.run, "-s", "workspace-write", "-m", "example-model"];
  const result = run(home, args, "synthetic prompt");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(
    [threadStarted, ...codexResult("done")].map((event) => `${JSON.stringify(event)}\n`).join(""),
  );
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
    threadStarted,
    { type: "turn.started" },
    { type: "item.started", item: commandItem("call-1", "echo synthetic") },
    { type: "item.updated", item: commandItem("call-1", "echo synthetic") },
    { type: "item.completed", item: commandItem("call-1", "echo synthetic", "completed") },
    turnCompleted,
    { type: "turn.failed", error: { message: "Reached usage limit." } },
    { type: "error", message: "Please sign in again." },
    approvalRequest(fileItem("call-2", [{ path: "notes.txt", kind: "add" }])),
  ];
  const answer: CodexEvent = { type: "approval_answer", id: "call-2", decision: "approved" };
  expect(events.map(({ type }) => type)).toEqual(CODEX_EVENT_TYPES);
  expect(answer).toEqual({ type: "approval_answer", id: "call-2", decision: "approved" });
});

test("the fake replays resume events and reads approval answers from fd 3", async () => {
  const profile = { ...exampleAgentProfile, run: ["exec", "--json"], resume: ["exec", "resume"] };
  const home = makeFakeCodexHome({
    profile,
    events: [threadStarted],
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
  expect(stdout).toBe('{"type":"thread.started","thread_id":"synthetic-thread"}\n');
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
