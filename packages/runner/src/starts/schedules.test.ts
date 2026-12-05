import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import type { RunRow } from "../storage.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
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
