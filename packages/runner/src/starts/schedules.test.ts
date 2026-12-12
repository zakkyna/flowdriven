import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import type { RunRow } from "../storage.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { nextSlot, setSchedule } from "./schedules.ts";

test("TC-j21-19 next schedule times use the person's zone and are strictly after now", () => {
  expect(
    nextSlot({ type: "weekdays", time: "17:00" }, new Date("2026-11-21T02:00:00Z"), "Asia/Bangkok"),
  ).toBe("2026-11-23T10:00:00.000Z");
  expect(nextSlot({ type: "daily", time: "00:30" }, new Date("2026-11-20T17:45:00Z"), "Asia/Bangkok")).toBe(
    "2026-11-21T17:30:00.000Z",
  );
  expect(
    nextSlot(
      { type: "weekly", day: "mon", time: "08:00" },
      new Date("2026-10-23T10:00:00Z"),
      "Europe/Amsterdam",
    ),
  ).toBe("2026-10-26T07:00:00.000Z");
  expect(nextSlot({ type: "weekdays", time: "17:00" }, new Date("2026-11-20T17:00:00Z"), "UTC")).toBe(
    "2026-11-23T17:00:00.000Z",
  );
});

test("TC-STR-25 next schedule slot is calculated in the supplied zone", () => {
  const now = new Date("2026-11-19T09:00:00Z");
  expect(nextSlot({ type: "weekdays", time: "17:00" }, now, "Asia/Bangkok")).toBe("2026-11-19T10:00:00.000Z");
  expect(nextSlot({ type: "weekly", day: "fri", time: "17:00" }, now, "Asia/Bangkok")).toBe(
    "2026-11-20T10:00:00.000Z",
  );
  expect(nextSlot({ type: "daily", time: "00:30" }, now, "Asia/Bangkok")).toBe("2026-11-19T17:30:00.000Z");
  expect(nextSlot({ type: "after", afterFlowId: "example.build-apk" }, now, "Asia/Bangkok")).toBeUndefined();
  expect(nextSlot({ type: "manual" }, now, "Asia/Bangkok")).toBeUndefined();
  expect(nextSlot({ type: "weekdays", time: "17:00" }, now, "UTC")).toBe("2026-11-19T17:00:00.000Z");
  const later = new Date("2026-11-20T10:30:00Z");
  expect(nextSlot({ type: "weekdays", time: "17:00" }, later, "Asia/Bangkok")).toBe(
    "2026-11-23T10:00:00.000Z",
  );
  expect(nextSlot({ type: "weekly", day: "fri", time: "17:00" }, later, "Asia/Bangkok")).toBe(
    "2026-11-27T10:00:00.000Z",
  );
});

test("TC-j21-17 TC-j28-42 TC-j28-44 TC-STR-15 schedule writes have no first-run side effects", async () => {
  const store = await openSqliteStore(":memory:");
  try {
    const { manifest, hash } = flowWithRules(store, [], { id: "example.scheduled", name: "Scheduled" });
    store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const now = () => new Date("2026-11-23T00:00:00.000Z");
    for (const schedule of [
      { type: "daily", time: "17:00", whenItsTime: "ask" },
      { type: "weekly", day: "mon", time: "17:00", whenItsTime: "ask" },
    ] as const) {
      setSchedule({ store, now }, { flowId: manifest.id, hash, schedule, by: "window" });
      expect(store.getSchedule(manifest.id)).toMatchObject({ type: schedule.type });
      expect(store.listRuns()).toEqual([]);
      expect(store.listStarts()).toEqual([]);
      expect(store.listQuestions()).toEqual([]);
      expect(store.listChats()).toEqual([]);
    }
    expect(store.listAudit().filter((row) => row.kind === "schedule_changed")).toHaveLength(2);
  } finally {
    store.close();
  }
});

