import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Requirement, Value } from "@flowdriven/sdk";
import { AGENT_CATALOG, type CatalogEntry } from "../agents/catalog.ts";
import { detect, signInStatus } from "../agents/registry.ts";
import { claudeMemoryGap } from "../claude/args.ts";
import { startChild } from "../claude/child.ts";
import { decide } from "../claude/decide.ts";
import { childEnv } from "../claude/env.ts";
import { isInside, resolveDeep } from "../claude/paths.ts";
import { buildPolicy, isProjectRef, type Policy } from "../claude/policy.ts";
import {
  buildPrompt,
  JUDGE_SCHEMA,
  judgePrompt,
  outputSchema,
  readOutputs,
  readVerdict,
} from "../claude/prompt.ts";
import { protectedPath } from "../claude/protected.ts";
import { LineReader, parseEvent } from "../claude/stream.ts";
import { visible } from "../claude/text.ts";
import { digestCall, type GrantBook } from "../connectors/grants.ts";
import { deletedFilesBlock, fileStamp } from "../exec/deleted-files.ts";
import type { AgentAdapter, CallInfo, HeldCall, StepRequest, StepResult } from "../harness.ts";
import { routeAll } from "../router/route.ts";
import type { recordRuleUse } from "../rules/standing.ts";
import type { RuleRow } from "../storage.ts";
import { assertSafeCodexArgs, buildCodexArgs, CODEX_PROFILE, type CodexArgsProfile } from "./args.ts";
import { FolderRecordLimit, recordFolders, unreportedPath } from "./folder-record.ts";
import { codexFailure, codexItem, codexUsage, isRecord } from "./stream.ts";

export function codexCapability(profile: CodexArgsProfile) {
  const enforced = profile.canAnswerApprovals === true;
  return {
    tier: enforced ? ("enforced" as const) : ("folder_limited" as const),
    accountTools: enforced,
    memoryGap: claudeMemoryGap(profile.memoryOff),
  };
}

type SpawnOptions = Omit<Parameters<typeof startChild>[2], "env" | "approvalPipe" | "finishGroupOnClose"> & {
  env: Record<string, string | undefined>;
  profile?: CodexArgsProfile;
};

export function spawnCodex(path: string, argv: readonly string[], options: SpawnOptions) {
  const profile = options.profile ?? CODEX_PROFILE;
  assertSafeCodexArgs(profile, argv);
  const sandbox = argv.filter(
    (arg, i) => argv[i - 1] === profile.sandboxFlag || arg.startsWith("sandbox_mode="),
  );
  if (
    sandbox.length !== 1 ||
    !["workspace-write", "read-only"].includes(sandbox[0]?.replace(/^sandbox_mode=/, "") ?? "")
  )
    throw new Error("sandbox_required");
  return startChild(path, argv, {
    ...options,
    env: childEnv(options.env),
    approvalPipe: profile.canAnswerApprovals,
    finishGroupOnClose: true,
  });
}

type PolicyInput = Pick<
  Parameters<typeof buildPolicy>[0],
  "flowId" | "hash" | "touches" | "onItsOwn" | "grantedFolders"
> &
  Pick<Policy, "source" | "earlierNo" | "startedAt"> & { flowRequirements?: Requirement[] };
type Options = Pick<SpawnOptions, "graceMs" | "killGroup" | "profile"> & {
  codexPath: () => string | undefined;
  env: () => Record<string, string | undefined>;
  controlRoot: string;
  audit: (kind: string, runId: string, detail: Value) => void;
  catalog?: CatalogEntry;
  connectors?: Parameters<typeof buildPolicy>[0]["connectors"];
  policyFor?: (runId: string) => PolicyInput;
  books?: { grants?: GrantBook; rules?: () => RuleRow[] };
  recordRule?: (input: Parameters<typeof recordRuleUse>[1]) => void;
  allowed?: () => string | undefined;
  nowMs?: () => number;
};
type Result = Pick<StepResult, "exit" | "text" | "hold" | "block" | "cause" | "call"> & {
  structured?: unknown;
};

