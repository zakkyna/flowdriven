import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { StepRequest, StepResult } from "../harness.ts";
import { scriptedHarness } from "../scripted-harness.ts";
import { setup } from "../test-helpers/engine.ts";
import { gate, OK, oneStepFlow } from "../test-helpers/flows.ts";

const folders: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder() {
  const path = mkdtempSync(join(tmpdir(), "flowdriven-r24-"));
  folders.push(path);
  return path;
}

function harness(runStep: (request: StepRequest) => Promise<StepResult>) {
  return { ...scriptedHarness({}), runStep };
}

function deletions(store: Awaited<ReturnType<typeof setup>>["store"], id: string) {
  return store.listAudit(id).filter((entry) => entry.kind === "file_deleted");
}

test("R-24 audits a recovered deletion once and blocks the first Try again", async () => {
  const place = folder();
  const path = join(place, "notes.txt");
  const runStep = vi.fn(async () => OK);
  const { engine, store } = await setup(oneStepFlow("local.r24"), {}, { harness: harness(runStep) });
  const run = await engine.startRun("local.r24", { project: place });
  expect(run.state).toBe("done");
  runStep.mockClear();
  const row = store.getStep(run.id, "a");
  if (!row) throw new Error("step row missing");
  store.upsertStep({ ...row, state: "running", deletedFiles: [{ path, name: "notes.txt" }] });
  store.updateRun(run.id, { state: "running", endedAt: undefined });

  await engine.recoverAfterCrash();
  expect(store.getRun(run.id)?.state).toBe("interrupted");
  expect(deletions(store, run.id)).toMatchObject([{ detail: { step: "a", file: '"notes.txt"' } }]);
  expect(store.getStep(run.id, "a")?.deletedFiles).toEqual([{ path, name: "notes.txt", told: true }]);

  expect(await engine.resumeRun(run.id)).toMatchObject({
    state: "blocked",
    blockedReason: expect.stringContaining('"notes.txt"'),
    cause: { code: "step_failed" },
  });
  expect(runStep).not.toHaveBeenCalled();
  expect(deletions(store, run.id)).toHaveLength(1);
  expect(store.getStep(run.id, "a")?.deletedFiles).toEqual([]);
  expect((await engine.resumeRun(run.id)).state).toBe("done");
  expect(runStep).toHaveBeenCalledOnce();
});

test.each([
  "before Stop",
  "after Stop",
  "after a pending deletion at Stop",
  "before the store closes",
] as const)("R-24 keeps Stop and checks a deletion %s", async (when) => {
  const place = folder();
  const file = { path: join(place, "notes.txt"), name: "notes.txt" };
  writeFileSync(file.path, "person's file");
  const started = gate();
  const finish = gate();
  const finished = gate();
  const remove = (request: StepRequest) => {
    rmSync(file.path);
    request.onDeleted?.(file);
  };
  const { engine, store } = await setup(
    oneStepFlow("local.r24"),
    {},
    {
      harness: harness(async (request) => {
        if (when === "before Stop") remove(request);
        if (when === "after a pending deletion at Stop") request.onDeleted?.(file);
        started.release();
        await finish.wait();
        if (when === "after Stop") remove(request);
        if (when === "after a pending deletion at Stop") rmSync(file.path);
        finished.release();
        return OK;
      }),
    },
  );
  const begun = engine.beginStart("local.r24", { project: place });
  await started.wait();
  engine.stopRun(begun.run.id, "person");
  const run = await begun.settled;
  expect(run.state).toBe("stopped");
  expect(store.getStep(run.id, "a")?.state).toBe("stopped");
  if (when === "before the store closes") {
    const transaction = vi.spyOn(store, "transaction");
    store.close();
    finish.release();
    await finished.wait();
    await expect.poll(() => transaction.mock.calls.length, { timeout: 500 }).toBeGreaterThan(0);
  } else {
    expect(deletions(store, run.id)).toHaveLength(when === "before Stop" ? 1 : 0);
    finish.release();
    await finished.wait();
    await expect.poll(() => deletions(store, run.id).length, { timeout: 500 }).toBe(1);
    expect(store.getStep(run.id, "a")?.state).toBe("stopped");
  }
});

test.each([
  [1, "1s", 1_000],
  [2, "1s", 1_000],
  [2, "31m", 31 * 60_000],
] as const)(
  "R-24 blocks after a deletion on timeout with %i allowed tries and a %s limit",
  async (tries, duration, ms) => {
    vi.useFakeTimers();
    const place = folder();
    const path = join(place, "notes.txt");
    writeFileSync(path, "person's file");
    const started = gate();
    const runStep = vi.fn(async (request: StepRequest) => {
      if (request.attempt > 1) return OK;
      rmSync(path);
      request.onDeleted?.({ path, name: "notes.txt" });
      started.release();
      return new Promise<StepResult>(() => {});
    });
    const { engine, store } = await setup(
      oneStepFlow("local.r24-timeout", {
        retry: tries - 1,
        limits: { max_duration: duration, max_attempts: tries },
      }),
      {},
      { harness: harness(runStep) },
    );
    const pending = engine.startRun("local.r24-timeout", { project: place });
    await started.wait();
    await vi.advanceTimersByTimeAsync(ms);
    const run = await pending;
    expect(run).toMatchObject({
      state: "blocked",
      blockedReason: expect.stringContaining('"notes.txt"'),
      cause: { code: "step_failed" },
    });
    expect(runStep).toHaveBeenCalledOnce();
    expect(store.getStep(run.id, "a")?.attempts).toMatchObject([
      { endedAt: expect.any(String), exit: "failed" },
    ]);
    expect(deletions(store, run.id)).toMatchObject([{ detail: { step: "a", file: '"notes.txt"' } }]);
  },
);