test("TC-j28-44 TC-STR-15 terminal runs leave their schedule and audit unchanged", async () => {
  const store = await openSqliteStore(":memory:");
  try {
    const { manifest, hash } = flowWithRules(store, [], { id: "example.scheduled", name: "Scheduled" });
    store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: "2026-11-23T00:00:00.000Z",
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const now = () => new Date("2026-11-23T00:00:00.000Z");
    setSchedule(
      { store, now },
      { flowId: manifest.id, hash, schedule: { type: "weekly", day: "mon", time: "17:00" }, by: "window" },
    );
    const saved = store.getSchedule(manifest.id);
    const scheduleAudit = store.listAudit().filter((row) => row.kind === "schedule_changed");
    const states = ["blocked", "failed", "stopped"] as const;
    for (const [index, state] of states.entries()) {
      const run: RunRow = {
        id: `schedule-run-${index}`,
        flowId: manifest.id,
        flowHash: hash,
        flowVersion: manifest.version,
        state: "running",
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: now().toISOString(),
        start: { source: "schedule", slotAt: now().toISOString() },
      };
      store.createRun(run);
      store.updateRun(run.id, { state });
      expect(store.getSchedule(manifest.id)).toEqual(saved);
      expect(store.listAudit().filter((row) => row.kind === "schedule_changed")).toEqual(scheduleAudit);
    }
  } finally {
    store.close();
  }
});

test("TC-j21-21 TC-j28-24 TC-STR-16 older slots are recorded before the latest wake slot", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.wake", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: r.clock.now().toISOString(),
      cursorAt: r.clock.now().toISOString(),
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(26 * 3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts().filter((row) => row.flowId === manifest.id)).toMatchObject([
      { outcome: "missed", reason: "too_old", slotAt: "2026-11-11T10:00:00.000Z" },
      { outcome: "started", slotAt: "2026-11-12T10:00:00.000Z" },
    ]);
  } finally {
    r.store.close();
  }
});

test("TC-j28-26 a backward clock records a missed start and starts nothing", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.clock-back", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: r.clock.now().toISOString(),
      cursorAt: r.clock.now().toISOString(),
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(-3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([{ outcome: "missed", reason: "clock_changed" }]);
    expect(r.runsOf(manifest.id)).toEqual([]);
  } finally {
    r.store.close();
  }
});

test("TC-j28-36 TC-j24-29 TC-STR-32 a waiting run skips the scheduled slot and links the run", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.busy-slot", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.store.createRun({
      id: "waiting-run",
      flowId: manifest.id,
      flowHash: r.hashOf(manifest.id),
      flowVersion: manifest.version,
      state: "waiting_approval",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
    });
    r.clock.advance(3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([
      {
        outcome: "skipped",
        reason: "still_running",
        runId: "waiting-run",
        slotAt: "2026-11-11T10:00:00.000Z",
      },
    ]);
    expect(r.runsOf(manifest.id)).toHaveLength(1);
  } finally {
    r.store.close();
  }
});

test("TC-j12-12 TC-SR8-05 TC-STR-19 permission off records the due slot and does not replay it", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.permission-slot", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.store.putSetting("agentPermission", "off");
    r.clock.advance(3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([
      { outcome: "missed", reason: "permission_off", slotAt: "2026-11-11T10:00:00.000Z" },
    ]);
    expect(r.store.listAudit().filter((e) => e.kind === "start_requested")).toMatchObject([
      { detail: { outcome: "missed", reason: "permission_off" } },
    ]);
    r.store.putSetting("agentPermission", "on");
    r.clock.advance(600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toHaveLength(1);
    expect(r.runsOf(manifest.id)).toEqual([]);
    r.clock.advance(23 * 3_600_000 + 50 * 60_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([
      { outcome: "missed", reason: "permission_off" },
      { outcome: "started" },
    ]);
  } finally {
    r.store.close();
  }
});

test("TC-STR-17 TC-j28-23 scheduled question distinguishes on-time and late leads", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  for (const [age, key] of [
    [20_000, "chat.itsTime"],
    [120_000, "chat.itsTime"],
    [120_001, "chat.dueAt"],
  ] as const) {
    const h = await createServiceHarness(dirname(tempPath()), {
      instant: "2026-11-19T10:00:00Z",
      zone: "UTC",
    });
    try {
      h.store.putSetting("agentPermission", "on");
      seedSampleFlow(h.store, "example.fill-timesheet");
      const slotAt = new Date(h.clock.now().getTime() - age).toISOString();
      const result = h.service.starts.request("example.fill-timesheet", "schedule", { slotAt });
      if (result.outcome !== "asked") throw new Error("Expected inputs question");
      expect(h.store.listMessages(result.chatId).some((row) => row.line?.key === key)).toBe(true);
    } finally {
      await h.close();
    }
  }
});

