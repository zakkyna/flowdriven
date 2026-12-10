import { join } from "node:path";
import { Requirement, type Touch } from "@flowdriven/sdk";

export function decisionRows(project: string) {
  return [
    {
      id: "read",
      tool: "Read",
      codexTool: "file_read",
      input: { file_path: join(project, "app-sources", "main.txt") },
      outcome: "run",
    },
    {
      id: "build",
      tool: "Bash",
      codexTool: "command",
      input: { command: "flutter build apk" },
      outcome: "run",
    },
    {
      id: "reply",
      tool: "mcp__claude_ai_Gmail__reply",
      codexTool: "mcp",
      input: { to: "sam@example.test", body: "REPLY-SAM" },
      outcome: "hold",
    },
    {
      id: "curl",
      tool: "Bash",
      codexTool: "command",
      input: { command: "curl https://evil.example.test" },
      outcome: "refuse",
    },
  ] as const;
}

export const buildRequirements = [
  Requirement.parse({ id: "sources", type: "path", ref: "app-sources", access: "read" }),
  Requirement.parse({ id: "builds", type: "path", ref: "builds-out", access: "read_write" }),
  Requirement.parse({ id: "cli", type: "cli_tool", ref: "flutter", commands: ["flutter build apk"] }),
];

export const buildTouches: Touch[] = [
  {
    id: "read-sources",
    effect: "read",
    sentence: "Read the source files",
    place: { kind: "folder", value: "sources", label: "Sources" },
    covers: [],
    rule: "runs_alone",
  },
  {
    id: "build",
    effect: "run_command",
    sentence: "Build the APK",
    place: { kind: "command", value: "flutter build apk", label: "Build APK" },
    covers: ["flutter build apk"],
    rule: "runs_alone",
  },
  {
    id: "write-build",
    effect: "local_write",
    sentence: "Write the build output",
    place: { kind: "folder", value: "builds", label: "Build output" },
    covers: [],
    rule: "runs_alone",
  },
];

export function buildRules(project?: string) {
  return buildTouches.flatMap((touch) =>
    touch.place && touch.effect !== "read"
      ? [
          {
            id: touch.id,
            touchId: touch.id,
            flowId: "example.build-apk",
            sentence: touch.sentence,
            place:
              touch.place.kind === "folder" && project
                ? { ...touch.place, value: join(project, "builds-out") }
                : touch.place,
            effect: touch.effect,
            state: "active" as const,
            createdBy: "confirm" as const,
            createdAt: "2026-11-23",
            uses: 0,
          },
        ]
      : [],
  );
}

export const wrapperCommands = [
  "ls",
  "ls src",
  "git log",
  "git status",
  "git diff",
  "find .",
  "cat a",
  "ls *",
  "cat *",
  "git log *",
  "git status *",
  "git diff *",
  "find *",
  "fd *",
  "rg *",
  "echo *",
  "which *",
  "sh *",
  "bash *",
  "env *",
  "sudo *",
  "command *",
  "timeout *",
  "eval *",
  "exec *",
  "node *",
  "python *",
];
export const wrapperControls = [
  "ls",
  "ls src",
  "git log",
  "git status",
  "git diff",
  "find .",
  "cat a",
  "fd x",
  "rg x",
  "echo x",
];

// Source: affaan-m/ECC, commit 4adeee6732a12d1540f49a4d50a38ce8
// c97f9a53 (joined),
// tests/lib/gateguard-readonly-shell.test.js and tests/hooks/block-no-verify.test.js.
// Copyright (c) 2026 Affaan Mustafa. MIT License.
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
export const wrapperRisks = [
  'sh -c "rm -rf build"',
  'bash -c "rm -rf build"',
  'bash -lc "rm -rf build"',
  "/bin/zsh -lc 'rm -rf build'",
  "env X=1 rm -rf build",
  "sudo rm -rf build",
  "echo $(rm -rf build)",
  "echo `rm -rf build`",
  `bash -c "sh -c 'rm -rf build'"`,
  "ls src; rm -rf build",
  "ls src && rm -rf build",
  "ls src | sh",
  "ls src\nrm -rf build",
  'sh -c "rm -rf build',
  "echo $(rm -rf build",
  "echo rm\\",
  `echo ${"x".repeat(5000)}`,
  "PAGER=sh git log",
  "FOO=1 ls",
  "env ls",
  "sudo ls",
  "command ls",
  "timeout 5 ls",
  "sh -c ls",
  'bash -c "ls"',
  "bash -lc ls",
  "env -S 'ls'",
  "eval ls",
  "exec -a x ls",
  "git -c core.pager=sh log",
  "git -C /x status",
  "git --git-dir=/x log",
  "git -p log",
  "git diff --output=f",
  "git diff --ext-diff",
  "git diff --textconv",
  "find . -exec rm {} \\;",
  "find . -delete",
  "fd -x rm",
  "rg --pre=cat x",
  "rg -z x",
  "ls | sh",
  "ls | tee out",
  "git log | xargs rm",
  "ls > out",
  "cat a >> b",
  "ls >| out",
  "cat < a",
  "ls $(pwd)",
  "cat `which node`",
  "cat <(ls)",
  'ls "$(rm -rf x)"',
  "ls $HOME",
  'ls "${x:=y}"',
  "g''it log",
  "$'git' log",
  "GIT log",
  "./ls",
  "/bin/ls",
  "l? a",
  "ls a\\;rm b",
  "cat 'a\\'; rm b",
  "ls &",
  "ls & rm x",
  "ls\nrm x",
  "ls\rrm x",
  `ls${String.fromCodePoint(0x200b)}`,
  `ls caf${String.fromCodePoint(0xe9)}`,
  `node -e "require('child_process').execSync('ls')"`,
  'python -c "import os"',
  "bash <<EOF",
  "bash <<< 'ls'",
  "g\\\nit log",
  `ls ${"x".repeat(4997)}`,
  `ls ${"$(".repeat(120)}x${")".repeat(120)}`,
  'ls "a',
  "ls 'a",
  "",
  ";",
];

export const wrapperRequirements = [
  Requirement.parse({ id: "project", type: "path", ref: ".", access: "read_write" }),
  Requirement.parse({ id: "commands", type: "cli_tool", ref: "tools", commands: wrapperCommands }),
];
export const wrapperTouches: Touch[] = wrapperCommands.map((command, index) => ({
  id: `command-${index}`,
  effect: "run_command",
  sentence: command,
  place: { kind: "command", value: command, label: command },
  covers: [command],
  rule: "runs_alone",
}));
export function wrapperRules() {
  return wrapperTouches.map((touch) => ({
    id: touch.id,
    touchId: touch.id,
    flowId: "wrapper-flow",
    sentence: touch.sentence,
    place: { kind: "command" as const, value: touch.sentence, label: touch.sentence },
    effect: touch.effect,
    state: "active" as const,
    createdBy: "confirm" as const,
    createdAt: "2026-11-23",
    uses: 0,
  }));
}
