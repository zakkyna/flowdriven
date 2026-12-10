import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Value } from "@flowdriven/sdk";
import { AGENT_CATALOG, type CatalogEntry } from "../agents/catalog.ts";
import { detect, signInStatus } from "../agents/registry.ts";
import { claudeMemoryGap } from "../claude/args.ts";
import { startChild } from "../claude/child.ts";
import { decide } from "../claude/decide.ts";
import { childEnv } from "../claude/env.ts";
import { isInside, resolveDeep } from "../claude/paths.ts";
import { buildPolicy, type Policy } from "../claude/policy.ts";
import {
  buildPrompt,
  JUDGE_SCHEMA,
  judgePrompt,
  outputSchema,
  readOutputs,
  readVerdict,
} from "../claude/prompt.ts";
import { LineReader, parseEvent, type StreamEvent } from "../claude/stream.ts";
import { digestCall, type GrantBook } from "../connectors/grants.ts";
import type { AgentAdapter, CallInfo, HeldCall, StepRequest, StepResult } from "../harness.ts";
import { routeAll } from "../router/route.ts";
import type { recordRuleUse } from "../rules/standing.ts";
import type { RuleRow } from "../storage.ts";
import { assertSafeCodexArgs, buildCodexArgs, CODEX_PROFILE, type CodexArgsProfile } from "./args.ts";

export function codexCapability(profile: CodexArgsProfile) {
  const enforced = profile.canAnswerApprovals === true;
  return {
    tier: enforced ? ("enforced" as const) : ("folder_limited" as const),
    accountTools: enforced,
    memoryGap: claudeMemoryGap(profile.memoryOff),
  };
}