test("TC-STR-18 a later scheduled slot skips an open question", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-19T10:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = seedSampleFlow(h.store, "example.fill-timesheet");
    setSchedule(
      { store: h.store, now: h.clock.now },
      { flowId: flow.manifest.id, hash: flow.hash, schedule: { type: "daily", time: "10:00" }, by: "window" },
    );
    const first = h.service.starts.request("example.fill-timesheet", "schedule", {
      slotAt: h.clock.now().toISOString(),
    });
    if (first.outcome !== "asked") throw new Error("Expected inputs question");
    h.clock.advance(86_400_000);
    h.service.starts.request("example.fill-timesheet", "schedule", { slotAt: h.clock.now().toISOString() });
    expect(h.store.listStarts().at(-1)).toMatchObject({
      outcome: "skipped",
      reason: "question_open",
      questionId: first.questionId,
      questionAskedAt: "2026-11-19T10:00:00.000Z",
    });
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "start_requested",
        detail: expect.objectContaining({ outcome: "skipped", reason: "question_open" }),
      }),
    );
    expect(h.store.listQuestions().filter((q) => q.state === "open")).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("TC-j21-20 TC-j28-13 TC-STR-11 a due report fires once and is not replayed", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.due-report", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(3_600_000 + 5_400_000);
    await r.svc.tick();
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([
      { outcome: "started", source: "schedule", key: "slot:2026-11-11T10:00:00.000Z" },
    ]);
    expect(r.runsOf(manifest.id)).toHaveLength(1);
    expect(r.store.listChats()).toEqual([]);
  } finally {
    r.store.close();
  }
});

test("TC-j28-28 the daily limit records the due slot missed", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.daily-cap", [{ kind: "manual" }], { limits: { max_runs_per_day: 1 } });
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.store.createRun({
      id: "earlier-run",
      flowId: manifest.id,
      flowHash: r.hashOf(manifest.id),
      flowVersion: manifest.version,
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
    });
    r.clock.advance(3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([{ outcome: "missed", reason: "daily_limit" }]);
    expect(r.floods).toMatchObject([{ flowId: manifest.id, cap: 1 }]);
    expect(r.runsOf(manifest.id)).toHaveLength(1);
  } finally {
    r.store.close();
  }
});

test("TC-START-14 the wake grace is bounded and a later clock reversal starts nothing", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.wake-boundary", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(9_000_000);
    await r.svc.tick();
    await r.idle();
    expect(r.runsOf(manifest.id)).toHaveLength(1);
    r.clock.advance(90_000_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([
      { outcome: "started" },
      { outcome: "missed", reason: "too_old" },
    ]);
    r.clock.advance(-3_600_000);
    await r.svc.tick();
    expect(r.runsOf(manifest.id)).toHaveLength(1);
  } finally {
    r.store.close();
  }
});

test("TC-j28-25 trying the next run does not change the missed slot", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-20T09:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const { hash } = seedSampleFlow(h.store, "example.fill-timesheet");
    setSchedule(
      { store: h.store, now: h.clock.now },
      { flowId: "example.fill-timesheet", hash, schedule: { type: "weekdays", time: "17:00" }, by: "window" },
    );
    const missed = {
      id: "missed-slot",
      flowId: "example.fill-timesheet",
      source: "schedule" as const,
      at: h.clock.now().toISOString(),
      slotAt: "2026-11-19T17:00:00.000Z",
      key: "slot:2026-11-19T17:00:00.000Z",
      outcome: "missed" as const,
      reason: "too_old",
      request: {},
    };
    h.store.claimStart(missed);
    const asked = (await h.call("flows.tryNextRun", { flowId: missed.flowId })) as {
      outcome: string;
      chatId: string;
      questionId: string;
    };
    expect(asked).toMatchObject({ outcome: "asked" });
    expect(h.store.listStarts().at(-1)).toMatchObject({
      source: "try_next",
      slotAt: "2026-11-20T09:00:00.000Z",
    });
    expect(h.store.listMessages(asked.chatId)).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.itsTime", params: { time: "09:00", flow: "Fill timesheet" } },
      }),
    );
    await expect(
      h.call("flows.tryNextRun", { flowId: missed.flowId, missedStartId: missed.id }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(h.store.listStarts().find((row) => row.id === missed.id)).toEqual(missed);
    const question = h.store.listQuestions().find((row) => row.id === asked.questionId);
    if (!question) throw new Error("Expected question");
    await h.call("chats.act", { chatId: asked.chatId, messageId: question.messageId, action: "use_form" });
    const form = h.store
      .listMessages(asked.chatId)
      .find((message) => message.card?.type === "form" && message.card.state === "open");
    if (!form) throw new Error("Expected form");
    await h.call("chats.act", {
      chatId: asked.chatId,
      messageId: form.id,
      action: "submit_form",
      values: { fields: { duration: "2 hours", did: "built the login page" } },
    });
    expect(h.store.listRuns({ flowId: missed.flowId })).toMatchObject([{ inputs: { date: "2026-11-20" } }]);
  } finally {
    await h.close();
  }
});

