import {
  evaluate,
  type FlowManifest,
  interpolate,
  type LeafStep,
  type Scope,
  truthy,
  type Value,
} from "@flowdriven/sdk";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { defaultCommandRunner } from "../checks/command.ts";
import { runChecks } from "../checks/run-checks.ts";
import { STOP } from "../claude/browser-post.ts";
import { visible } from "../claude/text.ts";
import { callGrant } from "../connectors/grants.ts";
import type { ResolvedDeps } from "../engine.ts";
import type { StepRequest, StepResult } from "../harness.ts";
import { SpendingPausedError } from "../keeper/kept-harness.ts";
import { usedNoteLine } from "../report.ts";
import { validChoicePayload } from "../service/choice-payload.ts";
import { toDecision } from "../service/map-decision.ts";
import { AgentSignedOutError, CostNotReportedError } from "../service/spending.ts";
import type { ApprovalRow, RunNote, RunRow, StepRow, Store } from "../storage.ts";
import { answersText, judgeNotes, toldAllAnswers } from "./answers.ts";
import {
  checkDeletedFiles,
  deletedFilesBlock,
  recordDeletedFile,
  unchangedMadeFiles,
} from "./deleted-files.ts";
import {
  anotherWayOf,
  approvedCallsOf,
  chatIdForRun,
  HOLD_TEXT,
  heldPayload,
  labelOf,
  MAX_HOLDS,
  madeCallsOf,
  postDecisionCard,
  ranBefore,
  rejectedCallsOf,
  sendCapable,
} from "./held.ts";
import { limits } from "./limits.ts";
import { stepTakesOutsideText } from "./outside.ts";
import { OWN_TEXT, ownTextHash, ownTextRefusal } from "./own-text.ts";
import { loopsOverChoice } from "./pick-keys.ts";
import { createStuckGuard, type StuckTrigger } from "./stuck.ts";
import { raceAbort } from "./timeout.ts";

export const LONG_STEP_MS = 30 * 60 * 1000;
export const LONG_STEP = {
  timedOut: (minutes: number) =>
    `This step ran for its whole time limit of ${minutes} minutes, so FlowDriven does not try it again.`,
};

function approvalTitle(title: string, max: number): string {
  const full = visible(title, Infinity);
  if (full.length <= max) return full;
  const cut = full.slice(0, max - 1);
  const boundary = cut.search(/\s+\S*$/u);
  return `${boundary > 0 ? cut.slice(0, boundary) : ""}…`;
}

function stepPosition(manifest: FlowManifest, stepId: string): number {
  const index = manifest.steps.findIndex(
    (s) => s.id === stepId || ("for_each" in s && s.steps.some((nested) => nested.id === stepId)),
  );
  return index >= 0 ? index + 1 : 1;
}

function claimStepNotes(store: Store, runId: string, stepNum: number, at: string): RunNote[] {
  const current = store.getRun(runId)?.notes ?? [];
  if (current.some((note) => note.state === "waiting")) {
    store.transaction(() => {
      const latest = store.getRun(runId);
      if (!latest) return;
      const notes = latest.notes ?? [];
      const newlyUsed: RunNote[] = [];
      const nextNotes = notes.map((note) => {
        if (note.state !== "waiting") return note;
        const used: RunNote = { ...note, state: "used", fromStep: stepNum, usedAt: at };
        newlyUsed.push(used);
        return used;
      });
      if (!newlyUsed.length) return;
      store.updateRun(runId, {
        notes: nextNotes,
        decisionLines: [
          ...(latest.decisionLines ?? []),
          ...newlyUsed.map((note) => usedNoteLine(note.text, note.outside)),
        ],
      });
      for (const note of newlyUsed) {
        store.appendAudit({
          at,
          kind: "run_note_used",
          runId,
          detail: { runId, noteId: note.id, step: stepNum },
        });
      }
    });
  }
  return (store.getRun(runId)?.notes ?? []).filter((note) => note.state === "used");
}

