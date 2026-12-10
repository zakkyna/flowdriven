#!/usr/bin/env node
// synthetic: written by hand, never recorded
// Synthetic fake command, written by hand; no real agent output is recorded.
import { spawn } from "node:child_process";
import { appendFileSync, createReadStream, fstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CodexEvent, FakeCodexScript } from "./fake-codex-script.ts";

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
  process[script.statusStream ?? "stdout"].write(status.stdout);
  process.exitCode = status.exitCode;
} else if (isModels) {
  process.stdout.write(`${script.profile.models.join("\n")}\n`);
} else if (isRun) {
  const sandboxed = args.includes("workspace-write") || args.includes("sandbox_mode=workspace-write");
  const commands = new Map<string, boolean>();
  for (const value of script.events ?? []) {
    // Fixtures can also send intentionally malformed lines.
    let output = value;
    const event = value as CodexEvent | null;
    if (
      event &&
      typeof event === "object" &&
      "item" in event &&
      event.item?.type === "file_change" &&
      Array.isArray(event.item.changes)
    ) {
      const { item } = event;
      output = {
        ...event,
        item: {
          ...item,
          changes: item.changes.map(({ path, kind, content }) => {
            if (
              script.simulateFileWrites &&
              event.type === "item.completed" &&
              item.status === "completed" &&
              typeof content === "string"
            )
              writeFileSync(path, content);
            return { path, kind };
          }),
        },
      };
    }
    if (
      (event?.type === "item.started" || event?.type === "item.completed") &&
      event.item?.type === "command_execution"
    ) {
      commands.set(
        event.item.id,
        event.type === "item.completed" && event.item.status === "completed" && event.item.exit_code === 0,
      );
    }
    process.stdout.write(`${JSON.stringify(output)}\n`);
  }
  for (const ran of commands.values()) {
    const effects = script.commandEffects;
    appendFileSync(
      join(home, "fake-codex.calls.jsonl"),
      `${JSON.stringify({ kind: "command", ran, sandboxed, blocked: !ran || (sandboxed && !!(effects?.outsideWrite || effects?.networkSocket)), effects })}\n`,
    );
  }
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
} else {
  process.stderr.write("fake-codex: unknown command");
  process.exitCode = 3;
}
