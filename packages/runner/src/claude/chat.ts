import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { CallInfo, ChatRequest, ChatResult, RateLimit } from "../harness.ts";
import { buildClaudeChatArgs } from "./args.ts";
import { type Child, startChild } from "./child.ts";
import { childEnv } from "./env.ts";
import {
  checkFirstEvent,
  createTripwire,
  isAuthFailure,
  isRateLimited,
  LIMITS_NOT_APPLIED,
  LineReader,
  MAX_LINE_BYTES,
  MAX_START_HOOK_EVENTS,
  parseEvent,
  parseRateLimit,
  parseResult,
  type ResultInfo,
  startHookEvent,
  tripSentence,
} from "./stream.ts";

export type ChatDeps = {
  claudePath: string;
  env: Record<string, string | undefined>;
  controlRoot: string;
  nowMs?: () => number;
  newSessionId: () => string;
  graceMs?: number;
  killGroup?: (pid: number, signal: NodeJS.Signals) => void;
  exitWaitMs?: number;
  maxLineBytes?: number;
  audit?: (
    kind: string,
    runId: string,
    detail: { chatId: string; messageId: string; attempt: number; why?: string; tool?: string },
  ) => void;
  register?: (stop: (sentence?: string) => void) => () => void;
};

export async function runClaudeChat(input: ChatRequest, deps: ChatDeps): Promise<ChatResult> {
  if (input.signal.aborted) return { exit: "interrupted", text: "", noCall: true };
  const nowMs = deps.nowMs ?? Date.now;
  const sessionId = deps.newSessionId();
  mkdirSync(deps.controlRoot, { recursive: true, mode: 0o700 });
  const cwd = mkdtempSync(join(deps.controlRoot, "chat-"));
  let child: Child | undefined;
  let interrupted = false;
  let aborted = false;
  let forced: ChatResult | undefined;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  let result: ResultInfo | undefined;
  const limits: RateLimit[] = [];
  let startedAt: number | undefined;

  const unregister = deps.register?.(() => {
    interrupted = true;
    child?.kill();
  });
  const onAbort = () => {
    aborted = true;
    child?.stop();
  };

  try {
    const args = buildClaudeChatArgs({
      model: input.model,
      schema: input.schema,
      sessionId,
      settingsPath: '{"disableAllHooks":true}',
    });
    child = startChild(deps.claudePath, args, {
      cwd,
      env: childEnv(deps.env),
      graceMs: deps.graceMs ?? 1000,
      killGroup: deps.killGroup,
    });
    if (child.pid !== undefined) input.onStart?.(child.pid);
    startedAt = nowMs();
    const reader = new LineReader(deps.maxLineBytes ?? MAX_LINE_BYTES);
    const tripwire = createTripwire(new Set(), undefined, true);
    let first = true;
    let startEvents = 0;
    let auth = false;
    let quota = false;

    input.signal.addEventListener("abort", onAbort, { once: true });
    if (input.signal.aborted) onAbort();

    child.stdout.on("data", (chunk: Buffer) => {
      if (forced || interrupted || aborted) return;
      const read = reader.push(chunk);
      if (read.overflow) {
        forced = { exit: "failed", text: "Claude Code sent a line that was too long." };
        child?.kill();
        return;
      }
      for (const line of read.lines) {
        if (forced || interrupted || aborted) break;
        if (line.trim() === "") continue;
        const event = parseEvent(line);
        if (first) {
          const hook = event ? startHookEvent(event) : { is: false as const };
          if (hook.is && !hook.failed && ++startEvents <= MAX_START_HOOK_EVENTS) continue;
          first = false;
          const proof = hook.is
            ? { ok: false as const, why: "hook" }
            : checkFirstEvent(event, {
                tools: [],
                schema: true,
                sessionId,
                started: true,
              });
          if (!proof.ok) {
            try {
              deps.audit?.("limits_not_applied", input.chatId, {
                chatId: input.chatId,
                messageId: input.messageId,
                attempt: input.attempt,
                why: proof.why,
              });
            } catch {}
            forced = { exit: "failed", text: LIMITS_NOT_APPLIED };
            child?.kill();
            break;
          }
          continue;
        }
        if (!event) continue;
        const trip = tripwire.check(event);
        if (trip.tripped) {
          try {
            deps.audit?.("tool_unchecked", input.chatId, {
              chatId: input.chatId,
              messageId: input.messageId,
              attempt: input.attempt,
              tool: trip.tool,
            });
          } catch {}
          forced = { exit: "failed", text: tripSentence(trip.tool) };
          child?.kill();
          break;
        }
        auth ||= isAuthFailure(event);
        quota ||= isRateLimited(event);
        const limit = parseRateLimit(event, nowMs());
        if (limit && limits.length < 20) limits.push(limit);
        if (event.type === "result") {
          result = parseResult(event);
          if (exitTimer === undefined) {
            exitTimer = setTimeout(() => {
              forced = { exit: "failed", text: "Claude Code did not exit after its result." };
              child?.kill();
            }, deps.exitWaitMs ?? 10000);
          }
        }
      }
    });

    child.send(input.prompt);
    const done = await child.done;
    if (child.pid === undefined) return { exit: "failed", text: child.stderrTail(), noCall: true };
    const call: CallInfo | undefined =
      startedAt === undefined
        ? undefined
        : {
            models: result?.usage?.models ?? [],
            turns: result?.usage?.turns ?? 0,
            ...(result?.usage?.costUsd === undefined ? {} : { costUsd: result.usage.costUsd }),
            wallMs: Math.max(0, nowMs() - startedAt),
            limits,
          };
    const withCall = (res: ChatResult): ChatResult => (call === undefined ? res : { ...res, call });

    if (interrupted || aborted) return withCall({ exit: "interrupted", text: "" });
    if (forced) return withCall(forced);
    if (auth || result?.authFailed) return withCall({ exit: "auth", text: "" });
    if (quota || result?.apiErrorStatus === 429) return withCall({ exit: "quota", text: "" });
    if (result?.ok && done.code === 0) {
      if (result.structured !== undefined) {
        return withCall({
          exit: "ok",
          text: JSON.stringify(result.structured),
          structured: result.structured,
        });
      }
      return withCall({ exit: "ok", text: result.text });
    }
    return withCall({
      exit: "failed",
      text:
        child.stderrTail().slice(-2000).trim() ||
        (result === undefined ? "Claude Code ended without a result." : "Claude Code reported an error."),
    });
  } catch (error) {
    return {
      exit: "failed",
      text: error instanceof Error ? error.message : "Claude Code chat failed.",
      ...(startedAt === undefined ? { noCall: true as const } : {}),
    };
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    if (exitTimer !== undefined) clearTimeout(exitTimer);
    child?.kill();
    try {
      rmSync(cwd, { recursive: true, force: true });
    } catch {}
    unregister?.();
  }
}
