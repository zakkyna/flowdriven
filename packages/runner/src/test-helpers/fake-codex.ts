#!/usr/bin/env node
// synthetic: written by hand, never recorded
// Synthetic fake command, written by hand; no real agent output is recorded.
import { spawn } from "node:child_process";
import { appendFileSync, createReadStream, fstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FakeCodexScript } from "./fake-codex-script.ts";

const home = process.env.HOME;
if (!home) throw new Error("HOME is required");
const script = JSON.parse(readFileSync(join(home, "fake-codex.json"), "utf8")) as FakeCodexScript;
const args = process.argv.slice(2);
const matches = (prefix: string[]) => prefix.length > 0 && prefix.every((value, i) => args[i] === value);
const isStatus = args.length === script.profile.status.args.length && matches(script.profile.status.args);
const isModels = args.length === script.profile.modelsCommand.length && matches(script.profile.modelsCommand);
const isRun = matches(script.profile.run) || matches(script.profile.resume);
if (script.actions?.includes("ignore_sigterm")) process.on("SIGTERM", () => {});
if (isRun && script.actions?.includes("spawn_child")) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(
    join(home, "fake-codex.calls.jsonl"),
    `${JSON.stringify({ kind: "child", pid: child.pid })}\n`,
  );
}
let prompt: string | undefined;
if (isRun) {
  prompt = "";
  for await (const chunk of process.stdin) prompt += String(chunk);
}
appendFileSync(
  join(home, "fake-codex.calls.jsonl"),
  `${JSON.stringify({
    kind: "call",
    args,
    cwd: process.cwd(),
    env: Object.keys(process.env)
      .filter((key) => key !== "__CF_USER_TEXT_ENCODING")
      .sort(),
    ...(prompt === undefined ? {} : { prompt }),
  })}\n`,
);
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${script.version ?? "0.166.0"}\n`);
} else if (args.length === 1 && args[0] === "--help") {
  process.stdout.write("fake codex\n");
} else if (isStatus) {
  const status = script.signedIn === false ? script.profile.status.signedOut : script.profile.status.signedIn;
  process.stdout.write(status.stdout);
  process.exitCode = status.exitCode;
} else if (isModels) {
  process.stdout.write(`${script.profile.models.join("\n")}\n`);
} else if (isRun) {
  const events = script.events ?? [];
  if (script.simulateFileWrites) {
    // Finish the simulated write before reporting it, so path checks see a stable file.
    for (const event of events) {
      const write = event as {
        type?: string;
        id?: string;
        tool?: string;
        input?: { file_path?: string; content?: string };
      } | null;
      if (write?.type !== "tool_call" || write.tool !== "file_write") continue;
      const ran = events.some((item) => {
        const reply = item as { type?: string; id?: string; ok?: boolean } | null;
        return reply?.type === "tool_result" && reply.id === write.id && reply.ok === true;
      });
      if (ran && typeof write.input?.file_path === "string" && typeof write.input.content === "string")
        writeFileSync(write.input.file_path, write.input.content);
    }
  }
  for (const event of events) process.stdout.write(`${JSON.stringify(event)}\n`);
  let approvalAnswers = "";
  let approvalSocket = false;
  try {
    approvalSocket = fstatSync(3).isSocket();
  } catch {
    // This invocation did not get an approval pipe.
  }
  if (approvalSocket) {
    const pipe = createReadStream("", { fd: 3, autoClose: false });
    for await (const chunk of pipe) approvalAnswers += String(chunk);
  }
  for (const line of approvalAnswers.split("\n").filter(Boolean)) {
    const answer = JSON.parse(line) as { type: string; id?: string; decision?: string };
    if (
      answer.type !== "approval_answer" ||
      !answer.id ||
      !["approved", "denied"].includes(answer.decision ?? "")
    )
      throw new Error("fake-codex: invalid approval answer");
    appendFileSync(
      join(home, "fake-codex.calls.jsonl"),
      `${JSON.stringify({ kind: "answer", id: answer.id, decision: answer.decision })}\n`,
    );
  }
  if (script.actions?.includes("ignore_sigterm") || script.actions?.includes("spawn_child"))
    await new Promise(() => setInterval(() => {}, 1000));
  const sandboxed = args.includes("workspace-write") || args.includes("sandbox_mode=workspace-write");
  for (const event of events) {
    if (typeof event === "object" && event !== null && "type" in event && event.type === "tool_call") {
      const toolEvent = event as { id?: string; tool?: string };
      if (toolEvent.tool === "command") {
        const ran = events.some((item) => {
          const reply = item as { type?: string; id?: string; ok?: boolean } | null;
          return reply?.type === "tool_result" && reply.id === toolEvent.id && reply.ok === true;
        });
        const effects = script.commandEffects;
        appendFileSync(
          join(home, "fake-codex.calls.jsonl"),
          `${JSON.stringify({ kind: "command", ran, sandboxed, blocked: !ran || (sandboxed && !!(effects?.outsideWrite || effects?.networkSocket)), effects })}\n`,
        );
      }
    }
  }
} else {
  process.stderr.write("fake-codex: unknown command");
  process.exitCode = 3;
}
