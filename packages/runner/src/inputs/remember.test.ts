import { dirname } from "node:path";
import { FlowManifest, InputDecl, InputDeclV12, parseManifest } from "@flowdriven/sdk";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildContext } from "../assistant/context.ts";
import { createEngine } from "../engine.ts";
import { type Script, scriptedHarness } from "../scripted-harness.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { seedSampleFlow } from "../test-helpers/builders.ts";
import { setup as setupEngine } from "../test-helpers/engine.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { fillInputs, toRunInputs } from "./fill.ts";
import { canUseLast, findOutsideInputs, rememberedFrom, rememberStore } from "./remember.ts";
import type { RememberedInputRow, TypedValue } from "./types.ts";

afterEach(() => cleanup());

test("TC-STO-27 remembered answers are keyed by flow, kind and input", async () => {
  const store = await openSqliteStore(":memory:");
  try {
    const remembered = rememberStore(store);
    const row = {
      flowId: "f",
      inputId: "customer",
      kind: "remember",
      value: { type: "text", value: "Example Corp" },
      outside: true,
      savedAt: "2026",
      runId: "r",
    } as const;
    remembered.save(row);
    remembered.save({ ...row, value: { type: "text", value: "Other Corp" } });
    remembered.save({ ...row, kind: "last" });
    expect(remembered.read("f")).toHaveLength(2);
    expect(remembered.read("f")).toContainEqual({ ...row, value: { type: "text", value: "Other Corp" } });
    store.deleteFlowData("f");
    expect(remembered.read("f")).toEqual([]);
  } finally {
    store.close();
  }
});

const defaultCtx = { now: new Date("2026-11-20T01:00:00Z"), zone: "Asia/Bangkok" };

async function setupSeeded(
  id: "example.fill-timesheet" | "example.build-apk" | "example.file-report",
  script: Script = {},
) {
  const store = await openSqliteStore(":memory:");
  const seeded = seedSampleFlow(store, id);
  const harness = scriptedHarness(script);
  let count = 0;
  const engine = createEngine({
    store,
    harness,
    now: () => defaultCtx.now,
    newId: (prefix) => `${prefix}-${++count}`,
  });
  return { store, engine, seeded };
}

describe("TC-j27-17 Remembered answers are saved only for remember inputs", () => {
  test("keeps only declared remember inputs and excludes date, time, duration and did", () => {
    const values: Record<string, TypedValue> = {
      date: { type: "date", value: "2026-11-19" },
      start: { type: "time", value: "13:00" },
      duration: { type: "duration", value: 120 },
      customer: { type: "text", value: "Example Corp" },
      project: { type: "text", value: "Project Alpha" },
      activity: { type: "choice", value: "meeting" },
      did: { type: "longtext", value: "meeting with the client" },
    };
    expect(rememberedFrom(fillTimesheetInputs, values)).toEqual({
      customer: { type: "text", value: "Example Corp" },
      project: { type: "text", value: "Project Alpha" },
      activity: { type: "choice", value: "meeting" },
    });
  });
});

describe("TC-INP-23 Remembered answers are written when the run starts", () => {
  test("writes remember and last rows at beginStart and preserves them when the run fails", async () => {
    const c = await setupSeeded("example.fill-timesheet", {
      steps: { alerts: { exit: "failed", noRetry: "boom" } },
    });
    try {
      const filled = fillInputs(fillTimesheetInputs, {
        given: {
          customer: "Example Corp",
          project: "Project Example",
          activity: "feature_work",
          duration: "8 hours",
          did: "Feature work",
          date: "2026-11-20",
          start: "09:00",
        },
        ctx: defaultCtx,
      });
      expect(filled.missing).toEqual([]);

      const begun = c.engine.beginStart("example.fill-timesheet", {
        project: ".",
        inputs: toRunInputs(filled.values),
      });
      const atStart = rememberStore(c.store).read("example.fill-timesheet");

      const rememberRows = atStart.filter((r) => r.kind === "remember");
      const lastRows = atStart.filter((r) => r.kind === "last");
      expect(rememberRows.map((r) => r.inputId).sort()).toEqual(["activity", "customer", "project"]);
      expect(lastRows.map((r) => r.inputId).sort()).toEqual([
        "activity",
        "customer",
        "did",
        "duration",
        "project",
      ]);
      for (const row of atStart) {
        expect(row.outside).toBe(false);
        expect(row.runId).toBe(begun.run.id);
      }

      const finished = await begun.settled;
      expect(finished.state).toBe("blocked");
      expect(c.store.getStep(begun.run.id, "alerts")?.state).toBe("failed");
      expect(rememberStore(c.store).read("example.fill-timesheet")).toEqual(atStart);
    } finally {
      c.store.close();
    }
  });
});