test("R-24 does not audit a blocked deletion again when the worker finishes", async () => {
  vi.useFakeTimers();
  const place = folder();
  const file = { path: join(place, "notes.txt"), name: "notes.txt" };
  writeFileSync(file.path, "person's file");
  const started = gate();
  const finish = gate();
  const { engine, store } = await setup(
    oneStepFlow("local.r24", { limits: { max_duration: "1s" } }),
    {},
    {
      harness: harness(async (request) => {
        request.onDeleted?.(file);
        rmSync(file.path);
        started.release();
        await finish.wait();
        request.onDeleted?.(file);
        return OK;
      }),
    },
  );
  const pending = engine.startRun("local.r24", { project: place });
  await started.wait();
  await vi.advanceTimersByTimeAsync(1000);
  const run = await pending;
  expect(run.state).toBe("blocked");
  finish.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(deletions(store, run.id)).toHaveLength(1);
  expect(store.getStep(run.id, "a")?.deletedFiles).toEqual([]);
});

test("R-24 records no deletion when a file is back before the attempt ends", async () => {
  const place = folder();
  const path = join(place, "notes.txt");
  writeFileSync(path, "person's file");
  const { engine, store } = await setup(
    oneStepFlow("local.r24"),
    {},
    {
      harness: harness(async (request) => {
        rmSync(path);
        request.onDeleted?.({ path, name: "notes.txt" });
        writeFileSync(path, "put back");
        return OK;
      }),
    },
  );
  const run = await engine.startRun("local.r24", { project: place });
  expect(run.state).toBe("done");
  expect(deletions(store, run.id)).toEqual([]);
  expect(store.getStep(run.id, "a")?.deletedFiles).toEqual([]);
});

test.each([
  ["a folder is in its place", (path: string) => mkdirSync(path)],
  ["the step is saved after it", (_path: string, request: StepRequest) => request.onOutside?.()],
] as const)("R-24 blocks after a deletion when %s", async (_when, then) => {
  const place = folder();
  const path = join(place, "notes");
  writeFileSync(path, "person's file");
  const { engine, store } = await setup(
    oneStepFlow("local.r24"),
    {},
    {
      harness: harness(async (request) => {
        rmSync(path);
        request.onDeleted?.({ path, name: "notes" });
        then(path, request);
        return OK;
      }),
    },
  );
  const run = await engine.startRun("local.r24", { project: place });
  expect(run).toMatchObject({ state: "blocked", blockedReason: expect.stringContaining('"notes"') });
  expect(deletions(store, run.id)).toHaveLength(1);
});

test("R-24 does not go on alone after a crash when a file is gone", async () => {
  const place = folder();
  const runStep = vi.fn(async () => OK);
  const flow = oneStepFlow("local.r24");
  const { engine, store } = await setup(
    { ...flow, steps: flow.steps.map((step) => ({ ...step, idempotent: true })) },
    {},
    { harness: harness(runStep) },
  );
  const run = await engine.startRun("local.r24", { project: place });
  const row = store.getStep(run.id, "a");
  if (!row) throw new Error("step row missing");
  const crash = (deletedFiles: typeof row.deletedFiles) => {
    runStep.mockClear();
    store.upsertStep({ ...row, state: "running", deletedFiles });
    store.updateRun(run.id, { state: "running", endedAt: undefined });
  };

  crash([{ path: join(place, "notes.txt"), name: "notes.txt" }]);
  await engine.recoverAfterCrash();
  expect(store.getRun(run.id)?.state).toBe("interrupted");
  expect(runStep).not.toHaveBeenCalled();

  crash(undefined);
  await engine.recoverAfterCrash();
  expect(store.getRun(run.id)?.state).toBe("done");
  expect(runStep).toHaveBeenCalledOnce();
});

test.each(["stopped", "interrupted"] as const)(
  "R-24 looks again at a run that was already %s when the app closed",
  async (state) => {
    const place = folder();
    const { engine, store } = await setup(oneStepFlow("local.r24"), {}, { harness: harness(async () => OK) });
    const run = await engine.startRun("local.r24", { project: place });
    const row = store.getStep(run.id, "a");
    if (!row) throw new Error("step row missing");
    const path = join(place, "notes.txt");
    store.upsertStep({ ...row, state, deletedFiles: [{ path, name: "notes.txt" }] });
    store.updateRun(run.id, { state });

    for (let start = 0; start < 2; start++) await engine.recoverAfterCrash();
    expect(store.getRun(run.id)?.state).toBe(state);
    expect(deletions(store, run.id)).toMatchObject([{ detail: { step: "a", file: '"notes.txt"' } }]);
  },
);

test("R-24 names at most ten missing files in alphabetical order", async () => {
  const place = folder();
  const names = Array.from({ length: 12 }, (_, i) => `${i + 10}.txt`);
  const { engine } = await setup(
    oneStepFlow("local.r24"),
    {},
    {
      harness: harness(async (request) => {
        for (const name of names.toReversed()) request.onDeleted?.({ path: join(place, name), name });
        return OK;
      }),
    },
  );
  const run = await engine.startRun("local.r24", { project: place });
  expect(run.blockedReason).toBe(
    `Codex deleted ${names
      .slice(0, 10)
      .map((name) => JSON.stringify(name))
      .join(", ")} and 2 more, which were there before this step. The step was stopped.`,
  );
});