type ToolCall = {
  id: string;
  tool: string;
  input: Record<string, Value>;
  changeKind?: string;
  rawCommand?: string;
};

function unwrapCommand(command: string): string {
  const match = /^\/bin\/(?:zsh|bash|sh) -lc (?:'([^']*)'|"([^"$`\\]*)"|([a-zA-Z0-9_./-]+))(?![\s\S])/.exec(
    command,
  );
  return match ? (match[1] ?? match[2] ?? match[3] ?? command) : command;
}

function toolCalls(item: NonNullable<ReturnType<typeof codexItem>>): ToolCall[] | undefined {
  if (item.type === "command_execution" && typeof item.command === "string")
    return [
      {
        id: item.id,
        tool: "Bash",
        input: { command: unwrapCommand(item.command) },
        rawCommand: item.command,
      },
    ];
  if (item.type === "file_change" && Array.isArray(item.changes) && item.changes.length) {
    const calls: ToolCall[] = [];
    for (const change of item.changes as unknown[]) {
      if (
        !isRecord(change) ||
        Object.keys(change).some((key) => key !== "path" && key !== "kind") ||
        typeof change.path !== "string" ||
        (change.kind !== "add" && change.kind !== "update" && change.kind !== "delete")
      )
        return undefined;
      calls.push({
        id: item.id,
        tool: "Write",
        input: { file_path: change.path, content: "" },
        changeKind: change.kind,
      });
    }
    return calls;
  }
  // Only the synthetic approval channel uses MCP calls; stream items always stop the step.
  if (
    item.type === "mcp_tool_call" &&
    typeof item.server === "string" &&
    typeof item.tool === "string" &&
    isRecord(item.arguments)
  )
    return [
      {
        id: item.id,
        tool: `mcp__${item.server}__${item.tool}`,
        input: item.arguments as Record<string, Value>,
      },
    ];
  return undefined;
}

function sameCalls(a: ToolCall[], b: ToolCall[]) {
  return (
    a.length === b.length &&
    a.every((tool, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        tool.changeKind === other.changeKind &&
        tool.rawCommand === other.rawCommand &&
        digestCall(tool.tool, tool.input) === digestCall(other.tool, other.input)
      );
    })
  );
}

