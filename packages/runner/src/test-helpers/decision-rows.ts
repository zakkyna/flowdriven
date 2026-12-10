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