test("TC-j28-15 TC-j28-16 TC-STR-23 after a completed flow asks once in its chat", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const manifest = triggerFlow("local.after-upstream", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const target = seedSampleFlow(r.store, "example.fill-timesheet");
    setSchedule(
      { store: r.store, now: r.clock.now },
      {
        flowId: target.manifest.id,
        hash: target.hash,
        schedule: { type: "after", afterFlowId: manifest.id },
        by: "window",
      },
    );
    const at = r.clock.now().toISOString();
    r.store.putChat({
      id: "upstream-chat",
      title: "Build",
      titleSource: "flowdriven",
      createdAt: at,
      updatedAt: at,
      from: "flowdriven",
      language: "en",
      languageSource: "app",
      agent: "claude-code",
      model: "default",
      agentSource: "main_default",
    });
    for (const state of ["failed", "blocked", "stopped", "needs_login", "interrupted", "done"] as const) {
      r.store.createRun({
        id: `upstream-${state}`,
        flowId: manifest.id,
        flowHash: r.hashOf(manifest.id),
        flowVersion: manifest.version,
        state,
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: at,
        endedAt: at,
        start: { source: "chat", chatId: "upstream-chat" },
      });
    }
    await r.svc.tick();
    await r.svc.tick();
    expect(r.store.listStarts().filter((row) => row.flowId === target.manifest.id)).toMatchObject([
      { source: "after", outcome: "asked", key: "after:upstream-done", chatId: "upstream-chat" },
    ]);
    expect(r.store.listMessages("upstream-chat")).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.afterNext", params: { first: "Test", flow: "Fill timesheet" } },
      }),
    );
    expect(r.store.listQuestions().filter((q) => q.state === "open")).toHaveLength(1);
  } finally {
    r.store.close();
  }
});

test("TC-j28-17 an after start without missing inputs has the preceding flow in its run words", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const { runLinkage } = await import("../service/map-run.ts");
  const first = triggerFlow("local.after-first", [{ kind: "manual" }]);
  const next = triggerFlow("local.after-next", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest: first }, { manifest: next }]);
  try {
    setSchedule(
      { store: r.store, now: r.clock.now },
      {
        flowId: next.id,
        hash: r.hashOf(next.id),
        schedule: { type: "after", afterFlowId: first.id },
        by: "window",
      },
    );
    const at = r.clock.now().toISOString();
    r.store.createRun({
      id: "first-done",
      flowId: first.id,
      flowHash: r.hashOf(first.id),
      flowVersion: first.version,
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
      endedAt: at,
    });
    await r.svc.tick();
    const run = r.runsOf(next.id)[0];
    if (!run) throw new Error("Missing downstream run");
    expect(run.start).toMatchObject({ source: "after", afterRunId: "first-done" });
    expect(runLinkage(run, r.store).startWords).toEqual({
      key: "run.startedAfter",
      params: { flow: "Test" },
    });
  } finally {
    r.store.close();
  }
});