export async function runLeaf(
  step: LeafStep,
  ctx: {
    deps: ResolvedDeps;
    run: RunRow;
    manifest: FlowManifest;
    scope: Scope;
    itemKey: string;
    keepWaiting?: boolean;
  },
): Promise<"passed" | "skipped" | "failed" | "halt"> {
  const { deps, run, manifest, scope, itemKey } = ctx;
  const { store, harness, now, newId } = deps;
  const row: StepRow = store.getStep(run.id, step.id, itemKey) ?? {
    runId: run.id,
    stepId: step.id,
    itemKey,
    state: "pending",
    attempts: [],
    outputs: {},
    checks: [],
  };
  const save = () => {
    const latest = store.getStep(run.id, step.id, itemKey);
    store.upsertStep({ ...row, deletedFiles: latest?.deletedFiles });
  };
  const block = (note: string, stepNote = note) => {
    row.state = "failed";
    row.note = stepNote;
    save();
    store.updateRun(run.id, { state: "blocked", blockedReason: note });
  };
  const reportedDeletions = new Set<string>();
  const stopForDeletion = (attempt?: StepRow["attempts"][number]) => {
    const missing = checkDeletedFiles(store, row, now);
    if (store.getRun(run.id)?.state === "stopped") return true;
    if (!missing.length) return false;
    if (attempt) Object.assign(attempt, { endedAt: now().toISOString(), exit: "failed" });
    for (const file of missing) reportedDeletions.add(file.path);
    row.state = "failed";
    row.note = deletedFilesBlock(missing.map(({ name }) => name));
    store.transaction(() => {
      store.upsertStep({ ...row, deletedFiles: [] });
      store.updateRun(run.id, { state: "blocked", blockedReason: row.note, cause: { code: "step_failed" } });
    });
    return true;
  };
  try {
    if (step.when && !truthy(evaluate(step.when, scope))) {
      row.state = "skipped";
      row.note = "skipped: condition false";
      save();
      return "skipped";
    }
  } catch (e) {
    block(e instanceof Error ? e.message : "Invalid condition");
    return "halt";
  }
  if (step.do === "ask") {
    block("Ask steps cannot run as leaf steps.");
    return "halt";
  }
  if (step.do === "flow") {
    block("do: flow is not run by this engine yet");
    return "halt";
  }
  if (step.do === "builtin" && !Object.hasOwn(deps.builtins, step.builtin)) {
    block("unknown builtin");
    return "halt";
  }
  let instructions = "";
  try {
    if (step.do !== "builtin") instructions = interpolate(step.instructions, scope);
  } catch (e) {
    block(e instanceof Error ? e.message : "Invalid instructions");
    return "halt";
  }
  const answers = toldAllAnswers(step, manifest)
    ? answersText(manifest, run.inputs, run.outsideInputs ?? [])
    : undefined;
  if (answers) instructions = `${instructions}\n\n${answers}`;
  const spendingPause = row.spendingPause;
  const stepNotes =
    step.do === "builtin" || spendingPause?.worker
      ? []
      : claimStepNotes(store, run.id, stepPosition(manifest, step.id), now().toISOString());
  const hasOutsideNote = stepNotes.some((note) => note.outside);
  if (
    step.do !== "builtin" &&
    row.outside !== true &&
    (hasOutsideNote || stepTakesOutsideText(step, manifest, run, itemKey, store.listSteps(run.id)))
  ) {
    row.outside = true;
    save();
  }
  const { duration, attempts, replanAt, mediumAt } = limits(step, manifest);
  row.limitMs = duration;
  const lastAttempt = row.attempts.at(-1);
  const failures = spendingPause?.failures ?? [];
  const start =
    lastAttempt && (spendingPause || row.state === "running")
      ? lastAttempt.number + (spendingPause?.worker ? 0 : 1)
      : 1 + row.attempts.filter((a) => a.anotherWay).length;
  row.spendingPause = undefined;
  let lastStuck = false;
  for (let n = start; n <= attempts; n++) {
    if (stopForDeletion()) return "halt";
    const savedPause = n === start ? spendingPause : undefined;
    const replan = n === replanAt;
    const ctl = new AbortController();
    const attemptCtl = new AbortController();
    const forwardAbort = () => attemptCtl.abort();
    ctl.signal.addEventListener("abort", forwardAbort, { once: true });
    const guard = createStuckGuard();
    let stuck: StuckTrigger | undefined;
    const active = deps.active.get(run.id) ?? new Set<AbortController>();
    active.add(ctl);
    deps.active.set(run.id, active);
    row.state = "running";
    if (!ctx.keepWaiting) store.updateRun(run.id, { state: "running" });
    const savedAttempt = savedPause?.worker ? lastAttempt : undefined;
    const attempt = savedAttempt ?? {
      number: n,
      replan,
      worker: harness.name,
      startedAt: now().toISOString(),
    };
    if (!savedAttempt) row.attempts.push(attempt);
    save();
    let failure = "";
    let timedOut = false;
    let remaining = savedPause?.remainingMs ?? duration;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let armedAt = 0;
    let paused = false;
    let ended = false;
    const arm = () => {
      armedAt = Date.now();
      const chunk = Math.min(remaining, 2_147_483_647);
      timer = setTimeout(() => {
        remaining -= chunk;
        if (remaining > 0) arm();
        else {
          timedOut = true;
          ctl.abort();
        }
      }, chunk);
    };
    const pauseLimit = () => {
      if (paused || ended) return () => {};
      paused = true;
      clearTimeout(timer);
      remaining = Math.max(1, remaining - (Date.now() - armedAt));
      return () => {
        if (ended || !paused) return;
        paused = false;
        arm();
      };
    };
    arm();
    let costNotReported = false;
    let agentSignedOut = false;
    const spending = deps.spending;
    const agentId = run.agent?.agent ?? harness.id;
    const needsFreshBilling = AGENT_CATALOG.find((entry) => entry.id === agentId)?.reportsCost === false;
    const waitForPause = async (worker?: NonNullable<StepRow["spendingPause"]>["worker"]) => {
      if (!spending || ctl.signal.aborted) throw new Error("Run stopped");
      const resume = pauseLimit();
      store.transaction(() => {
        if (!worker) row.attempts.pop();
        row.spendingPause = { failures, remainingMs: remaining, worker };
        save();
        store.updateRun(run.id, { state: "waiting_approval", cause: { code: "spending_limit" } });
      });
      await spending.opened(ctl.signal);
      if (ctl.signal.aborted) throw new Error("Run stopped");
      store.transaction(() => {
        if (!worker) {
          attempt.startedAt = now().toISOString();
          row.attempts.push(attempt);
        }
        row.spendingPause = undefined;
        save();
        store.updateRun(run.id, { state: "running", cause: undefined });
      });
      resume();
    };
    const waitForSpending = async (worker?: NonNullable<StepRow["spendingPause"]>["worker"]) => {
      if (!spending) return;
      let status: "ok" | "paused" | "no_cost";
      do {
        try {
          status = await spending.checkFresh(agentId);
        } catch (error) {
          if (error instanceof AgentSignedOutError) agentSignedOut = true;
          throw error;
        }
        if (ctl.signal.aborted) throw new Error("Run stopped");
        if (status === "paused") await waitForPause(worker);
      } while (status === "paused");
      if (status === "no_cost") {
        costNotReported = true;
        throw new CostNotReportedError();
      }
    };
    try {
      if (
        !savedPause?.worker &&
        step.do !== "builtin" &&
        deps.spending &&
        (needsFreshBilling || deps.spending.check(agentId) !== "ok")
      )
        await waitForSpending();
      if (!savedPause?.worker && replan && step.do !== "builtin") {
        const plan = await raceAbort(
          harness.replan({
            runId: run.id,
            stepId: step.id,
            itemKey,
            instructions,
            failures,
            signal: ctl.signal,
          }),
          ctl.signal,
        );
        if (stopForDeletion(attempt)) return "halt";
        if (!plan) {
          row.attempts.pop();
          break;
        }
        instructions = answers ? `${plan.instructions}\n\n${answers}` : plan.instructions;
      }
      const anotherWayText = anotherWayOf(store, run.id, step.id, itemKey);
      let result: StepResult;
      if (savedPause?.worker) {
        result = { ...savedPause.worker, exit: "ok" };
      } else if (step.do === "builtin") {
        const fn = deps.builtins[step.builtin];
        if (!fn) throw new Error("unknown builtin");
        result = {
          exit: "ok",
          text: "",
          outputs: await raceAbort(fn((step.with ?? {}) as Record<string, Value>, run), ctl.signal),
        };
      } else {
        const home = manifest.steps.find(
          (s) => "for_each" in s && s.steps.some((nested) => nested.id === step.id),
        );
        const ask =
          home &&
          manifest.steps.find(
            (s) => "do" in s && s.do === "ask" && loopsOverChoice(manifest, s.id).includes(home.id),
          );
        const pickTools = ask && "do" in ask && ask.do === "ask" ? ask.ask.approves : [];
        const approvedCalls = approvedCallsOf(store, run.id, step.id, itemKey);
        const madeCalls = madeCallsOf(store, run.id, step.id, itemKey, row.lastFailedAt);
        const rejectedCalls = rejectedCallsOf(store, run.id, step.id, itemKey);
        if (replan && deps.spending && (needsFreshBilling || deps.spending.check(agentId) !== "ok"))
          await waitForSpending();
        const callWorker = (
          onDeleted: NonNullable<StepRequest["onDeleted"]>,
          madeFiles: Map<string, string>,
        ) =>
          harness.runStep({
            runId: run.id,
            stepId: step.id,
            itemKey,
            model: run.agent?.model,
            pickTools,
            attempt: n,
            replan,
            kind: step.do,
            title: step.title ?? step.id,
            instructions,
            uses: step.uses,
            project: run.project,
            requirements: step.uses.flatMap((id) => run.requirements.filter((r) => r.id === id)),
            routes: run.routes ?? [],
            takesOutside:
              hasOutsideNote || stepTakesOutsideText(step, manifest, run, itemKey, store.listSteps(run.id)),
            ...(approvedCalls.length ? { approvedCalls } : {}),
            ...(madeCalls.length ? { madeCalls } : {}),
            ...(rejectedCalls.length ? { rejectedCalls } : {}),
            ...(anotherWayText === undefined ? {} : { anotherWay: { text: anotherWayText } }),
            ...(stepNotes.length
              ? { notes: stepNotes.map(({ id, text, outside }) => ({ id, text, outside })) }
              : {}),
            onOutside: () => {
              row.outside = true;
              save();
            },
            madeFiles,
            onDeleted,
            onEvent: (event) => {
              if (stuck !== undefined) return;
              const trigger = guard.observe(event);
              if (!trigger) return;
              stuck = trigger;
              attemptCtl.abort();
            },
            ...(mediumAt !== undefined && n >= mediumAt
              ? { effort: "medium" as const }
              : step.worker?.effort === undefined
                ? {}
                : { effort: step.worker.effort }),
            ...(step.do === "skill" ? { skill: step.skill } : {}),
            outputs: step.outputs.map(({ id, type }) => ({ id, type })),
            ...(failures.length ? { lastFailure: failures.at(-1) } : {}),
            pauseLimit,
            ...(duration > LONG_STEP_MS && deps.keepAwake ? { onStart: deps.keepAwake } : {}),
            maxDurationMs: duration,
            signal: attemptCtl.signal,
          });
        for (;;) {
          try {
            const candidates = new Map<string, Parameters<NonNullable<StepRequest["onDeleted"]>>[0]>();
            const madeFiles = unchangedMadeFiles(row.madeFiles ?? []);
            const worker = callWorker((file) => {
              candidates.set(file.path, file);
              if (!reportedDeletions.has(file.path)) recordDeletedFile(store, row, file);
            }, madeFiles);
            const auditLateDeletion = () => {
              try {
                // A candidate may still have existed when the aborted attempt was checked.
                for (const file of candidates.values())
                  if (!reportedDeletions.has(file.path)) recordDeletedFile(store, row, file);
                checkDeletedFiles(store, row, now);
              } catch {
                // The store may have closed. Recovery checks the persisted candidates.
              }
            };
            try {
              result = await raceAbort(worker, ctl.signal);
            } finally {
              row.madeFiles = madeFiles.size
                ? Array.from(madeFiles, ([path, stamp]) => ({ path, stamp }))
                : undefined;
              if (ctl.signal.aborted) void worker.then(auditLateDeletion, auditLateDeletion);
            }
            break;
          } catch (error) {
            if (!(error instanceof SpendingPausedError)) throw error;
            await waitForPause();
          }
        }
      }
      if (stopForDeletion(attempt)) return "halt";
      if (result.outside === true) row.outside = true;
      if (stuck !== undefined) {
        if (result.hold)
          store.appendAudit({
            at: now().toISOString(),
            kind: "call_held",
            runId: run.id,
            detail: {
              tool: result.hold.tool,
              ...((result.hold.effect ?? result.hold.action)
                ? { effect: result.hold.effect ?? result.hold.action ?? "change" }
                : {}),
              digest: result.hold.digest,
            },
          });
        failure = stuck.note;
      } else if (result.hold) {
        const hold = result.hold;
        const payload = heldPayload(hold.input, hold.tool);
        const hiddenCharacters = [
          ...new Set(
            (JSON.stringify(hold.input).match(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu) ?? []).map(
              (char) =>
                `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")} hidden character]`,
            ),
          ),
        ];
        const auditHold = (approvalId?: string) =>
          store.appendAudit({
            at: now().toISOString(),
            kind: "call_held",
            runId: run.id,
            detail: {
              ...(approvalId ? { approvalId } : {}),
              tool: hold.tool,
              ...((hold.effect ?? hold.action) ? { effect: hold.effect ?? hold.action ?? "change" } : {}),
              digest: hold.digest,
              ...(hiddenCharacters.length ? { hiddenCharacters } : {}),
            },
          });
        const recipients =
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          payload.kind === "email" &&
          Array.isArray(payload.to)
            ? payload.to.join(", ")
            : undefined;
        const replyTitle =
          /(?:^|__)reply$/.test(hold.tool) && recipients && recipients.length <= 150
            ? `Send reply to ${recipients}?`
            : undefined;
        const placeLabel =
          hold.placeFromTouch && hold.place?.kind === "folder" ? hold.place.value : undefined;
        const summary = hold.outsideFlow
          ? `${approvalTitle(step.title ?? step.id, 80)}: ${approvalTitle(hold.tool, 60)}${run.requirements.some((req) => req.id === hold.requirementId) ? ` on ${labelOf(run.requirements, hold.requirementId)}` : ""}`
          : (replyTitle ??
            approvalTitle(
              `${approvalTitle(step.title ?? step.id, 80)}: ${hold.tool} on ${placeLabel ?? labelOf(run.requirements, hold.requirementId)}`,
              200,
            ));
        const grant =
          hold.outsideFlow && !hold.tool.startsWith("mcp__")
            ? `${hold.tool}#${hold.digest}`
            : callGrant(hold.requirementId, hold.tool, hold.digest);
        const createdAt = now().toISOString();
        const approvalId = newId("ap");
        const chatId = chatIdForRun(store, run.id);
        const candidate: ApprovalRow = {
          id: approvalId,
          ...(chatId ? { chatId } : {}),
          ...(!hold.outsideFlow && hold.touchId && (hold.effect === "send" || hold.effect === "post")
            ? { similarGroup: `${hold.effect}:${run.flowId}:${hold.touchId}` }
            : {}),
          kind: hold.outsideFlow ? "outside_flow" : "risky_action",
          ...(hold.action === undefined ? {} : { riskyAction: hold.action }),
          ...(hold.effect === undefined ? {} : { effect: hold.effect }),
          ...(hold.touchId === undefined ? {} : { touchId: hold.touchId }),
          ...(hold.place === undefined ? {} : { place: hold.place }),
          ...(hold.fixedPlace === undefined ? {} : { fixedPlace: hold.fixedPlace }),
          runId: run.id,
          stepId: step.id,
          itemKey,
          summary,
          payload: payload ?? null,
          call: { tool: hold.tool, input: hold.input },
          ...(hold.grantTool === undefined ? {} : { grantTool: hold.grantTool }),
          approves: [grant],
          onExpiry: "fail",
          createdAt,
          expiresAt: new Date(Date.parse(createdAt) + 86400000).toISOString(),
          state: "pending",
          ...(ranBefore(store, { runId: run.id, stepId: step.id, itemKey, grant })
            ? { alreadyRan: true as const }
            : {}),
          ...(row.outside === true ? { outside: true } : {}),
          ...(anotherWayText === undefined
            ? {}
            : { newTry: { key: "decision.newTry", params: { text: anotherWayText } } }),
        };
        let validDecision = false;
        if (
          payload !== undefined &&
          validChoicePayload(typeof payload === "string" ? { kind: "text", text: payload } : payload)
        ) {
          try {
            toDecision(candidate, run, store);
            validDecision = true;
          } catch {
            /* A decision the contract cannot show must not be created. */
          }
        }
        if (!validDecision) {
          Object.assign(attempt, { endedAt: now().toISOString(), exit: "failed" });
          row.noteLine = { key: "hold.tooLarge" };
          store.transaction(() => {
            block(HOLD_TEXT.tooLarge);
            store.updateRun(run.id, {
              cause: { code: "step_failed", params: { step: step.title ?? step.id } },
            });
            auditHold();
          });
          return "failed";
        }
        const holds = store
          .listApprovals({ runId: run.id })
          .filter(
            (a) =>
              (a.kind === "risky_action" || a.kind === "outside_flow") &&
              a.stepId === step.id &&
              a.itemKey === itemKey,
          );
        const pending = holds.find(
          (a) => a.state === "pending" && a.approves.length === 1 && a.approves.at(0) === grant,
        );
        if (!pending && holds.length >= MAX_HOLDS) {
          Object.assign(attempt, { endedAt: now().toISOString(), exit: "failed" });
          row.noteLine = { key: "hold.tooMany" };
          store.transaction(() => {
            block(HOLD_TEXT.tooMany);
            store.updateRun(run.id, {
              cause: { code: "step_failed", params: { step: step.title ?? step.id } },
            });
            auditHold();
          });
          return "failed";
        }
        store.transaction(() => {
          row.attempts.pop();
          row.state = "waiting_approval";
          save();
          if (!pending) {
            store.createApproval(candidate);
            auditHold(approvalId);
            if (chatId) postDecisionCard(store, newId, chatId, approvalId, createdAt);
          }
          store.updateRun(run.id, { state: "waiting_approval" });
        });
        return "halt";
      }
      const challenge = result.block === STOP.challenge;
      if (challenge) {
        const web = run.requirements.find(
          (requirement) => requirement.type === "web" && step.uses.includes(requirement.id),
        );
        const sites =
          web?.type === "web"
            ? [...new Set((web.url_patterns ?? []).map((pattern) => pattern.split("/")[2]))]
            : [];
        const site = sites.length === 1 ? sites[0] : undefined;
        result = { ...result, exit: "auth", block: undefined, site: site ?? "site" };
      }
      if (result.block !== undefined) {
        Object.assign(attempt, { endedAt: now().toISOString(), exit: "failed" });
        if (result.noteLine) row.noteLine = result.noteLine;
        block(result.block);
        store.updateRun(run.id, { cause: result.cause ?? { code: "step_failed" } });
        return "halt";
      }
      if (result.noRetry !== undefined) {
        Object.assign(attempt, { endedAt: now().toISOString(), exit: "failed" });
        block(result.noRetry);
        return "failed";
      }
      if (timedOut) failure = "time limit exceeded";
      else if (result.exit === "quota" || result.exit === "auth") {
        Object.assign(attempt, { endedAt: now().toISOString(), exit: result.exit });
        if (result.exit === "auth") {
          const cause: { code: "site_sign_in" | "agent_signed_out"; params: Record<string, string> } =
            result.site
              ? { code: "site_sign_in" as const, params: { site: result.site } }
              : { code: "agent_signed_out" as const, params: { agent: run.agent?.agent ?? "claude-code" } };
          const at = now().toISOString();
          row.state = "failed";
          row.note = challenge ? STOP.challenge : "The harness needs you to sign in.";
          save();
          store.updateRun(run.id, {
            state: "needs_login",
            blockedReason: row.note,
            cause,
            needsLoginSince: at,
          });
          store.appendAudit({
            at,
            kind: "run_blocked",
            runId: run.id,
            detail: { runId: run.id, state: "needs_login", cause },
          });
        } else {
          block("The harness has no quota left.");
          const reset = result.call?.limits.find(
            (limit) => limit.status === "rejected" && limit.resetsAt !== undefined,
          )?.resetsAt;
          store.updateRun(run.id, {
            cause: {
              code: "usage_limit",
              params: {
                agent: harness.name,
                ...(reset === undefined ? {} : { until: new Date(reset * 1000).toISOString() }),
              },
            },
          });
        }
        return "halt";
      } else if (result.exit === "interrupted") {
        Object.assign(attempt, { endedAt: now().toISOString(), exit: "interrupted" });
        row.state = "interrupted";
        store.transaction(() => {
          save();
          store.updateRun(run.id, {
            state: "interrupted",
            cause: {
              code: "crash",
              ...(sendCapable(store, row, manifest) ? { params: { step: row.stepId } } : {}),
            },
          });
        });
        return "halt";
      } else if (result.exit !== "ok") failure = "worker failed";
      else {
        const missing = step.outputs.find((o) => !Object.hasOwn(result.outputs, o.id));
        if (missing)
          failure = step.checks.some((c) => c.type === "user" && c.own_text === true)
            ? OWN_TEXT.missing
            : `missing output ${missing.id}`;
        else {
          const outputs = Object.fromEntries(step.outputs.map((o) => [o.id, result.outputs[o.id]])) as Record<
            string,
            Value
          >;
          const flow = store.getFlow(run.flowId, run.flowHash);
          if (!flow) throw new Error("flow not found");
          const completedChecks = savedPause?.worker?.completedChecks ?? {};
          const worker = { text: result.text, outputs, workFolder: result.workFolder, completedChecks };
          row.checks = await runChecks(step.checks, {
            runId: run.id,
            stepId: step.id,
            itemKey,
            folder: run.project,
            filesFolder: result.workFolder,
            files: new Map(Object.entries(flow.files)),
            declaredOutputs: step.outputs.map((o) => o.id),
            judgeNotes: judgeNotes(step, answers),
            output: { text: result.text, values: outputs },
            bind: (text) => interpolate(text, scope),
            harness: {
              id: harness.id,
              name: harness.name,
              runStep: (req) => harness.runStep(req),
              replan: (req) => harness.replan(req),
              judge: async (req) => {
                await waitForSpending(worker);
                for (;;) {
                  try {
                    return await harness.judge({ ...req, model: run.agent?.model, pauseLimit });
                  } catch (error) {
                    if (error instanceof SpendingPausedError) {
                      await waitForPause(worker);
                      continue;
                    }
                    if (error instanceof CostNotReportedError) costNotReported = true;
                    if (error instanceof AgentSignedOutError) agentSignedOut = true;
                    throw error;
                  }
                }
              },
              probe: (req) => harness.probe(req),
            },
            signal: ctl.signal,
            runCommand: deps.runCommand ?? defaultCommandRunner(),
            completedChecks,
          });
          if (costNotReported) throw new Error("cost not reported");
          const failed = row.checks.find((c) => c.required && c.verdict === "failed");
          if (timedOut) failure = "time limit exceeded";
          else if (failed) failure = failed.evidence ?? failed.summary;
          else {
            row.outputs = outputs;
            const pending = row.checks.some((c) => c.required && c.verdict === "pending");
            const ownCheck =
              pending &&
              step.checks.some((c) => c.type === "user" && c.required !== false && c.own_text === true);
            const output = step.outputs.at(0)?.id;
            const value = output === undefined ? undefined : outputs[output];
            const refusal = ownCheck ? ownTextRefusal(value) : undefined;
            if (refusal) {
              failure = refusal;
            } else if (pending) {
              Object.assign(attempt, { endedAt: now().toISOString() });
              const createdAt = now().toISOString();
              const approvalId = newId("ap");
              const chatId = chatIdForRun(store, run.id);
              row.state = "waiting_approval";
              store.transaction(() => {
                save();
                store.createApproval({
                  id: approvalId,
                  kind: "result_sign_off",
                  ...(chatId ? { chatId } : {}),
                  ...(row.outside === true ? { outside: true } : {}),
                  runId: run.id,
                  stepId: step.id,
                  itemKey,
                  summary: ownCheck
                    ? OWN_TEXT.summary(approvalTitle(interpolate(step.title ?? step.id, scope), 120))
                    : `Approve the result of "${approvalTitle(step.title ?? step.id, 174)}"`,
                  payload: ownCheck && typeof value === "string" ? value : result.text.slice(0, 4000),
                  ...(ownCheck && output !== undefined && typeof value === "string"
                    ? { ownText: { output, hash: ownTextHash(value) } }
                    : {}),
                  approves: [],
                  onExpiry: "fail",
                  createdAt,
                  expiresAt: new Date(Date.parse(createdAt) + 86400000).toISOString(),
                  state: "pending",
                  ...(anotherWayText === undefined
                    ? {}
                    : { newTry: { key: "decision.newTry", params: { text: anotherWayText } } }),
                });
                if (chatId) postDecisionCard(store, newId, chatId, approvalId, createdAt);
                store.updateRun(run.id, { state: "waiting_approval" });
              });
              return "halt";
            } else {
              Object.assign(attempt, { endedAt: now().toISOString(), exit: "ok" });
              row.state = "passed";
              const outsideAnotherWay = anotherWayOf(store, run.id, step.id, itemKey, { outsideOnly: true });
              if (outsideAnotherWay !== undefined) {
                store.transaction(() => {
                  save();
                  store.updateRun(run.id, {
                    decisionLines: [
                      ...(store.getRun(run.id)?.decisionLines ?? []),
                      { key: "report.didAnotherWay", params: { text: outsideAnotherWay } },
                    ],
                  });
                });
              } else save();
              return "passed";
            }
          }
        }
      }
    } catch (e) {
      if (stopForDeletion(attempt)) return "halt";
      if (agentSignedOut || e instanceof AgentSignedOutError) {
        Object.assign(attempt, { endedAt: now().toISOString(), exit: "auth" });
        const cause = { code: "agent_signed_out" as const, params: { agent: agentId } };
        const at = now().toISOString();
        row.state = "failed";
        row.note = "The harness needs you to sign in.";
        save();
        store.updateRun(run.id, {
          state: "needs_login",
          blockedReason: row.note,
          cause,
          needsLoginSince: at,
        });
        store.appendAudit({
          at,
          kind: "run_blocked",
          runId: run.id,
          detail: { runId: run.id, state: "needs_login", cause },
        });
        return "halt";
      }
      if (costNotReported || e instanceof CostNotReportedError) {
        block("Cost not reported");
        store.updateRun(run.id, { cause: { code: "cost_not_reported" } });
        return "halt";
      }
      failure =
        stuck !== undefined
          ? stuck.note
          : timedOut
            ? "time limit exceeded"
            : e instanceof Error
              ? e.message
              : "worker failed";
    } finally {
      ended = true;
      clearTimeout(timer);
      ctl.signal.removeEventListener("abort", forwardAbort);
      active.delete(ctl);
      if (active.size === 0) deps.active.delete(run.id);
    }
    if (store.getRun(run.id)?.state === "stopped") return "halt";
    const endedAt = now().toISOString();
    Object.assign(attempt, { endedAt, exit: "failed" });
    row.lastFailedAt = endedAt;
    lastStuck = stuck !== undefined;
    if (stuck !== undefined) {
      const triggered = stuck;
      failures.push(failure);
      row.state = "retrying";
      row.note = failure;
      row.attemptLog = [
        ...(row.attemptLog ?? []),
        {
          attempt: n,
          reason: triggered.reason,
          count: triggered.count,
          evidence: triggered.evidence,
          outside: triggered.outside,
        },
      ];
      store.transaction(() => {
        save();
        store.appendAudit({
          at: endedAt,
          kind: "attempt_stuck",
          runId: run.id,
          detail: {
            runId: run.id,
            step: step.id,
            attempt: n,
            reason: triggered.reason,
            count: triggered.count,
          },
        });
        if (!ctx.keepWaiting) store.updateRun(run.id, { state: "retrying" });
      });
      continue;
    }
    if (timedOut && duration > LONG_STEP_MS && n < attempts) {
      block(LONG_STEP.timedOut(Math.round(duration / 60_000)));
      return "failed";
    }
    failures.push(failure);
    row.state = "retrying";
    row.note = failure;
    save();
    if (!ctx.keepWaiting) store.updateRun(run.id, { state: "retrying" });
  }
  if (lastStuck) {
    const cause = { code: "stuck_repeating" as const };
    const reason = "The agent kept repeating itself.";
    store.transaction(() => {
      row.state = "failed";
      row.note = reason;
      save();
      store.updateRun(run.id, { state: "blocked", blockedReason: reason, cause });
      store.appendAudit({
        at: now().toISOString(),
        kind: "run_blocked",
        runId: run.id,
        detail: { runId: run.id, state: "blocked", cause },
      });
    });
    return "failed";
  }
  block(
    `Blocked at step "${step.title ?? step.id}": checks still failing after ${row.attempts.length} attempts.`,
    failures.at(-1) === "time limit exceeded" ? "time limit exceeded" : undefined,
  );
  return "failed";
}