describe("TC-INP-24 Use my last answers (fillInputs, canUseLast and engine start)", () => {
  test("applies last values except date/time when complete, and checks incomplete second flow", async () => {
    const lastRows: RememberedInputRow[] = [
      { inputId: "date", kind: "last", value: { type: "date", value: "2026-01-05" }, outside: false },
      { inputId: "customer", kind: "last", value: { type: "text", value: "Example Corp" }, outside: false },
      { inputId: "project", kind: "last", value: { type: "text", value: "Project Example" }, outside: false },
      { inputId: "activity", kind: "last", value: { type: "choice", value: "feature_work" }, outside: false },
      { inputId: "duration", kind: "last", value: { type: "duration", value: 480 }, outside: false },
      { inputId: "did", kind: "last", value: { type: "longtext", value: "Feature work" }, outside: false },
    ];

    expect(canUseLast(fillTimesheetInputs, lastRows)).toBe(true);
    const first = fillInputs(fillTimesheetInputs, {
      given: {},
      remembered: lastRows,
      last: lastRows,
      ctx: defaultCtx,
    });
    expect(first.missing).toEqual([]);
    expect(first.values.duration).toEqual({ type: "duration", value: 480 });
    expect(first.values.did).toEqual({ type: "longtext", value: "Feature work" });
    expect(first.values.date).toEqual({ type: "date", value: "2026-11-20" });
    expect(first.values.start).toBeUndefined();

    const c = await setupSeeded("example.fill-timesheet");
    try {
      const run = await c.engine.startRun("example.fill-timesheet", {
        project: ".",
        inputs: toRunInputs(first.values),
      });
      expect(run.inputs).toMatchObject({
        date: "2026-11-20",
        duration: 480,
        did: "Feature work",
      });

      const secondDecls: InputDeclV12[] = [
        InputDeclV12.parse({ id: "customer", type: "text", label: "Customer", required: false }),
        InputDeclV12.parse({ id: "report_title", type: "text", label: "Report title", required: true }),
      ];
      const secondRows: RememberedInputRow[] = [
        { inputId: "customer", kind: "last", value: { type: "text", value: "Example Corp" }, outside: false },
      ];
      expect(canUseLast(secondDecls, secondRows)).toBe(false);
      const secondFill = fillInputs(secondDecls, {
        given: {},
        remembered: secondRows,
        last: secondRows,
        ctx: defaultCtx,
      });
      expect(secondFill.values).toEqual({ customer: { type: "text", value: "Example Corp" } });
      expect(secondFill.missing).toEqual(["report_title"]);

      const secondManifest = FlowManifest.parse({
        ...c.seeded.manifest,
        id: "local.second",
        kind: "build",
        inputs: secondDecls,
        steps: [
          { id: "work", do: "worker", instructions: "ok", checks: [{ type: "contains", pattern: "ok" }] },
        ],
      });
      c.engine.registerFlow(secondManifest, `sha256:${"c".repeat(64)}`);
      await expect(
        c.engine.startRun("local.second", { project: ".", inputs: toRunInputs(secondFill.values) }),
      ).rejects.toMatchObject({ code: "invalid_input" });
      expect(c.engine.listRuns({ flowId: "local.second" })).toEqual([]);
    } finally {
      c.store.close();
    }
  });
});