test("TC-j28-14 a scheduled chat result reaches a new FlowDriven chat", { timeout: 30_000 }, async () => {
  const { dirname } = await import("node:path");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  const notices: { kind: string }[] = [];
  const h = await createServiceHarness(dirname(tempPath()), {
    harness: scriptedHarness({ steps: { a: { text: "ok", outputs: { draft: "ok" } } } }),
    notify: (notice) => notices.push(notice),
  });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.email-triage",
      name: "Email triage",
      inputs: [],
      steps: [
        {
          id: "a",
          do: "worker",
          instructions: "Sort email",
          outputs: [{ id: "draft", type: "text" }],
          checks: [{ type: "contains", pattern: "ok" }],
        },
      ],
      result: {
        kind: "chat",
        answer: ["Sorted 23 emails: 4 replies wait for your OK, 6 to read later, 13 ignored."],
      },
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const started = h.service.starts.request(manifest.id, "schedule", {
      slotAt: h.clock.now().toISOString(),
    });
    if (started.outcome !== "started" || !started.chatId) throw new Error("Expected scheduled chat run");
    for (let i = 0; i < 1000 && h.store.getRun(started.runId)?.state !== "done"; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.store.getRun(started.runId)?.state).toBe("done");
    expect(h.store.getChat(started.chatId)).toMatchObject({ title: "Email triage", from: "flowdriven" });
    expect(h.store.listMessages(started.chatId)).toContainEqual(
      expect.objectContaining({
        kind: "result",
        result: expect.objectContaining({
          runId: started.runId,
          lines: ["Sorted 23 emails: 4 replies wait for your OK, 6 to read later, 13 ignored."],
        }),
      }),
    );
    expect(notices).toEqual([]);
  } finally {
    await h.close();
  }
});

test("TC-STR-32 run detail lists the skipped scheduled start", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-19T10:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], { id: "example.waiting", name: "Waiting" });
    h.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const at = h.clock.now().toISOString();
    h.store.createRun({
      id: "waiting-run",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "waiting_approval",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
    });
    setSchedule(
      { store: h.store, now: h.clock.now },
      { flowId: manifest.id, hash, schedule: { type: "daily", time: "10:00" }, by: "window" },
    );
    h.store.createApproval({
      id: "approval-waiting",
      runId: "waiting-run",
      stepId: "alerts",
      itemKey: "",
      kind: "result_sign_off",
      summary: "Review",
      payload: "Review",
      approves: [],
      onExpiry: "end",
      createdAt: at,
      expiresAt: "2026-11-20T10:00:00.000Z",
      state: "pending",
    });
    h.service.starts.request(manifest.id, "schedule", { slotAt: at });
    expect(await h.call("runs.status", { runId: "waiting-run" })).toMatchObject({
      skippedStarts: [{ at, runId: "waiting-run" }],
    });
  } finally {
    await h.close();
  }
});

test("TC-j28-15 TC-j28-22 an after question in the upstream chat sends no notice", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  const notices: { kind: string }[] = [];
  const h = await createServiceHarness(dirname(tempPath()), { notify: (notice) => notices.push(notice) });
  try {
    h.store.putSetting("agentPermission", "on");
    const first = seedSampleFlow(h.store, "example.build-apk");
    const next = seedSampleFlow(h.store, "example.fill-timesheet");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const at = h.clock.now().toISOString();
    h.store.createRun({
      id: "after-notice",
      flowId: first.manifest.id,
      flowHash: first.hash,
      flowVersion: first.manifest.version,
      state: "done",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
      endedAt: at,
      start: { source: "chat", chatId },
    });
    const result = h.service.starts.request(next.manifest.id, "after", {
      afterRunId: "after-notice",
      chatId,
    });
    expect(result).toMatchObject({ outcome: "asked", chatId });
    expect(notices).toEqual([]);
    h.service.starts.request(next.manifest.id, "after", { afterRunId: "after-notice", chatId });
    expect(notices).toEqual([]);
  } finally {
    await h.close();
  }
});

test("TC-j12-12 a late wake while permission is off records permission_off", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.off-late", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.store.putSetting("agentPermission", "off");
    r.clock.advance(4 * 3_600_000);
    await r.svc.tick();
    expect(r.store.listStarts()).toMatchObject([{ outcome: "missed", reason: "permission_off" }]);
    expect(r.runsOf(manifest.id)).toEqual([]);
  } finally {
    r.store.close();
  }
});