function json(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
function defaultCatalog() {
  const entry = AGENT_CATALOG.find((item) => item.id === "codex");
  if (!entry) throw new Error("Codex catalog entry missing.");
  return entry;
}

export function createCodexAdapter(
  options: Options,
): AgentAdapter & { capabilities: () => ReturnType<typeof codexCapability> } {
  const profile = options.profile ?? CODEX_PROFILE;
  const capability = codexCapability(profile);
  const catalog = options.catalog ?? defaultCatalog();
  const nowMs = options.nowMs ?? Date.now;
  const active = new Set<() => void>();
  let stopped = false;
  const defaultModel =
    Object.values(catalog.models)
      .flat()
      .find((model) => model.isDefault)?.id ?? "";
  const detectOptions = () => ({
    cwd: options.controlRoot,
    env: options.env(),
    explicit: options.codexPath(),
    extraDirs: [],
  });

  async function run(input: {
    id: string;
    mode: "worker" | "judge" | "chat";
    model: string;
    signal: AbortSignal;
    onStart?: (pid: number) => void;
    timeout: number;
    setup: (cwd: string) => { prompt: string; policy?: Policy; schema?: object; neverFolders?: string[] };
    onEvent?: StepRequest["onEvent"];
    onOutside?: () => void;
    madeFiles?: Map<string, string>;
    onDeleted?: StepRequest["onDeleted"];
    recordRule?: (ruleId: string, tool: string) => void;
  }): Promise<Result> {
    if (stopped || input.signal.aborted) return { exit: "interrupted", text: "" };
    const blocked = options.allowed?.();
    if (blocked) return { exit: "failed", text: "", block: blocked };
    const path = options.codexPath();
    if (!path) return { exit: "failed", text: "", block: "Codex is not set up." };
    let dir: string | undefined;
    try {
      mkdirSync(options.controlRoot, { recursive: true, mode: 0o700 });
      dir = mkdtempSync(join(options.controlRoot, "codex-"));
      const { prompt, policy, schema, neverFolders = [] } = input.setup(dir);
      const writable = policy?.folders.filter((folder) => folder.write).map((folder) => folder.path) ?? [];
      const sandbox =
        input.mode === "judge" || (input.mode === "worker" && policy?.folders.length && !writable.length)
          ? profile.sandbox.readOnly
          : input.mode === "chat"
            ? profile.sandbox.chat
            : profile.sandbox.workspaceWrite;
      const schemaPath = schema ? join(dir, "schema.json") : undefined;
      if (schemaPath) writeFileSync(schemaPath, JSON.stringify(schema), { mode: 0o600 });
      const cwd = writable[0] ?? policy?.cwd ?? dir;
      if (policy) policy.cwd = cwd;
      const argv = buildCodexArgs(profile, {
        model: input.model,
        sandbox,
        start: input.mode,
        cd: cwd,
        addDirs: writable.filter((folder) => folder !== cwd),
        outputSchemaPath: schemaPath,
      });
      const asked = {
        sandbox,
        model: input.model,
        approvalPolicy: profile.canAnswerApprovals ? "on-request" : "never",
        tier: capability.tier,
      };
      const tempDir = join(dir, "tmp");
      mkdirSync(tempDir, { mode: 0o700 });
      let before: ReturnType<typeof recordFolders> | undefined;
      if (writable.length) {
        try {
          before = recordFolders(writable);
          for (const [path, stamp] of input.madeFiles ?? [])
            if (fileStamp(path) !== stamp) input.madeFiles?.delete(path);
        } catch (error) {
          if (error instanceof FolderRecordLimit) throw error;
          return {
            exit: "failed",
            text: "",
            block: "FlowDriven could not check a writable folder before starting Codex.",
          };
        }
      }
      const child = spawnCodex(path, argv, {
        ...options,
        profile,
        cwd,
        env: { ...options.env(), TMPDIR: tempDir },
      });
      const started = nowMs();
      const call: CallInfo = { models: [], turns: 1, wallMs: 0, limits: [] };
      const reader = new LineReader();
      const connectorState = { calls: 0, granted: (_grant: string) => false };
      const approved = new Map<string, { tools: ToolCall[]; decisions: ReturnType<typeof check>[] }>();
      const startedItems = new Map<string, { tools: ToolCall[]; decisions: ReturnType<typeof check>[] }>();
      const completedItems = new Set<string>();
      const auditedCommands = new Set<string>();
      const answered = new Set<string>();
      const reportedFiles = new Map<string, "add" | "other">();
      const reportedDeletes = new Set<string>();
      const ruledCommands = new Set<string>();
      let ranRuledCommand = false;
      let result: Result | undefined;
      let proved = false;
      let draining = false;
      let held: HeldCall | undefined;
      let text = "";
      const failProof = () => {
        options.audit("limits_not_applied", input.id, { asked, reported: {} });
        result = {
          exit: "failed",
          text: "",
          block: "Codex did not apply the limits FlowDriven asked for.",
          cause: { code: "limits_not_applied", params: { agent: "Codex" } },
        };
        child.kill();
      };
      const denied = (tool: string, reason: string) => {
        options.audit("tool_denied", input.id, { tool, reason });
      };
      const stopForTool = (tool: string) => {
        if (result) return;
        denied(tool, "A tool call was outside the step's limits.");
        result = { exit: "failed", text: "", block: "Codex tried a tool outside the step's limits." };
        child.kill();
      };
      const check = (tool: ToolCall) => {
        if (!policy) return undefined;
        let filePath: string | undefined;
        if (tool.tool === "Write") {
          const target = tool.input.file_path;
          const resolved = typeof target === "string" ? resolveDeep(target) : undefined;
          if (resolved === undefined || !writable.some((folder) => isInside(folder, resolved)))
            return undefined;
          filePath = resolved;
        }
        const decision = decide(
          policy,
          {
            hook_event_name: "PreToolUse",
            session_id: policy.sessionId,
            tool_name: tool.tool,
            tool_use_id: tool.id,
            tool_input: tool.input,
          },
          undefined,
          connectorState,
          { grants: options.books?.grants, rules: options.books?.rules?.() },
        );
        return { ...decision, filePath };
      };
      const folderOf = (path: string) => {
        const folder =
          writable.filter((root) => isInside(root, path)).sort((a, b) => b.length - a.length)[0] ?? path;
        const place = policy?.touches?.find(
          (touch) => touch.place?.kind === "folder" && touch.place.value === folder,
        )?.place;
        return { folder, label: place?.label || folder };
      };
      const deletedName = (path: string) => {
        const { folder, label } = folderOf(path);
        return visible(`${label}/${relative(folder, path)}`, 4096);
      };
      // A change the person makes while this try is running cannot be seen here.
      const wasOldFile = (path: string) =>
        before?.get(path)?.directory === false && !input.madeFiles?.has(path);
      const handle = (line: string) => {
        const late = result !== undefined;
        if (late && (!draining || !proved)) return;
        const event = parseEvent(line);
        if (
          late &&
          ((event?.type !== "item.started" && event?.type !== "item.completed") ||
            codexItem(event.item)?.type !== "file_change")
        )
          return;
        if (!proved) {
          if (event?.type !== "thread.started" || typeof event.thread_id !== "string") failProof();
          else {
            proved = true;
            options.audit("limits_applied", input.id, { by: "construction", sandbox, model: input.model });
          }
          return;
        }
        if (!event || event.type === "thread.started") {
          failProof();
          return;
        }
        if (event.type === "turn.started") return;
        if (event.type === "error" || event.type === "turn.failed") {
          const exit = codexFailure(event);
          if (exit === "quota") call.limits.push({ status: "rejected", windows: {} });
          result = { exit, text: "" };
          child.approvals?.end();
          return;
        }
        if (event.type === "turn.completed") {
          call.models = codexUsage(event.usage, input.model);
          result = { exit: "ok", text, ...(schema ? { structured: json(text) } : {}) };
          child.approvals?.end();
          return;
        }
        const item = codexItem(event.item);
        if (event.type === "approval_request") {
          if (!item || !child.approvals || typeof event.id !== "string" || input.mode !== "worker")
            return stopForTool("unknown");
          if (item.type === "web_search") {
            input.onOutside?.();
            return stopForTool("web_search");
          }
          if (!["command_execution", "file_change", "mcp_tool_call"].includes(item.type))
            return stopForTool("unknown");
          const tools = toolCalls(item);
          const decisions = tools?.map(check);
          const deletesOldFile = tools?.some(
            (tool, index) =>
              tool.changeKind === "delete" && before?.has(decisions?.[index]?.filePath ?? "") === true,
          );
          const allowed =
            !!tools &&
            !!decisions &&
            decisions.every((checked) => checked?.allow) &&
            !deletesOldFile &&
            !held &&
            !answered.has(event.id) &&
            !approved.has(item.id) &&
            !startedItems.has(item.id) &&
            !completedItems.has(item.id);
          if (allowed) {
            for (const checked of decisions) {
              if (!checked?.allow) continue;
              if (checked.ruleId) input.recordRule?.(checked.ruleId, checked.tool);
              if (checked.grant)
                options.books?.grants?.useGrant(checked.grant, new Date(nowMs()).toISOString());
              if (checked.tool.startsWith("mcp__")) connectorState.calls++;
            }
            approved.set(item.id, { tools, decisions });
          } else {
            const waiting = decisions?.find((checked) => checked && !checked.allow && checked.held);
            if (waiting && !waiting.allow && waiting.held && !held) {
              held = waiting.held;
              options.audit("tool_held", input.id, { tool: waiting.tool });
            } else
              denied(
                tools?.[0]?.tool ?? item.type,
                deletesOldFile
                  ? "Codex asked to delete a file that was there before this step."
                  : "FlowDriven refused this call.",
              );
          }
          answered.add(event.id);
          child.approvals.write(
            `${JSON.stringify({ type: "approval_answer", id: event.id, decision: allowed ? "approved" : "denied" })}\n`,
          );
          return;
        }
        if (event.type !== "item.started" && event.type !== "item.updated" && event.type !== "item.completed")
          return failProof();
        if (!item) return stopForTool("unknown");
        if (item.type === "web_search" || item.type === "mcp_tool_call") {
          input.onOutside?.();
          return stopForTool(item.type);
        }
        if (["reasoning", "todo_list", "error"].includes(item.type)) return;
        if (item.type === "agent_message") {
          if (event.type === "item.completed" && typeof item.text === "string") text = item.text;
          return;
        }
        if (item.type !== "command_execution" && item.type !== "file_change") return stopForTool("unknown");
        if (
          item.type === "command_execution" &&
          event.type !== "item.updated" &&
          !auditedCommands.has(item.id)
        ) {
          auditedCommands.add(item.id);
          if (typeof item.command === "string")
            options.audit("command_run", input.id, { command: visible(unwrapCommand(item.command), 300) });
        }
        const toolName = item.type === "command_execution" ? "Bash" : "Write";
        if (input.mode !== "worker") return stopForTool(toolName);
        if (event.type === "item.updated") return;
        const tools = toolCalls(item);
        if (!tools || completedItems.has(item.id)) return stopForTool(toolName);
        if (
          event.type === "item.completed" &&
          tools.some(
            (tool) =>
              tool.changeKind === "update" &&
              typeof tool.input.file_path === "string" &&
              !existsSync(tool.input.file_path),
          )
        )
          return stopForTool(toolName);
        const started = startedItems.get(item.id);
        let decisions: ReturnType<typeof check>[];
        if (started) {
          if (event.type !== "item.completed" || !sameCalls(started.tools, tools))
            return stopForTool(toolName);
          decisions = started.decisions;
        } else if (profile.canAnswerApprovals) {
          const approval = approved.get(item.id);
          if (!approval || !sameCalls(approval.tools, tools)) return stopForTool(toolName);
          approved.delete(item.id);
          decisions = approval.decisions;
        } else {
          decisions = tools.map(check);
          if (decisions.some((checked) => !checked?.allow || checked.grant)) return stopForTool(toolName);
          if (!late)
            for (const checked of decisions)
              if (checked?.allow && checked.ruleId) input.recordRule?.(checked.ruleId, checked.tool);
        }
        for (const [index, decision] of decisions.entries()) {
          if (!decision?.allow) continue;
          const path = decision.filePath;
          const kind = tools[index]?.changeKind;
          if (path !== undefined && (!late || kind === "delete")) {
            if (kind === "add" || !reportedFiles.has(path))
              reportedFiles.set(path, kind === "add" ? "add" : "other");
            if (kind === "delete" && wasOldFile(path)) {
              reportedDeletes.add(path);
              input.onDeleted?.({ path, name: deletedName(path) });
            }
            if (
              kind !== "delete" &&
              event.type === "item.completed" &&
              item.status === "completed" &&
              (input.madeFiles?.has(path) || (kind === "add" && !before?.has(path)))
            ) {
              const stamp = fileStamp(path);
              if (stamp) input.madeFiles?.set(path, stamp);
            }
          }
          if (!late && decision.tool === "Bash" && decision.by === "rule") ruledCommands.add(item.id);
        }
        if (event.type === "item.started") {
          startedItems.set(item.id, { tools, decisions });
          return;
        }
        startedItems.delete(item.id);
        completedItems.add(item.id);
        if (late) return;
        if (
          ruledCommands.has(item.id) &&
          (item.status === "completed" || item.status === "failed") &&
          typeof item.exit_code === "number"
        )
          ranRuledCommand = true;
        const ok = item.status === "completed" && (item.type !== "command_execution" || item.exit_code === 0);
        for (const tool of tools)
          input.onEvent?.({
            tool: tool.tool,
            input: tool.input,
            resultDigest: digestCall(tool.tool, ok),
            ...(ok ? {} : { error: "Tool failed." }),
          });
      };
      const abort = () => {
        draining = true;
        result = { exit: "interrupted", text: "" };
        child.approvals?.end();
        child.stop();
      };
      active.add(abort);
      input.signal.addEventListener("abort", abort, { once: true });
      const timeout = setTimeout(() => {
        if (!proved) failProof();
        else {
          draining = true;
          result = { exit: "failed", text: "" };
          child.stop();
        }
      }, input.timeout);
      try {
        child.stdout.on("data", (chunk: Buffer) => {
          const { lines, overflow } = reader.push(chunk);
          if (overflow) {
            if (!proved) failProof();
            else {
              result = { exit: "failed", text: "", block: "Codex sent an oversized event." };
              child.kill();
            }
            return;
          }
          try {
            for (const line of lines) if (line.trim()) handle(line);
          } catch {
            result = { exit: "failed", text: "", block: "FlowDriven could not check a Codex event." };
            child.kill();
          }
        });
        if (child.pid !== undefined) input.onStart?.(child.pid);
        if (input.signal.aborted) abort();
        child.send(prompt);
        const { code } = await child.done;
        if (reader.rest().trim()) handle(reader.rest());
        if (!proved && !result) failProof();
        call.wallMs = Math.max(0, nowMs() - started);
        if (before) {
          const after = recordFolders(writable, true);
          const changed = unreportedPath(
            before,
            after,
            reportedFiles,
            ranRuledCommand
              ? (path) => !protectedPath(path) && !neverFolders.some((folder) => isInside(folder, path))
              : undefined,
          );
          if (changed !== undefined)
            return {
              exit: "failed",
              text: "",
              block: `Something in ${visible(folderOf(changed).label, 4096)} changed that Codex did not report. The step was stopped.`,
              call,
            };
          // Codex may delete a file and write it again, so only what is gone at the end counts.
          const gone = [...reportedDeletes]
            .filter((path) => wasOldFile(path) && (!after.has(path) || after.get(path)?.directory === true))
            .map(deletedName);
          if (gone.length) {
            return {
              exit: "failed",
              text: "",
              block: deletedFilesBlock(gone),
              call,
            };
          }
        }
        if (held && !result?.block && result?.exit !== "interrupted")
          return { exit: "failed", text: "", hold: held, call };
        if (result?.exit === "ok" && code !== 0) return { exit: "failed", text: "", call };
        return { ...(result ?? { exit: "failed", text: "" }), call };
      } catch (error) {
        child.kill();
        await child.done;
        throw error;
      } finally {
        clearTimeout(timeout);
        active.delete(abort);
        input.signal.removeEventListener("abort", abort);
      }
    } catch (error) {
      return {
        exit: "failed",
        text: "",
        block:
          error instanceof FolderRecordLimit
            ? error.message
            : "FlowDriven could not run Codex with the requested limits.",
        ...(error instanceof Error && error.message === "Codex cannot limit this step."
          ? { cause: { code: "agent_cannot_be_limited" as const, params: { agent: "Codex" } } }
          : {}),
      };
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    id: catalog.id,
    name: catalog.name,
    maker: catalog.maker,
    catalog,
    capabilities: () => capability,
    detect: () => detect(catalog, detectOptions()),
    async signInStatus() {
      const path = options.codexPath();
      if (!path) return { state: "not_installed", billing: "unknown" };
      return signInStatus(catalog, path, detectOptions());
    },
    stop() {
      stopped = true;
      for (const abort of active) abort();
    },
    async runStep(req) {
      let outside = false;
      const result = await run({
        id: req.runId,
        mode: "worker",
        model: req.model ?? defaultModel,
        signal: req.signal,
        onStart: req.onStart,
        timeout: req.maxDurationMs,
        onEvent: req.onEvent,
        onOutside: () => {
          outside = true;
          req.onOutside?.();
        },
        madeFiles: req.madeFiles,
        onDeleted: req.onDeleted,
        recordRule: (ruleId, tool) =>
          options.recordRule?.({
            ruleId,
            tool,
            runId: req.runId,
            stepId: req.stepId,
            itemKey: req.itemKey,
            title: req.title,
            at: new Date(nowMs()).toISOString(),
          }),
        setup(cwd) {
          if (
            !profile.canAnswerApprovals &&
            (req.kind === "skill" ||
              req.requirements.some(
                (requirement) => !["path", "cli_tool", "harness"].includes(requirement.type),
              ))
          )
            throw new Error("Codex cannot limit this step.");
          if (!profile.canAnswerApprovals && req.takesOutside)
            throw new Error("Codex cannot limit this step.");
          const meta = options.policyFor?.(req.runId);
          const covers = new Set(
            req.requirements.flatMap((requirement) => {
              if (requirement.type === "mcp_server")
                return (requirement.tools ?? []).map((tool) => `${requirement.id}.${tool}`);
              if (requirement.type === "cli_tool") return requirement.commands ?? [];
              return [];
            }),
          );
          const touches = meta?.touches?.flatMap((touch) => {
            const inStep = touch.covers.filter((cover) => covers.has(cover));
            const folderInStep =
              touch.place?.kind === "folder" &&
              req.requirements.some(
                (requirement) => requirement.type === "path" && requirement.id === touch.place?.value,
              );
            return inStep.length || folderInStep ? [{ ...touch, covers: inStep }] : [];
          });
          const policy = buildPolicy({
            ...meta,
            touches,
            kind: "worker",
            project: req.project,
            requirements: req.requirements,
            routes: routeAll(req.requirements, {
              hooks: true,
              chrome: false,
              connectors: options.connectors,
            }),
            connectors: options.connectors,
            controlRoot: options.controlRoot,
            controlCwd: cwd,
            sessionId: req.runId,
            schema: false,
            itemKey: req.itemKey,
            takesOutside: req.takesOutside,
            home: options.env().HOME,
          });
          Object.assign(policy, {
            runId: req.runId,
            stepId: req.stepId,
            itemKey: req.itemKey,
            rejectedCalls: req.rejectedCalls,
            source: meta?.source,
            earlierNo: meta?.earlierNo,
            startedAt: meta?.startedAt,
          });
          policy.cwd = policy.folders.find((folder) => folder.write)?.path ?? policy.cwd;
          const rules = options.books?.rules?.();
          const ruledWriteFolders: string[] = [];
          for (const touch of policy.touches ?? []) {
            const write = touch.effect === "local_write";
            if (!write && (touch.effect !== "run_command" || profile.canAnswerApprovals)) continue;
            const place = touch.place;
            const ruleFor = (touches: typeof policy.touches) => {
              if (!place) return undefined;
              const result = decide(
                { ...policy, touches },
                {
                  hook_event_name: "PreToolUse",
                  session_id: policy.sessionId,
                  tool_name: write ? "Write" : "Bash",
                  tool_use_id: touch.touchId,
                  tool_input: write
                    ? { file_path: join(place.value, "flowdriven-check"), content: "" }
                    : { command: place.value.replace(/ \*$/, "") },
                },
                undefined,
                undefined,
                { rules },
              );
              return result.allow && result.by === "rule" ? result.ruleId : undefined;
            };
            // One touch governs a place that several touches share, so each is also asked for its own rule.
            const own = ruleFor(policy.touches) && ruleFor([touch]);
            const ruled = rules?.some((rule) => rule.id === own && rule.touchId === touch.touchId);
            if (!ruled && !profile.canAnswerApprovals) throw new Error("Codex cannot limit this step.");
            if (ruled && write && place?.kind === "folder") ruledWriteFolders.push(place.value);
          }
          if (
            policy.folders.some(
              (folder) => folder.write && !ruledWriteFolders.some((place) => isInside(place, folder.path)),
            )
          )
            throw new Error("Codex cannot limit this step.");
          const neverFolders = (meta?.touches ?? []).flatMap((touch) => {
            if (touch.rule !== "not_allowed" || touch.place?.kind !== "folder") return [];
            const compiled = policy.touches?.find((item) => item.touchId === touch.id)?.place;
            if (compiled?.kind === "folder") return [compiled.value];
            // A ruled command can reach a never-touch subfolder even if the step did not select it.
            const id = touch.place.value;
            const requirement = meta?.flowRequirements?.find(
              (item) => item.type === "path" && item.id === id,
            );
            if (requirement?.type !== "path") return [];
            const folder =
              meta?.grantedFolders && Object.hasOwn(meta.grantedFolders, id)
                ? meta.grantedFolders[id]?.path
                : isProjectRef(requirement.ref)
                  ? join(policy.projectRoot ?? req.project, requirement.ref ?? ".")
                  : undefined;
            if (folder === undefined) return [];
            const resolved = resolveDeep(folder);
            return resolved && resolved !== folder ? [folder, resolved] : [folder];
          });
          const prompt = buildPrompt({
            instructions: req.instructions,
            outputs: req.outputs,
            cwd: policy.folders.length ? policy.cwd : undefined,
            folders: policy.folders,
            commands: policy.commands && { patterns: policy.commands.patterns, cwd: policy.cwd },
            approved: req.approvedCalls?.filter((item) => item.outsideFlow),
            notes: req.notes,
            lastFailure: req.lastFailure,
            anotherWay: req.anotherWay,
          }).replace("call the StructuredOutput tool once", "return the requested JSON");
          const workerPrompt = req.outputs.some((output) => output.type === "json")
            ? `${prompt}\nFor each json output, return JSON text as a string.`
            : prompt;
          return {
            prompt: policy.folders.some((folder) => folder.write)
              ? `${workerPrompt}\nNever delete a file. To replace one, write it again under the same name.`
              : workerPrompt,
            policy,
            neverFolders,
            schema: outputSchema(req.outputs.map((output) => ({ ...output, type: "text" }))),
          };
        },
      });
      if (result.exit !== "ok" || !req.outputs.length)
        return { ...result, outputs: {}, ...(outside ? { outside: true } : {}) };
      const structured = result.structured;
      const values = isRecord(structured) && isRecord(structured.outputs) ? structured.outputs : undefined;
      const decoded = values &&
        isRecord(structured) && {
          ...structured,
          outputs: Object.fromEntries(
            Object.entries(values).map(([id, value]) => [
              id,
              req.outputs.some((output) => output.id === id && output.type === "json")
                ? typeof value === "string"
                  ? json(value)
                  : undefined
                : value,
            ]),
          ),
        };
      const parsed = readOutputs(decoded, req.outputs);
      return parsed
        ? { ...result, text: parsed.report, outputs: parsed.outputs, ...(outside ? { outside: true } : {}) }
        : { ...result, exit: "failed", outputs: {}, ...(outside ? { outside: true } : {}) };
    },
    async chat(req) {
      if (!catalog.toolFreeChat || req.canCall?.() === false)
        return { exit: "failed", text: "", noCall: true };
      return run({
        id: req.chatId,
        mode: "chat",
        model: req.model,
        signal: req.signal,
        onStart: req.onStart,
        timeout: 120000,
        setup: () => ({ prompt: req.prompt, schema: req.schema }),
      });
    },
    async judge(req) {
      const result = await run({
        id: req.runId,
        mode: "judge",
        model: req.model ?? defaultModel,
        signal: req.signal,
        onStart: req.onStart,
        timeout: 120000,
        setup: () => ({
          schema: JUDGE_SCHEMA,
          prompt: judgePrompt({
            rubric: req.rubric,
            output: req.output,
            token: randomBytes(8).toString("hex"),
            noTools: true,
          }).replace("with the StructuredOutput tool", "as JSON"),
        }),
      });
      return {
        ...(readVerdict(result.structured) ?? {
          verdict: "failed",
          reasons: "Codex returned no valid verdict.",
          evidence: "",
        }),
        call: result.call,
      };
    },
    async replan() {
      return undefined;
    },
    async probe() {
      return { ok: false, detail: "not supported on Codex" };
    },
  };
}