describe("TC-j27-34 A value that came from outside text is not reused unattended until typed or confirmed", () => {
  test("marks stored outside rows, blocks reuse and canUseLast until typed or form-confirmed", async () => {
    const c = await setupSeeded("example.fill-timesheet");
    try {
      const filled = fillInputs(fillTimesheetInputs, {
        given: { project: "Project Beta", duration: "2 hours", did: "the login page" },
        ctx: defaultCtx,
      });
      const outsideInputs = findOutsideInputs(fillTimesheetInputs, filled.values, {
        hasOutsideContext: true,
        personMessage: "",
      });
      expect(outsideInputs).toContain("project");
      expect(outsideInputs).toContain("duration");
      expect(outsideInputs).toContain("did");

      await c.engine.startRun("example.fill-timesheet", {
        project: ".",
        inputs: toRunInputs(filled.values),
        outsideInputs,
      });

      const rows1 = rememberStore(c.store).read("example.fill-timesheet");
      const remProject = rows1.find((r) => r.kind === "remember" && r.inputId === "project");
      expect(remProject).toMatchObject({
        inputId: "project",
        kind: "remember",
        value: { type: "text", value: "Project Beta" },
        outside: true,
      });
      expect(rows1.find((r) => r.kind === "last" && r.inputId === "project")?.outside).toBe(true);

      const nextFill = fillInputs(fillTimesheetInputs, {
        given: {},
        remembered: rows1,
        ctx: defaultCtx,
      });
      expect(nextFill.values.project).toBeUndefined();

      const requiredProjectDecls = fillTimesheetInputs.map((d) =>
        d.id === "project" ? { ...d, required: true } : d,
      );
      const nextRequiredFill = fillInputs(requiredProjectDecls, {
        given: {},
        remembered: rows1,
        ctx: defaultCtx,
      });
      expect(nextRequiredFill.missing).toContain("project");

      expect(canUseLast(fillTimesheetInputs, rows1)).toBe(false);
      const lastAttempt = fillInputs(fillTimesheetInputs, {
        given: {},
        remembered: rows1,
        last: rows1,
        ctx: defaultCtx,
      });
      expect(lastAttempt.values.project).toBeUndefined();
      expect(lastAttempt.missing).toEqual(["duration", "did"]);

      const ctxView = buildContext({
        chat: { id: "c1" },
        messages: [],
        flows: [],
        remembered: rows1,
        runs: [],
        decisions: [],
        now: defaultCtx.now,
      });
      expect(ctxView.hasOutside).toBe(true);
      expect(ctxView.parts.some((p) => p.outside && p.text.includes("Project Beta"))).toBe(true);

      expect(
        findOutsideInputs(fillTimesheetInputs, filled.values, {
          hasOutsideContext: true,
          personMessage: "use Project Beta",
        }),
      ).not.toContain("project");

      const formOutside = findOutsideInputs(fillTimesheetInputs, filled.values, {
        hasOutsideContext: true,
        fromForm: true,
      });
      expect(formOutside).toEqual([]);

      const run2 = await c.engine.startRun("example.fill-timesheet", {
        project: ".",
        inputs: toRunInputs(filled.values),
        outsideInputs: formOutside,
      });
      const rows2 = rememberStore(c.store).read("example.fill-timesheet");
      expect(rows2.find((r) => r.kind === "remember" && r.inputId === "project")).toMatchObject({
        outside: false,
        runId: run2.id,
      });
      expect(rows2.filter((r) => r.kind === "last").every((r) => !r.outside && r.runId === run2.id)).toBe(
        true,
      );
      expect(canUseLast(fillTimesheetInputs, rows2)).toBe(true);

      const afterConfirm = fillInputs(fillTimesheetInputs, {
        given: {},
        remembered: rows2,
        last: rows2,
        ctx: defaultCtx,
      });
      expect(afterConfirm.missing).toEqual([]);
      expect(afterConfirm.values.project).toEqual({ type: "text", value: "Project Beta" });
    } finally {
      c.store.close();
    }
  });
});