test("TC-j28-17 the downstream run card names its upstream flow in both chat paths", async () => {
  const { dirname } = await import("node:path");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { seedSampleFlow } = await import("../test-helpers/builders.ts");
  const { tempPath } = await import("../test-helpers/tmp.ts");
  for (const inChat of [true, false]) {
    const notices: { kind: string }[] = [];
    const h = await createServiceHarness(dirname(tempPath()), { notify: (notice) => notices.push(notice) });
    try {
      h.store.putSetting("agentPermission", "on");
      const first = seedSampleFlow(h.store, "example.build-apk");
      const next = seedSampleFlow(h.store, "example.fill-timesheet");
      const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
      const at = h.clock.now().toISOString();
      h.store.createRun({
        id: "after-card",
        flowId: first.manifest.id,
        flowHash: first.hash,
        flowVersion: first.manifest.version,
        state: "done",
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: at,
        endedAt: at,
        ...(inChat ? { start: { source: "chat" as const, chatId } } : {}),
      });
      const started = h.service.starts.request(next.manifest.id, "after", {
        afterRunId: "after-card",
        ...(inChat ? { chatId } : {}),
        inputs: { duration: { type: "duration", value: 120 }, did: { type: "longtext", value: "work" } },
      });
      if (started.outcome !== "started" || !started.chatId) throw new Error("Expected after chat run");
      const card = h.store.listMessages(started.chatId).find((message) => message.card?.type === "runs");
      expect(card?.card).toMatchObject({
        type: "runs",
        runs: [
          expect.objectContaining({
            id: started.runId,
            startWords: { key: "run.startedAfter", params: { flow: "Build APK" } },
          }),
        ],
      });
      expect(notices).toEqual([]);
    } finally {
      await h.close();
    }
  }
});

test("TC-j28-24 wake records each older slot once across ticks and service restart", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const { createTriggerService } = await import("../triggers/service.ts");
  const manifest = triggerFlow("local.wake-restart", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(26 * 3_600_000);
    await r.svc.tick();
    await r.idle();
    const before = r.store.listStarts();
    expect(before).toMatchObject([
      { outcome: "missed", reason: "too_old", slotAt: "2026-11-11T10:00:00.000Z" },
      { outcome: "started", slotAt: "2026-11-12T10:00:00.000Z" },
    ]);
    await r.svc.tick();
    const restarted = createTriggerService({
      store: r.store,
      now: r.clock.now,
      dayOf: (date) => date.toISOString().slice(0, 10),
      zone: () => "UTC",
      projectDir: r.project,
      request: r.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (item) => item.kind,
    });
    await restarted.tick();
    expect(r.store.listStarts()).toEqual(before);
    expect(r.runsOf(manifest.id)).toHaveLength(1);
  } finally {
    r.store.close();
  }
});

test("TC-j28-23 catch-up includes exactly two hours and rejects one second later", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  for (const [age, outcome] of [
    [7_200_000, "started"],
    [7_201_000, "missed"],
  ] as const) {
    const manifest = triggerFlow(`local.grace-${age}`, [{ kind: "manual" }]);
    const r = await triggerRig([{ manifest }]);
    try {
      const at = r.clock.now().toISOString();
      r.store.putSchedule({
        flowId: manifest.id,
        type: "daily",
        time: "10:00",
        whenItsTime: "ask",
        setAt: at,
        cursorAt: at,
        setBy: "window",
        confirmedHash: r.hashOf(manifest.id),
      });
      r.clock.advance(3_600_000 + age);
      await r.svc.tick();
      expect(r.store.listStarts()).toMatchObject([
        { outcome, ...(outcome === "missed" ? { reason: "too_old" } : {}) },
      ]);
    } finally {
      r.store.close();
    }
  }
});

test("TC-j21-21 all old daily slots are recorded once across a long shutdown", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const manifest = triggerFlow("local.long-shutdown", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "10:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: r.hashOf(manifest.id),
    });
    r.clock.advance(8 * 86_400_000 + 4 * 3_600_000);
    await r.svc.tick();
    const starts = r.store.listStarts();
    expect(starts).toHaveLength(9);
    expect(starts.every((row) => row.outcome === "missed" && row.reason === "too_old")).toBe(true);
    expect(r.store.listAudit().filter((row) => row.kind === "start_requested")).toHaveLength(9);
    expect(r.runsOf(manifest.id)).toEqual([]);
    await r.svc.tick();
    expect(r.store.listStarts()).toEqual(starts);
  } finally {
    r.store.close();
  }
});

