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
  locks: string[];
  approvalLock: string;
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
  approvalLock: "approval_policy=never",
  locks: [
    "features.apps=false",
    "features.browser_use=false",
    "features.computer_use=false",
    "features.image_generation=false",
    "features.multi_agent=false",
    "features.plugins=false",
    "features.view_image=false",
    "features.shell_snapshot=false",
    "agents.enabled=false",
    "web_search=disabled",
    "sandbox_workspace_write.exclude_slash_tmp=true",
  ],
};
export function assertSafeCodexArgs(profile: CodexArgsProfile, args: readonly string[]): void {
  if (args.some((arg) => arg.includes("danger-full-access")))
    throw new Error("Refused flag: danger-full-access");
  const resume = args[0] === "exec" && args[1] === "resume";
  if (args[0] !== "exec") throw new Error(`Refused flag: ${args[0] ?? ""}`);
  const allowed = new Set([
    "sandbox_mode=workspace-write",
    "sandbox_mode=read-only",
    ...Object.entries(profile.memoryOff?.settings ?? {}).map(([key, value]) => `${key}=${value}`),
    ...profile.worker.hooks,
    ...profile.worker.scoped,
    ...profile.locks,
    ...(profile.canAnswerApprovals ? [] : [profile.approvalLock]),
  ]);
  const seen = new Set<string>();
  let sandboxCount = 0;
  for (let i = resume ? 2 : 1; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (
      ["--json", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--ephemeral"].includes(
        arg,
      )
    ) {
      if (seen.has(arg)) throw new Error(`Refused flag: ${arg}`);
      seen.add(arg);
      continue;
    }
    if (!["-s", "-m", "-C", "--add-dir", "--output-schema", "-c"].includes(arg))
      throw new Error(`Refused flag: ${arg}`);
    const value = args[++i];
    if (!value || value.startsWith("-")) throw new Error(`Refused flag: ${arg}`);
    if (arg !== "-c" && arg !== "--add-dir") {
      if (seen.has(arg)) throw new Error(`Refused flag: ${arg}`);
      seen.add(arg);
    }
    if (arg === "-s" && (!["workspace-write", "read-only"].includes(value) || ++sandboxCount > 1))
      throw new Error(`Refused flag: ${arg}`);
    if (arg === "-m" && !/^[a-z][a-z0-9.-]{0,63}$/.test(value)) throw new Error(`Refused flag: ${arg}`);
    if (arg === "-c") {
      if (value.includes("network_access") || !allowed.has(value) || seen.has(value))
        throw new Error(`Refused flag: ${arg}`);
      seen.add(value);
      if (value.startsWith("sandbox_mode=") && ++sandboxCount > 1) throw new Error(`Refused flag: ${arg}`);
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
  for (const pair of [...profile.locks, ...(profile.canAnswerApprovals ? [] : [profile.approvalLock])])
    args.push("-c", pair);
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