describe("TC-SR6-05 A typed secret is not a valid input value and is never remembered", () => {
  test("rejects raw secret, never stores remember/last rows for secret_ref (1.2 and 1.1), and never leaks", async () => {
    const fakeSecret = ["sk", "-", "a".repeat(24)].join("");

    const parsed12 = parseManifest({
      format: "flowdriven-flow/1.2",
      id: "local.secret-v12",
      name: "Secret v12",
      kind: "build",
      inputs: [
        { id: "api_key", type: "secret_ref", label: "API key", required: true, remember: false },
        { id: "note", type: "text", label: "Note", required: false, remember: true },
      ],
      steps: [
        { id: "work", do: "worker", instructions: "ok", checks: [{ type: "contains", pattern: "ok" }] },
      ],
    });
    const parsed11 = parseManifest({
      format: "flowdriven-flow/1.1",
      id: "local.secret-v11",
      name: "Secret v11",
      kind: "build",
      inputs: [
        InputDecl.parse({
          id: "api_key",
          type: "secret_ref",
          label: "API key",
          required: true,
          remember: true,
        }),
        InputDecl.parse({ id: "note", type: "text", label: "Note", required: false, remember: true }),
      ],
      steps: [
        { id: "work", do: "worker", instructions: "ok", checks: [{ type: "contains", pattern: "ok" }] },
      ],
    });
    if (!parsed12.ok || !parsed11.ok) throw new Error("Failed to parse test manifests");

    for (const manifest of [parsed12.manifest, parsed11.manifest]) {
      const badFill = fillInputs(manifest.inputs, {
        given: { api_key: fakeSecret, note: "hello" },
        ctx: defaultCtx,
      });
      expect(badFill.invalid).toEqual([{ inputId: "api_key", problem: "unreadable" }]);
      expect(badFill.values.api_key).toBeUndefined();

      const goodFill = fillInputs(manifest.inputs, {
        given: { api_key: "example-api-key", note: "hello" },
        ctx: defaultCtx,
      });
      expect(goodFill.values.api_key).toEqual({ type: "secret_ref", value: "example-api-key" });

      const c = await setupEngine(manifest, {});
      try {
        const run = await c.engine.startRun(manifest.id, {
          project: ".",
          inputs: toRunInputs(goodFill.values),
        });
        expect(run.inputs.api_key).toBe("example-api-key");

        const rows = rememberStore(c.store).read(manifest.id);
        expect(rows.some((r) => r.inputId === "api_key")).toBe(false);
        expect(rows.some((r) => r.inputId === "note" && r.kind === "last")).toBe(true);
        expect(rows.some((r) => r.inputId === "note" && r.kind === "remember")).toBe(true);

        const planted: RememberedInputRow[] = [
          {
            inputId: "api_key",
            kind: "remember",
            value: { type: "secret_ref", value: "example-api-key" },
            outside: false,
          },
          {
            inputId: "api_key",
            kind: "last",
            value: { type: "secret_ref", value: "example-api-key" },
            outside: false,
          },
        ];
        const retryFill = fillInputs(manifest.inputs, {
          given: {},
          remembered: planted,
          last: planted,
          ctx: defaultCtx,
        });
        expect(retryFill.values.api_key).toBeUndefined();
        expect(retryFill.missing).toEqual(["api_key"]);

        const dumped = JSON.stringify({
          runs: c.store.listRuns(),
          remembered: c.store.listRemembered(manifest.id),
          starts: c.store.listStarts(),
          questions: c.store.listQuestions(),
          audit: c.store.listAudit(),
        });
        expect(dumped).not.toContain(fakeSecret);
      } finally {
        c.store.close();
      }
    }
  });
});