test("TC-STR-11 weekdays, weekly and daily schedules fire at their local slots", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const { createTriggerService } = await import("../triggers/service.ts");
  const cases = [
    { type: "weekdays", time: "17:00", at: "2026-11-19T09:59:00Z", fires: true },
    { type: "weekdays", time: "17:00", at: "2026-11-21T09:59:00Z", fires: false },
    { type: "weekly", day: "mon", time: "08:00", at: "2026-11-23T00:59:00Z", fires: true },
    { type: "daily", time: "09:30", at: "2026-11-21T02:29:00Z", fires: true },
  ] as const;
  for (const [index, example] of cases.entries()) {
    const manifest = triggerFlow(`local.slot-${index}`, [{ kind: "manual" }]);
    const r = await triggerRig([{ manifest }]);
    try {
      r.clock.advance(Date.parse(example.at) - r.clock.now().getTime());
      const at = r.clock.now().toISOString();
      r.store.putSchedule({
        flowId: manifest.id,
        type: example.type,
        time: example.time,
        ...("day" in example ? { day: example.day } : {}),
        whenItsTime: "ask",
        setAt: at,
        cursorAt: at,
        setBy: "window",
        confirmedHash: r.hashOf(manifest.id),
      });
      const service = createTriggerService({
        store: r.store,
        now: r.clock.now,
        dayOf: (date) => date.toISOString().slice(0, 10),
        zone: () => "Asia/Bangkok",
        projectDir: r.project,
        request: r.starts.request,
        every: () => () => {},
        watch: () => undefined,
        summaryOf: (trigger) => trigger.kind,
      });
      r.clock.advance(60_000);
      const slotAt = r.clock.now().toISOString();
      await service.tick();
      r.clock.advance(30_000);
      await service.tick();
      expect(r.store.listStarts()).toHaveLength(example.fires ? 1 : 0);
      if (example.fires)
        expect(r.store.listStarts()[0]).toMatchObject({ source: "schedule", key: `slot:${slotAt}` });
    } finally {
      r.store.close();
    }
  }
});

test("TC-j28-29 a scheduled run waits for the spending limit to be raised", async () => {
  const { dirname } = await import("node:path");
  const { vi } = await import("vitest");
  const { createServiceHarness } = await import("../test-helpers/service-harness.ts");
  const { cleanup, tempPath } = await import("../test-helpers/tmp.ts");
  const { scriptedHarness } = await import("../scripted-harness.ts");
  const { createTriggerService } = await import("../triggers/service.ts");
  const harness = scriptedHarness({ steps: { work: { text: "ok" } } });
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    zone: "UTC",
    instant: "2026-11-23T07:59:00Z",
  });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.scheduled-spend",
      name: "Scheduled",
      steps: [{ id: "work", do: "worker", instructions: "Work", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    h.store.addUsage({
      at: h.clock.now().toISOString(),
      runId: "usage",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10,
    });
    const at = h.clock.now().toISOString();
    h.store.putSchedule({
      flowId: manifest.id,
      type: "weekly",
      day: "mon",
      time: "08:00",
      whenItsTime: "ask",
      setAt: at,
      cursorAt: at,
      setBy: "window",
      confirmedHash: hash,
    });
    const triggers = createTriggerService({
      store: h.store,
      now: h.clock.now,
      dayOf: (date) => date.toISOString().slice(0, 10),
      zone: () => "UTC",
      projectDir: h.dataDir,
      request: h.service.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (trigger) => trigger.kind,
    });
    h.clock.advance(60000);
    await triggers.tick();
    const start = h.store.listStarts().find((row) => row.source === "schedule");
    if (!start?.runId) throw new Error("Expected scheduled run");
    await vi.waitFor(() => expect(h.store.getRun(start.runId ?? "")?.state).toBe("waiting_approval"), WAIT);
    expect(harness.calls).toHaveLength(0);
    h.clock.advance(600000);
    await triggers.tick();
    expect(h.store.getRun(start.runId)?.state).toBe("waiting_approval");
    await h.call("settings.update", { patch: { spendingLimit: 25 } });
    await vi.waitFor(() => expect(h.store.getRun(start.runId ?? "")?.state).toBe("done"), WAIT);
  } finally {
    await h.close();
    cleanup();
  }
});
