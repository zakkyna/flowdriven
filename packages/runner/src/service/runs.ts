import { type OperationInput, RunnerError, RunsExportOutput } from "@flowdriven/contracts";
import type { FlowManifest } from "@flowdriven/sdk";
import type { Engine } from "../engine.ts";
import { reportLines } from "../report.ts";
import { collectAnswerValues } from "../results/answer.ts";
import { markHidden, maskText, transformLines } from "../results/export.ts";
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
  const secretValues = (row: RunRow, manifest: FlowManifest) =>
    manifest.inputs.flatMap((input) => {
      if (input.type !== "secret_ref") return [];
      const raw = row.inputs[input.id];
      const value =
        typeof raw === "string"
          ? raw
          : raw && typeof raw === "object" && "value" in raw
            ? raw.value
            : undefined;
      return typeof value === "string" && value ? [value] : [];
    });
  const clean = <T>(value: T, secrets: readonly string[]): T =>
    transformLines(value, (text) => markHidden([{ text: maskText(text, secrets) }])[0]?.text ?? text, [
      "runId",
      "id",
    ]);
  const cut = (text: string) => [...text].slice(0, 4000).join("");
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
      return clean(
        toRunDetail(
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
        ),
        secretValues(row, view.manifest),
      );
    },
    report: ({ runId }: OperationInput<"runs.report">) => {
      const row = run(runId);
      const view = engine.getRun(runId);
      const answer = runAnswerOf(row, view.manifest);
      return clean(
        {
          runId,
          lines: reportLines(view),
          decisionLines: row.decisionLines ?? [],
          result: {
            kind: row.result?.kind ?? ("report" as const),
            ...(answer ? { answer: answer.lines } : {}),
          },
        },
        secretValues(row, view.manifest),
      );
    },
    export: ({ runId }: OperationInput<"runs.export">): RunsExportOutput => {
      const row = run(runId);
      const view = engine.getRun(runId);
      const secrets = secretValues(row, view.manifest);
      const steps = view.manifest.steps.flatMap((step) => {
        const rowStep = view.steps.find((item) => item.stepId === step.id && item.itemKey === "");
        return rowStep
          ? [{ title: step.title ?? step.id, state: rowStep.state, outside: rowStep.outside === true }]
          : [];
      });
      const summary: { text: string; outside: boolean }[] = [];
      for (const step of view.manifest.steps) {
        const stepRow = view.steps.find(
          (item) => item.stepId === step.id && item.itemKey === "" && item.state === "passed",
        );
        if (!stepRow) continue;
        const declared = "outputs" in step ? step.outputs : [];
        for (const output of declared) {
          const value = stepRow.outputs[output.id];
          if (typeof value === "string")
            summary.push({ text: cut(value), outside: stepRow.outside === true });
        }
        for (const check of stepRow.checks) {
          if (check.evidence) summary.push({ text: cut(check.evidence), outside: stepRow.outside === true });
        }
      }
      const answerLines = runAnswerOf(row, view.manifest)?.lines;
      const parts: RunsExportOutput = {
        language: row.language ?? "en",
        flowName: row.flowName ?? flowNameOf(row.flowId) ?? view.manifest.name,
        startedAt: row.startedAt,
        ...(row.endedAt ? { endedAt: row.endedAt } : {}),
        state: row.state,
        ...(row.cause ? { cause: row.cause } : {}),
        summary: summary.slice(0, 20),
        steps: steps.slice(0, 50),
        decisionLines: row.decisionLines ?? [],
        ...(answerLines
          ? { answer: { lines: answerLines, values: collectAnswerValues(row, view.manifest, view.steps) } }
          : {}),
      };
      const cleaned = clean(parts, secrets);
      cleaned.summary = cleaned.summary.map((part) => ({ ...part, text: cut(part.text) }));
      if (cleaned.answer) {
        cleaned.answer.lines = cleaned.answer.lines.map(cut);
        for (const value of Object.values(cleaned.answer.values)) {
          if (typeof value.value === "string") value.value = cut(value.value);
          else if (Array.isArray(value.value)) value.value = value.value.map(cut);
        }
      }
      return RunsExportOutput.parse(cleaned);
    },
  };
}
