import { type OperationInput, RunnerError } from "@flowdriven/contracts";
import type { Engine } from "../engine.ts";
import { reportLines } from "../report.ts";
import type { RunRow, Store } from "../storage.ts";
import { currentStep, runAnswerOf, runLinkage, runTrigger, toRunDetail, toRunSummary } from "./map-run.ts";

export function createRunHandlers(store: Store, engine: Engine, harnessIdOf: (name: string) => string) {
  const flowNameOf = (id: string) => {
    const manifest = store.getFlow(id)?.manifest;
    return manifest && typeof manifest === "object" && "name" in manifest && typeof manifest.name === "string"
      ? manifest.name
      : undefined;
  };
  const run = (id: string) => {
    const row = store.getRun(id);
    if (!row) throw new RunnerError("not_found", `There is no run ${id}.`);
    return row;
  };
  const headHash = (row: RunRow) =>
    store.getFlowHead(row.flowId)?.headHash ?? store.getFlow(row.flowId)?.hash;
  return {
    list: (input: OperationInput<"runs.list">) =>
      store
        .listRuns({ flowId: input.flowId, state: input.state })
        .filter(
          (row) =>
            (!input.source || row.start?.source === input.source) &&
            (!input.before || (row.endedAt ?? row.startedAt) < input.before),
        )
        .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt))
        .slice(0, input.limit ?? 50)
        .map((row) => {
          let first: string | undefined;
          let current: ReturnType<typeof currentStep>;
          try {
            const view = engine.getRun(row.id);
            current = currentStep(view);
            first = reportLines(view)[0];
          } catch {}
          const waiting = engine.waitingOf(row.id).run;
          return toRunSummary(
            row,
            row.flowName ?? flowNameOf(row.flowId) ?? row.flowId,
            first,
            waiting,
            runTrigger(row, flowNameOf),
            headHash(row),
            current,
            runLinkage(row, store, waiting),
          );
        }),
    stop: ({ runId }: OperationInput<"runs.stop">) => {
      const row = run(runId);
      const result = [
        "queued",
        "checking",
        "running",
        "retrying",
        "waiting_approval",
        "needs_login",
      ].includes(row.state)
        ? engine.stopRun(runId, "person")
        : { run: row, changed: false };
      const waiting = engine.waitingOf(runId).run;
      return {
        changed: result.changed,
        run: toRunSummary(
          result.run,
          result.run.flowName ?? flowNameOf(result.run.flowId) ?? result.run.flowId,
          undefined,
          waiting,
          runTrigger(result.run, flowNameOf),
          headHash(result.run),
          undefined,
          runLinkage(result.run, store, waiting),
        ),
      };
    },
    status: ({ runId }: OperationInput<"runs.status">) => {
      const row = run(runId);
      const head = store.getFlowHead(row.flowId);
      const view = engine.getRun(runId);
      return toRunDetail(
        view,
        harnessIdOf,
        flowNameOf,
        head ? !head.deletedAt : !!store.getFlow(row.flowId),
        headHash(row),
        runLinkage(view.run, store, view.waiting?.run),
        store
          .listStarts()
          .flatMap((start) =>
            start.outcome === "skipped" &&
            start.reason === "still_running" &&
            start.runId === runId &&
            start.slotAt
              ? [{ at: start.slotAt, runId }]
              : [],
          ),
      );
    },
    report: ({ runId }: OperationInput<"runs.report">) => {
      const row = run(runId);
      const view = engine.getRun(runId);
      const answer = runAnswerOf(row, view.manifest);
      return {
        runId,
        lines: reportLines(view),
        decisionLines: row.decisionLines ?? [],
        result: {
          kind: row.result?.kind ?? ("report" as const),
          ...(answer ? { answer: answer.lines } : {}),
        },
      };
    },
  };
}
