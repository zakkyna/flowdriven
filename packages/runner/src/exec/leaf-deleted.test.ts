import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test, vi } from "vitest";
import { digestCall } from "../connectors/grants.ts";
import type { StepRequest, StepResult } from "../harness.ts";
import { SpendingPausedError } from "../keeper/kept-harness.ts";
import { scriptedHarness } from "../scripted-harness.ts";
import { setup } from "../test-helpers/engine.ts";
import { gate, OK, oneStepFlow } from "../test-helpers/flows.ts";
import { fileStamp, unchangedMadeFiles } from "./deleted-files.ts";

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

/** What the Codex adapter does when Codex reports a file it wrote. */
function make(request: StepRequest, path: string, text: string) {
  writeFileSync(path, text);
  const stamp = fileStamp(path);
  if (stamp) request.madeFiles?.set(path, stamp);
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

test("R-28 carries unchanged files made by a failed try into Try again", async () => {
  const place = folder();
  const path = join(place, "made.txt");
  const runStep = vi.fn(async (request: StepRequest) => {
    if (request.attempt === 1) {
      make(request, path, "made here");
      throw new Error("try again");
    }
    expect(request.madeFiles?.has(path)).toBe(true);
    return OK;
  });
  const { engine, store } = await setup(
    oneStepFlow("local.r28", { retry: 1 }),
    {},
    { harness: harness(runStep) },
  );
  const run = await engine.startRun("local.r28", { project: place });
  expect(run.state).toBe("done");
  expect(runStep).toHaveBeenCalledTimes(2);
  expect(store.getStep(run.id, "a")?.madeFiles).toHaveLength(1);
});

test.each([
  ["during the check", "deletes it in the next try"],
  ["during the check", "deletes it after Try again"],
  ["after the step took it away again", "deletes it in the next try"],
  ["while the next try works", "deletes it after Try again"],
  ["never", "deletes it in the next try"],
  ["never", "deletes it after Try again"],
  ["never, but the step wrote it again", "deletes it after Try again"],
] as const)("R-30 the person changes a file of the step %s and Codex %s", async (when, later) => {
  const place = folder();
  const path = join(place, "notes.md");
  const mine = when.startsWith("never");
  let again = false;
  let tries = 0;
  const own: (boolean | undefined)[] = [];
  const runStep = vi.fn(async (request: StepRequest) => {
    tries++;
    if (tries === 1) {
      make(request, path, "agent");
      if (when === "after the step took it away again") rmSync(path);
    } else if (later === "deletes it in the next try" ? tries === 2 : again) {
      own.push(request.madeFiles?.has(path));
      if (!request.madeFiles?.has(path)) request.onDeleted?.({ path, name: "notes.md" });
      rmSync(path);
    } else if (when === "while the next try works") writeFileSync(path, "the person's own words");
    else if (when === "never, but the step wrote it again") make(request, path, "agent, second version");
    return OK;
  });
  const flow = oneStepFlow("local.r30", { retry: 0 });
  const step = flow.steps[0];
  if (!step || !("do" in step)) throw new Error("worker missing");
  flow.requirements = [
    { id: "cli", type: "cli_tool", commands: ["check"], required: true, sensitive: false, why: "Check" },
  ];
  step.uses = ["cli"];
  step.checks = [{ type: "command", cmd: "check", args: [], required: true }];
  const { engine, store } = await setup(
    flow,
    {},
    {
      harness: { ...harness(runStep), replan: async () => ({ instructions: "Say x again" }) },
      runCommand: async () => {
        if (tries === 1 && !mine && when !== "while the next try works")
          writeFileSync(path, "the person's own words");
        return own.length ? { code: 0, stderr: "" } : { code: 1, stderr: "failed" };
      },
    },
  );
  let run = await engine.startRun("local.r30", { project: place });
  if (later === "deletes it after Try again") {
    expect(run.state).toBe("blocked");
    expect(tries).toBe(2);
    again = true;
    run = await engine.resumeRun(run.id);
  }
  expect(own).toEqual([mine]);
  expect(run.state).toBe(mine ? "done" : "blocked");
  if (!mine) expect(run.blockedReason).toContain("notes.md");
  expect(deletions(store, run.id)).toHaveLength(mine ? 0 : 1);
});

test.each([true, false])(
  "R-30 looks at the files again after a spending pause (edited: %s)",
  async (edit) => {
    const place = folder();
    const path = join(place, "notes.md");
    const own: (boolean | undefined)[] = [];
    const runStep = vi.fn(async (request: StepRequest) => {
      own.push(request.madeFiles?.has(path));
      if (own.length === 1) {
        make(request, path, "agent");
        throw new SpendingPausedError();
      }
      return OK;
    });
    const { engine } = await setup(
      oneStepFlow("local.r30-pause"),
      {},
      {
        harness: harness(runStep),
        spending: {
          check: () => "ok",
          checkFresh: async () => "ok" as const,
          opened: async () => {
            if (edit) writeFileSync(path, "the person's own words");
          },
          sweep: () => {},
          raised: () => {},
        },
      },
    );
    expect((await engine.startRun("local.r30-pause", { project: place })).state).toBe("done");
    expect(own).toEqual([false, !edit]);
  },
);

test("R-28 restores made files when resumeRun retries a fully failed step", async () => {
  const place = folder();
  const path = join(place, "made.txt");
  const runStep = vi.fn(async (request: StepRequest) => {
    if (runStep.mock.calls.length === 1) {
      make(request, path, "made here");
      throw new Error("failed try");
    }
    expect(request.madeFiles?.has(path)).toBe(true);
    return OK;
  });
  const { engine } = await setup(oneStepFlow("local.r28-resume"), {}, { harness: harness(runStep) });
  const run = await engine.startRun("local.r28-resume", { project: place });
  expect(run.state).toBe("blocked");
  expect((await engine.resumeRun(run.id)).state).toBe("done");
  expect(runStep).toHaveBeenCalledTimes(2);
});

test("R-28 keeps only unchanged regular files when restoring saved paths", () => {
  const place = folder();
  const unchanged = join(place, "unchanged.txt");
  const changed = join(place, "changed.txt");
  const missing = join(place, "missing.txt");
  const directory = join(place, "directory");
  const link = join(place, "link");
  const replaced = join(place, "replaced.txt");
  for (const file of [unchanged, changed, replaced]) writeFileSync(file, "before");
  mkdirSync(directory);
  symlinkSync(unchanged, link);
  const saved = () =>
    [unchanged, changed, replaced, missing, directory, link].flatMap((path) => {
      const stamp = fileStamp(path);
      return stamp ? [{ path, stamp }] : [];
    });
  const before = saved();
  expect(before.map(({ path }) => path)).toEqual([unchanged, changed, replaced]);
  // As long as before, so only the time tells.
  writeFileSync(changed, "edited");
  // Another file with the same length and the same time, so only the file itself tells.
  const { atime, mtime } = statSync(replaced);
  utimesSync(replaced, atime, mtime);
  const [, , stamped] = saved();
  const other = join(place, "other.txt");
  writeFileSync(other, "theirs");
  utimesSync(other, atime, mtime);
  renameSync(other, replaced);
  expect([...unchangedMadeFiles([...before.slice(0, 2), ...(stamped ? [stamped] : [])]).keys()]).toEqual([
    unchanged,
  ]);
});

test("R-34 an edit that keeps the length and the time of a file is still an edit", () => {
  const path = join(folder(), "song.txt");
  writeFileSync(path, "before");
  utimesSync(path, 100, 100);
  const stamp = fileStamp(path) ?? "";
  expect([...unchangedMadeFiles([{ path, stamp }]).keys()]).toEqual([path]);
  writeFileSync(path, "edited");
  utimesSync(path, 100, 100);
  expect(statSync(path).mtimeMs).toBe(100_000);
  expect(unchangedMadeFiles([{ path, stamp }]).size).toBe(0);
});

test("R-28 leaves madeFiles undefined when a step creates no files", async () => {
  const place = folder();
  const { engine, store } = await setup(
    oneStepFlow("local.r28-empty"),
    {},
    { harness: harness(async () => OK) },
  );
  const run = await engine.startRun("local.r28-empty", { project: place });
  expect(store.getStep(run.id, "a")?.madeFiles).toBeUndefined();
});

test.each([false, true])("R-28 carries files across a result sign-off retry (edited: %s)", async (edit) => {
  const place = folder();
  const path = join(place, "made.txt");
  const flow = oneStepFlow(`local.r28-result-${edit}`, { retry: 1 });
  const step = flow.steps[0];
  if (!step || !("do" in step) || step.do !== "worker") throw new Error("worker missing");
  step.checks = [{ type: "user", required: true }];
  const runStep = vi.fn(async (request: StepRequest) => {
    if (request.attempt === 1) {
      make(request, path, "made");
      return OK;
    }
    expect(request.madeFiles?.has(path)).toBe(!edit);
    return OK;
  });
  const { engine, store } = await setup(flow, {}, { harness: harness(runStep) });
  const run = await engine.startRun(flow.id, { project: place });
  const approval = store.listApprovals({ runId: run.id }).at(0);
  if (!approval) throw new Error("result approval missing");
  if (edit) writeFileSync(path, "edited to a longer size");
  expect((await engine.beginDecide(approval.id, "another_way", { text: "Try again" }).settled).state).toBe(
    "waiting_approval",
  );
  expect(runStep).toHaveBeenCalledTimes(2);
});

test("R-28 carries files across a held call that is approved", async () => {
  const place = folder();
  const path = join(place, "made.txt");
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.r28-held",
    name: "Held file",
    kind: "build",
    requirements: [{ id: "mail", type: "mcp_server", ref: "connector:gmail", tools: ["delete_draft"] }],
    steps: [
      {
        id: "a",
        do: "worker",
        instructions: "Say x",
        retry: 1,
        uses: ["mail"],
        outputs: [{ id: "draft", type: "text" }],
        checks: [{ type: "contains", pattern: "x" }],
      },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const input = { id: "draft-1" };
  const hold = {
    requirementId: "mail",
    tool: "delete_draft",
    input,
    digest: digestCall("delete_draft", input),
    action: "delete" as const,
  };
  let calls = 0;
  const runStep = vi.fn(async (request: StepRequest) => {
    calls++;
    if (calls === 1) {
      make(request, path, "made");
      return { ...OK, hold };
    }
    expect(request.madeFiles?.has(path)).toBe(true);
    return OK;
  });
  const { engine, store } = await setup(parsed.manifest, {}, { harness: harness(runStep) });
  const run = await engine.startRun(parsed.manifest.id, { project: place });
  const approval = store.listApprovals({ runId: run.id }).at(0);
  if (!approval) throw new Error("held call approval missing");
  expect((await engine.decide(approval.id, "approve")).state).toBe("done");
  expect(runStep).toHaveBeenCalledTimes(2);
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