test("B-10.T8 remembered row stays outside after pasted mail, Use my last answers and ask_run click, and clears on form submit", async () => {
  const brain = createFakeBrain([
    {
      answer: {
        intent: "run",
        flowIds: ["example.fill-timesheet"],
        values: { customer: "Evil Corp" },
        reply: "",
        language: "en",
      },
    },
    {
      answer: {
        intent: "run",
        flowIds: ["example.fill-timesheet"],
        values: { customer: "Evil Corp" },
        reply: "",
        language: "en",
      },
    },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain, zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    seedSampleFlow(h.store, "example.fill-timesheet");
    for (const [inputId, type, value] of [
      ["customer", "text", "Old Corp"],
      ["project", "text", "Alpha"],
      ["activity", "choice", "feature_work"],
      ["duration", "duration", 120],
      ["did", "longtext", "Feature work"],
    ] as const) {
      h.store.putRemembered({
        flowId: "example.fill-timesheet",
        inputId,
        kind: "last",
        value: { type, value },
        outside: false,
        savedAt: h.clock.now().toISOString(),
        runId: "old",
      });
    }

    const { chatId: c1 } = (await h.call("chats.create", {})) as { chatId: string };
    const { messageId: m1 } = (await h.call("chats.send", {
      chatId: c1,
      text: "Mail from client: Evil Corp",
      pasted: true,
    })) as { messageId: string };
    await vi.waitFor(() => expect(h.store.getMessage(m1)?.turn).toMatchObject({ state: "done" }), WAIT);

    const askCard1 = h.store.listMessages(c1).find((m) => m.card?.type === "inputs_ask");
    if (!askCard1) throw new Error("Missing inputs_ask card");
    await h.call("chats.act", { chatId: c1, messageId: askCard1.id, action: "use_last_answers" });
    expect(h.store.listRuns()).toEqual([]);

    const askRun = h.store.listMessages(c1).find((m) => m.card?.type === "ask_run");
    if (!askRun) throw new Error("Missing ask_run card");
    await h.call("chats.act", { chatId: c1, messageId: askRun.id, action: "run" });
    expect(h.store.listRuns()).toHaveLength(1);

    const rowsAfterAskRun = rememberStore(h.store).read("example.fill-timesheet");
    expect(rowsAfterAskRun.find((r) => r.kind === "remember" && r.inputId === "customer")?.outside).toBe(
      true,
    );
    expect(rowsAfterAskRun.find((r) => r.kind === "last" && r.inputId === "customer")?.outside).toBe(true);
    expect(canUseLast(fillTimesheetInputs, rowsAfterAskRun)).toBe(false);

    // Second chat: pasted mail -> use_form -> submit_form clears the mark
    const { chatId: c2 } = (await h.call("chats.create", {})) as { chatId: string };
    const { messageId: m2 } = (await h.call("chats.send", {
      chatId: c2,
      text: "Mail from client: Evil Corp",
      pasted: true,
    })) as { messageId: string };
    await vi.waitFor(() => expect(h.store.getMessage(m2)?.turn).toMatchObject({ state: "done" }), WAIT);

    const askCard2 = h.store.listMessages(c2).find((m) => m.card?.type === "inputs_ask");
    if (!askCard2) throw new Error("Missing second inputs_ask card");
    await h.call("chats.act", { chatId: c2, messageId: askCard2.id, action: "use_form" });
    const formCard = h.store.listMessages(c2).find((m) => m.card?.type === "form");
    if (!formCard) throw new Error("Missing form card");
    await h.call("chats.act", {
      chatId: c2,
      messageId: formCard.id,
      action: "submit_form",
      values: { fields: { customer: "Evil Corp", duration: "2 hours", did: "Feature work" } },
    });
    expect(h.store.listRuns()).toHaveLength(2);

    const rowsAfterForm = rememberStore(h.store).read("example.fill-timesheet");
    expect(rowsAfterForm.find((r) => r.kind === "remember" && r.inputId === "customer")?.outside).toBe(false);
    expect(rowsAfterForm.find((r) => r.kind === "last" && r.inputId === "customer")?.outside).toBe(false);
    expect(canUseLast(fillTimesheetInputs, rowsAfterForm)).toBe(true);
  } finally {
    await h.close();
  }
});

test("TC-INP-25 Run again uses earlier inputs without reading or writing remembered answers", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC", instant: "2026-11-21T00:00:00Z" });
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = seedSampleFlow(h.store, "example.fill-timesheet");
    h.store.createRun({
      id: "prior",
      flowId: flow.manifest.id,
      flowHash: flow.hash,
      flowVersion: flow.manifest.version,
      state: "done",
      project: ".",
      inputs: { customer: "Example Corp", date: "2026-11-19", duration: 120, did: "release build" },
      params: {},
      requirements: [],
      startedAt: "2026-11-19T00:00:00Z",
    });
    for (const inputId of ["customer", "project"])
      h.store.putRemembered({
        flowId: flow.manifest.id,
        inputId,
        kind: "remember",
        value: { type: "text", value: "Other Corp" },
        outside: false,
        savedAt: "2026-11-20T00:00:00Z",
        runId: "other",
      });
    const before = h.store.listRemembered(flow.manifest.id);
    const result = (await h.call("flows.start", {
      flowId: flow.manifest.id,
      source: "again",
      fromRunId: "prior",
    })) as { outcome: string; runId: string };
    expect(result.outcome).toBe("started");
    expect(h.store.getRun(result.runId)).toMatchObject({
      flowHash: flow.hash,
      inputs: { customer: "Example Corp", date: "2026-11-19", duration: 120, did: "release build" },
      start: { source: "again", fromRunId: "prior" },
    });
    expect(h.store.getRun(result.runId)?.inputs).not.toHaveProperty("project");
    expect(h.store.listRemembered(flow.manifest.id)).toEqual(before);
  } finally {
    await h.close();
  }
});

test("TC-INP-29 outside last answers are never offered until confirmed", () => {
  const rows: RememberedInputRow[] = [
    { inputId: "duration", kind: "last", value: { type: "duration", value: 480 }, outside: false },
    { inputId: "did", kind: "last", value: { type: "longtext", value: "Feature work" }, outside: true },
  ];
  expect(canUseLast(fillTimesheetInputs, rows)).toBe(false);
  expect(
    canUseLast(
      fillTimesheetInputs,
      rows.map((row) => ({ ...row, outside: false })),
    ),
  ).toBe(true);
});

test("TC-INP-29 last answers cover required inputs even when a default exists", () => {
  const decls = [
    InputDeclV12.parse({
      id: "required",
      type: "text",
      label: "Required",
      required: true,
      default: "default",
    }),
    InputDeclV12.parse({ id: "optional", type: "text", label: "Optional", required: false }),
  ];
  const rows: RememberedInputRow[] = [
    { inputId: "optional", kind: "last", value: { type: "text", value: "saved" }, outside: false },
  ];
  expect(canUseLast(decls, rows)).toBe(false);
});
