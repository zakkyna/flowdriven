import type { MemoryOff } from "../claude/args.ts";

export const CODEX_MEMORY_OFF: MemoryOff = {
  settings: { "features.memories": false },
  gap: "own_instruction_files",
};
export type CodexArgsProfile = {
  canAnswerApprovals?: boolean;
  program: string;
  run: string[];
  sandboxFlag: string;
  sandbox: { workspaceWrite: string; readOnly: string; chat: string };
  modelFlag: string;
  resume: string[];
  refusedValues: string[];
  memoryOff?: MemoryOff;
  worker: { hooks: string[]; scoped: string[] };
};
export const CODEX_PROFILE: CodexArgsProfile = {
  canAnswerApprovals: false,
  program: "codex",
  run: ["exec", "--json"],
  sandboxFlag: "-s",
  sandbox: { workspaceWrite: "workspace-write", readOnly: "read-only", chat: "workspace-write" },
  modelFlag: "-m",
  resume: ["exec", "resume"],
  refusedValues: [
    "danger-full-access",
    "--dangerously-bypass-approvals-and-sandbox",
    "--dangerously-bypass-hook-trust",
    "--approve-for-me",
    "--full-auto",
    "--yolo",
  ],
  memoryOff: CODEX_MEMORY_OFF,
  worker: { hooks: [], scoped: [] },
};
const refused = [
  "--dangerously-bypass-approvals-and-sandbox",
  "--yolo",
  "--dangerously-skip-permissions",
  "--trust-all-tools",
  "--full-auto",
  "-p",
  "--profile",
  "--enable",
  "--disable",
];
export function assertSafeCodexArgs(profile: CodexArgsProfile, args: readonly string[]): void {
  const allowed = new Set([
    "sandbox_mode=workspace-write",
    "sandbox_mode=read-only",
    ...Object.entries(profile.memoryOff?.settings ?? {}).map(([key, value]) => `${key}=${value}`),
    ...profile.worker.hooks,
    ...profile.worker.scoped,
  ]);
  let sandboxCount = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    for (const flag of [...refused, ...profile.refusedValues]) {
      if (arg === flag || arg.startsWith(`${flag}=`) || (flag === "danger-full-access" && arg.includes(flag)))
        throw new Error(`Refused flag: ${flag}`);
    }
    if (arg === "-s" || arg === "--sandbox" || arg.startsWith("--sandbox=")) {
      if (++sandboxCount > 1) throw new Error(`Refused flag: ${arg}`);
    }
    if (arg === "-c" || arg === "--config" || arg.startsWith("--config=")) {
      const pair = arg.startsWith("--config=") ? arg.slice(9) : args[++i];
      if (!pair || !allowed.has(pair)) throw new Error(`Refused flag: ${arg}`);
      if (pair.startsWith("sandbox_mode=") && ++sandboxCount > 1) throw new Error(`Refused flag: ${arg}`);
    }
  }
}
export function buildCodexArgs(
  profile: CodexArgsProfile,
  input: {
    model: string;
    sandbox?: string;
    start: "worker" | "chat" | "judge";
    resume?: boolean;
    cd?: string;
    addDirs?: string[];
    outputSchemaPath?: string;
    extraArgs?: string[];
  },
): string[] {
  if (input.sandbox === undefined) throw new Error("sandbox_required");
  if (input.sandbox !== "workspace-write" && input.sandbox !== "read-only")
    throw new Error("Refused sandbox.");
  if (!/^[a-z][a-z0-9.-]{0,63}$/.test(input.model)) throw new Error("Refused model name.");
  const sandbox =
    input.start === "judge"
      ? profile.sandbox.readOnly
      : input.start === "chat"
        ? profile.sandbox.chat
        : input.sandbox;
  const args = input.resume ? [...profile.resume, "--json"] : [...profile.run];
  args.push("--ignore-user-config", "--ignore-rules", "--skip-git-repo-check");
  if (input.resume) args.push("-c", `sandbox_mode=${sandbox}`);
  else args.push("--ephemeral", profile.sandboxFlag, sandbox);
  args.push(profile.modelFlag, input.model);
  if (!input.resume) {
    if (input.cd !== undefined) args.push("-C", input.cd);
    for (const dir of input.addDirs ?? []) args.push("--add-dir", dir);
    if (input.start === "worker") {
      for (const [key, value] of Object.entries(profile.memoryOff?.settings ?? {}))
        args.push("-c", `${key}=${value}`);
      for (const pair of [...profile.worker.hooks, ...profile.worker.scoped]) args.push("-c", pair);
    }
    if (input.outputSchemaPath !== undefined) args.push("--output-schema", input.outputSchemaPath);
  }
  args.push(...(input.extraArgs ?? []));
  assertSafeCodexArgs(profile, args);
  return args;
}