type Proof = { sandbox: string; model: string; approvalPolicy: string; tier: string };
export function verifyCodexStart(event: StreamEvent | undefined, asked: Proof): boolean {
  return (
    event?.type === "configured" &&
    event.sandbox === asked.sandbox &&
    event.model === asked.model &&
    event.approvalPolicy === asked.approvalPolicy &&
    event.tier === asked.tier &&
    Array.isArray(event.mcpServers) &&
    event.mcpServers.length === 0
  );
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
  Pick<Policy, "source" | "earlierNo" | "startedAt">;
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

function record(value: unknown): value is Record<string, Value> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function toolCall(event: StreamEvent) {
  if (typeof event.id !== "string" || !record(event.input)) return undefined;
  const tool = { command: "Bash", file_read: "Read", file_write: "Write" } as const;
  if (event.tool === "command" || event.tool === "file_read" || event.tool === "file_write")
    return { id: event.id, tool: tool[event.tool], input: event.input };
  const { server, tool: name, input } = event.input;
  if (event.tool === "mcp" && typeof server === "string" && typeof name === "string" && record(input))
    return { id: event.id, tool: `mcp__${server}__${name}`, input };
  return undefined;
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
    setup: (cwd: string) => { prompt: string; policy?: Policy; schema?: object };
    onEvent?: StepRequest["onEvent"];
    onOutside?: () => void;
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
      const { prompt, policy, schema } = input.setup(dir);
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
      const pending = new Map<string, NonNullable<ReturnType<typeof toolCall>>>();
      const answered = new Set<string>();
      const matchesApproval = (tool: NonNullable<ReturnType<typeof toolCall>>) => {
        const approval = pending.get(tool.id);
        return (
          approval !== undefined &&
          digestCall(approval.tool, approval.input) === digestCall(tool.tool, tool.input)
        );
      };
      let result: Result | undefined;
      let proved = false;
      let held: HeldCall | undefined;
      let terminal = false;
      let text = "";
      const failProof = (event?: StreamEvent) => {
        const reported = Object.fromEntries(
          (["sandbox", "model", "approvalPolicy", "tier"] as const).flatMap((key) => {
            const value = event?.[key];
            return typeof value === "string" && /^[a-z0-9._-]{1,64}$/.test(value) ? [[key, value]] : [];
          }),
        );
        options.audit("limits_not_applied", input.id, { asked, reported });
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
      const handle = (line: string) => {
        if (terminal || result) return;
        const event = parseEvent(line);
        if (!proved) {
          if (!verifyCodexStart(event, asked)) failProof(event);
          else proved = true;
          return;
        }
        if (!event || event.type === "configured") {
          failProof(event);
          return;
        }
        if (event.type === "approval_request" || event.type === "tool_call") {
          const tool = toolCall(event);
          const approval = event.type === "approval_request";
          const target = tool?.input.file_path;
          const writePath = typeof target === "string" ? resolveDeep(target) : undefined;
          const inScope =
            tool?.tool !== "Write" ||
            (writePath !== undefined && writable.some((folder) => isInside(folder, writePath)));
          const checked =
            tool && policy && inScope && (tool.tool.startsWith("mcp__") ? profile.canAnswerApprovals : true)
              ? decide(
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
                )
              : undefined;
          if (approval && child.approvals && typeof event.id === "string") {
            const allowed = !!checked?.allow && !held && !answered.has(event.id);
            if (allowed && tool && checked?.allow) {
              if (checked.ruleId) input.recordRule?.(checked.ruleId, checked.tool);
              if (checked.grant)
                options.books?.grants?.useGrant(checked.grant, new Date(nowMs()).toISOString());
              if (tool.tool.startsWith("mcp__")) connectorState.calls++;
              pending.set(tool.id, tool);
            } else if (checked && !checked.allow && checked.held && !held) {
              held = checked.held;
              options.audit("tool_held", input.id, { tool: checked.tool });
            } else denied(tool?.tool ?? "unknown", "FlowDriven refused this call.");
            answered.add(event.id);
            child.approvals.write(
              `${JSON.stringify({ type: "approval_answer", id: event.id, decision: allowed ? "approved" : "denied" })}\n`,
            );
          } else if (
            tool &&
            !approval &&
            (profile.canAnswerApprovals ? matchesApproval(tool) : checked?.allow && !checked.grant)
          ) {
            if (!profile.canAnswerApprovals && checked?.allow && checked.ruleId)
              input.recordRule?.(checked.ruleId, checked.tool);
            pending.set(tool.id, tool);
          } else {
            denied(tool?.tool ?? "unknown", "A tool call was outside the step's limits.");
            result = { exit: "failed", text: "", block: "Codex tried a tool outside the step's limits." };
            child.kill();
          }
        } else if (event.type === "tool_result" && typeof event.id === "string") {
          const tool = pending.get(event.id);
          if (tool) {
            pending.delete(event.id);
            if (event.ok === true && tool.tool.startsWith("mcp__")) input.onOutside?.();
            input.onEvent?.({
              tool: tool.tool,
              input: tool.input,
              resultDigest: digestCall(tool.tool, event.ok === true),
              ...(event.ok === true ? {} : { error: "Tool failed." }),
            });
          }
        } else if (event.type === "message" && typeof event.text === "string") {
          text = (text + event.text).slice(0, 8 * 1024 * 1024);
        } else if (event.type === "error" && (event.code === "auth" || event.code === "rate_limit")) {
          const resetsAt = typeof event.resetsAt === "string" ? Date.parse(event.resetsAt) / 1000 : NaN;
          if (event.code === "rate_limit")
            call.limits.push({
              status: "rejected",
              windows: {},
              ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
            });
          result = { exit: event.code === "auth" ? "auth" : "quota", text: "" };
          child.approvals?.end();
        } else if (event.type === "result") {
          text = typeof event.text === "string" ? event.text : text;
          terminal = true;
          result = {
            exit: event.ok === true ? "ok" : "failed",
            text,
            ...(schema ? { structured: json(text) } : {}),
          };
          child.approvals?.end();
        }
      };
      const abort = () => {
        result = { exit: "interrupted", text: "" };
        child.approvals?.end();
        child.stop();
      };
      active.add(abort);
      input.signal.addEventListener("abort", abort, { once: true });
      const timeout = setTimeout(() => {
        if (!proved) failProof();
        else {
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
        block: "FlowDriven could not run Codex with the requested limits.",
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
          if (
            !profile.canAnswerApprovals &&
            (req.takesOutside ||
              policy.touches?.some((touch) => {
                if (touch.effect !== "local_write" && touch.effect !== "run_command") return false;
                if (!touch.place) return true;
                const tool = touch.effect === "local_write" ? "Write" : "Bash";
                const input =
                  tool === "Write"
                    ? { file_path: join(touch.place.value, "flowdriven-check"), content: "" }
                    : { command: touch.place.value };
                const result = decide(
                  policy,
                  {
                    hook_event_name: "PreToolUse",
                    session_id: policy.sessionId,
                    tool_name: tool,
                    tool_use_id: touch.touchId,
                    tool_input: input,
                  },
                  undefined,
                  undefined,
                  { rules: options.books?.rules?.() },
                );
                return (
                  !result.allow ||
                  result.by !== "rule" ||
                  !result.ruleId ||
                  !options.books
                    ?.rules?.()
                    .some((rule) => rule.id === result.ruleId && rule.touchId === touch.touchId)
                );
              }))
          )
            throw new Error("Codex cannot limit this step.");
          const prompt = buildPrompt({
            instructions: req.instructions,
            outputs: req.outputs,
            cwd: policy.folders.length ? policy.cwd : undefined,
            commands: policy.commands && { patterns: policy.commands.patterns, cwd: policy.cwd },
            approved: req.approvedCalls?.filter((item) => item.outsideFlow),
            notes: req.notes,
            lastFailure: req.lastFailure,
            anotherWay: req.anotherWay,
          }).replace("call the StructuredOutput tool once", "return the requested JSON");
          return { prompt, policy, schema: outputSchema(req.outputs) };
        },
      });
      if (result.exit !== "ok" || !req.outputs.length)
        return { ...result, outputs: {}, ...(outside ? { outside: true } : {}) };
      const parsed = readOutputs(result.structured, req.outputs);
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
