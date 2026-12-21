import type { FlowManifest } from "@flowdriven/sdk";
import type { Begun, ResolvedDeps } from "../engine.ts";
import { EngineError } from "../errors.ts";
import { AgentSignedOutError } from "../service/spending.ts";
import type { RunRow, StepRow } from "../storage.ts";
import { checkDeletedFiles } from "./deleted-files.ts";
import { sendCapable } from "./held.ts";

export function createRecovery(ctx: {
  deps: ResolvedDeps;
  checkAndWalk: (run: RunRow) => Promise<RunRow>;
  sweep: () => void;
  enqueue: (run: RunRow, task: () => Promise<RunRow>) => Begun;
  enqueueBeforeDeferred: (run: RunRow, task: () => Promise<RunRow>) => Begun;
  assertRunning: () => void;
  blockError: (id: string, error: unknown) => RunRow;
  flowFor: (run: RunRow) => FlowManifest;
}) {
  const { store, now } = ctx.deps;
  function resumable(id: string): RunRow {
    ctx.assertRunning();
    ctx.sweep();
    const run = store.getRun(id);
    if (!run) throw new EngineError("not_found", "Run not found.");
    if (!["blocked", "failed", "interrupted", "needs_login"].includes(run.state))
      throw new EngineError("not_allowed", "This run cannot be resumed.", "not_resumable");
    if (store.getSetting("agentPermission") === "off" || ctx.deps.permissionCheck?.() === false)
      throw new EngineError("not_allowed", "Permission is off.", "permission_off");
    if (store.getFlowHead(run.flowId)?.deletedAt)
      throw new EngineError("not_found", "Flow was deleted.", "flow_deleted");
    return run;
  }
  function beginResume(id: string, checked = false, automatic = false): Begun {
    const run = resumable(id);
    const audit = (outcome: "resumed" | "still_stuck") => {
      if (!automatic)
        store.appendAudit({
          at: now().toISOString(),
          kind: "run_resumed",
          runId: id,
          detail: { runId: id, outcome },
        });
    };
    const stuck = (current = run): Begun => {
      audit("still_stuck");
      return {
        run: current,
        settled: Promise.resolve(current),
        ready: Promise.resolve({ outcome: "still_stuck", run: current }),
      };
    };
    if (!checked && run.cause?.code === "agent_signed_out" && ctx.deps.agentCheck) {
      const ready = ctx.deps.agentCheck(run.agent?.agent ?? "claude-code").then((status) => {
        if (status === "signed_out") return stuck(resumable(id));
        return beginResume(id, true, automatic);
      });
      const settled = ready.then((begun) => begun.settled);
      const result = ready.then(
        async (begun) => begun.ready ?? { outcome: "resumed" as const, run: begun.run },
      );
      void settled.catch(() => {});
      void result.catch(() => {});
      return {
        run,
        ready: result,
        settled,
      };
    }
    if (
      !checked &&
      run.cause?.code === "site_sign_in" &&
      ctx.deps.siteCheck?.(String(run.cause.params?.site ?? "")) === "signed_out"
    )
      return stuck();
    if (
      !checked &&
      run.cause?.code === "requirement_missing" &&
      ctx.deps.readiness?.(ctx.flowFor(run), { flowId: run.flowId, hash: run.flowHash }).ready === false
    )
      return stuck();
    try {
      ctx.flowFor(run);
      const waitingEarlier = store
        .listRuns({ flowId: run.flowId })
        .some((other) => other.id !== run.id && other.state === "waiting_approval");
      store.transaction(() => {
        for (const row of store.listSteps(id)) {
          if (row.state === "failed" || row.state === "interrupted")
            store.upsertStep({
              ...row,
              state: "pending",
              attempts: [],
              note: undefined,
              spendingPause: undefined,
            });
        }
        for (const item of store.listItems(id)) {
          if (
            item.status === "failed" ||
            item.status === "running" ||
            (item.status === "skipped" && item.note === "skipped: stopped after an item failed")
          )
            store.upsertItem({ ...item, status: "pending", note: undefined });
        }
        store.updateRun(id, {
          state: waitingEarlier ? "queued" : "checking",
          blockedReason: undefined,
          endedAt: undefined,
        });
      });
      const updated = store.getRun(id);
      if (!updated) throw new EngineError("not_found", "Run not found.");
      audit("resumed");
      const begun = ctx.enqueue(updated, () => ctx.checkAndWalk(updated));
      return { ...begun, ready: Promise.resolve({ outcome: "resumed", run: updated }) };
    } catch (error) {
      const blocked = ctx.blockError(id, error);
      return { run: blocked, settled: Promise.resolve(blocked) };
    }
  }
  function isIdempotent(row: StepRow, manifest: FlowManifest): boolean {
    if (!row.itemKey) {
      const step = manifest.steps.find((candidate) => candidate.id === row.stepId);
      return step !== undefined && !("for_each" in step) && step.idempotent === true;
    }
    const loops = manifest.steps.filter((step) => "for_each" in step);
    const matching = loops.flatMap((loop) => {
      if (!("for_each" in loop)) return [];
      const item = store
        .listItems(row.runId, loop.id)
        .find((i) => i.key === row.itemKey && i.status === "running");
      return item ? loop.steps.filter((step) => step.id === row.stepId) : [];
    });
    return matching.length === 1 && matching.at(0)?.idempotent === true;
  }
  function isSpendingPause(run: RunRow): boolean {
    return (
      run.state === "waiting_approval" &&
      run.cause?.code === "spending_limit" &&
      !ctx.deps.active.has(run.id) &&
      store.getSetting("agentPermission") !== "off" &&
      ctx.deps.permissionCheck?.() !== false &&
      !store.getFlowHead(run.flowId)?.deletedAt &&
      store.listApprovals({ runId: run.id, state: "pending" }).length === 0
    );
  }
  async function recoverSpending(run: RunRow): Promise<RunRow | undefined> {
    const { spending, harness } = ctx.deps;
    if (!spending || !isSpendingPause(run)) return;
    const agentId = run.agent?.agent ?? harness.id;
    const check = spending.checkFresh(agentId);
    const status =
      typeof check === "string"
        ? check
        : await check.catch((error: unknown) => {
            if (error instanceof AgentSignedOutError) return undefined;
            throw error;
          });
    if (status !== "ok") return;
    ctx.assertRunning();
    const updated = store.transaction(() => {
      const current = store.getRun(run.id);
      if (!current || !isSpendingPause(current)) return;
      // Older judge pauses lack the worker result. Replaying that worker could repeat its effects.
      const unsafe = store.listSteps(run.id).some((row) => {
        const attempt = row.attempts.at(-1);
        return (
          row.state === "waiting_approval" ||
          (row.state === "running" && attempt && !attempt.endedAt && !row.spendingPause?.worker)
        );
      });
      if (unsafe) return;
      store.updateRun(run.id, { state: "checking", cause: undefined });
      store.appendAudit({
        at: now().toISOString(),
        kind: "run_continued_after_restart",
        runId: run.id,
        detail: {},
      });
      return { ...current, state: "checking" as const, cause: undefined };
    });
    if (!updated) return;
    return ctx.enqueueBeforeDeferred(updated, () => ctx.checkAndWalk(updated)).settled;
  }
  function beginRecover(): { runs: RunRow[]; interrupted: RunRow[]; settled: Promise<RunRow[]> } {
    ctx.assertRunning();
    const resumed: Begun[] = [];
    const leftInterrupted: RunRow[] = [];
    const runs = store.listRuns();
    for (const run of runs.filter((r) => r.state === "interrupted" || r.state === "stopped")) {
      for (const row of store.listSteps(run.id)) {
        if (row.deletedFiles?.length) checkDeletedFiles(store, row, now);
      }
    }
    for (const run of runs.filter((r) => ["queued", "checking", "running", "retrying"].includes(r.state))) {
      try {
        const manifest = ctx.flowFor(run);
        const pending = store.listApprovals({ runId: run.id, state: "pending" });
        const interrupted = store
          .listSteps(run.id)
          .filter(
            (row) =>
              row.state === "running" ||
              row.state === "retrying" ||
              (row.state === "waiting_approval" &&
                !pending.some((a) => a.stepId === row.stepId && a.itemKey === row.itemKey)),
          );
        const previouslyInterrupted = store.listSteps(run.id).filter((row) => row.state === "interrupted");
        const all = [...interrupted, ...previouslyInterrupted];
        const risky = all.find((row) => sendCapable(store, row, manifest));
        const missingFiles = store.transaction(() => {
          for (const row of interrupted)
            store.upsertStep({ ...row, state: "interrupted", spendingPause: undefined });
          store.updateRun(run.id, {
            state: "interrupted",
            cause: { code: "crash", ...(risky ? { params: { step: risky.stepId } } : {}) },
          });
          store.appendAudit({ at: now().toISOString(), kind: "run_interrupted", runId: run.id, detail: {} });
          return all.flatMap((row) => (row.deletedFiles?.length ? checkDeletedFiles(store, row, now) : []));
        });
        const safe = !missingFiles.length && !risky && all.every((row) => isIdempotent(row, manifest));
        if (safe && store.getSetting("agentPermission") !== "off" && ctx.deps.permissionCheck?.() !== false)
          resumed.push(beginResume(run.id, false, true));
        else {
          const updated = store.getRun(run.id);
          if (updated) leftInterrupted.push(updated);
        }
      } catch (error) {
        ctx.blockError(run.id, error);
      }
    }
    const spending = runs.filter((run) => run.cause?.code === "spending_limit").map(recoverSpending);
    return {
      runs: resumed.map((b) => b.run),
      interrupted: leftInterrupted,
      settled: Promise.all([...resumed.map((b) => b.settled), ...spending]).then((runs) =>
        runs.filter((run) => run !== undefined),
      ),
    };
  }
  async function resumeRun(id: string): Promise<RunRow> {
    return beginResume(id).settled;
  }
  async function recoverAfterCrash(): Promise<RunRow[]> {
    return beginRecover().settled;
  }
  function recoverSpendingPaused(): Promise<RunRow[]> {
    return Promise.all(
      store
        .listRuns()
        .filter((run) => run.cause?.code === "spending_limit")
        .map(recoverSpending),
    ).then((runs) => runs.filter((run) => run !== undefined));
  }
  return { beginResume, beginRecover, resumeRun, recoverAfterCrash, recoverSpendingPaused };
}
