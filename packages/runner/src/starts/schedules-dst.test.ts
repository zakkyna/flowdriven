import { expect, test } from "vitest";
import { nextSlot } from "./schedules.ts";

test("TC-STR-12 daily schedule slots across Amsterdam daylight saving", () => {
  const spec = { type: "daily", time: "09:00" } as const;
  let at = new Date("2026-03-27T09:00:00Z");
  const slots = [];
  for (let i = 0; i < 3; i++) {
    const slot = nextSlot(spec, at, "Europe/Amsterdam");
    expect(slot).toBeDefined();
    if (!slot) throw new Error("Missing schedule slot");
    slots.push(slot);
    at = new Date(slot);
  }
  expect(slots).toEqual(["2026-03-28T08:00:00.000Z", "2026-03-29T07:00:00.000Z", "2026-03-30T07:00:00.000Z"]);
});

test("TC-STR-12 TC-START-14 person schedule fires once per day across Amsterdam daylight saving", async () => {
  const { triggerFlow, triggerRig } = await import("../test-helpers/trigger-rig.ts");
  const { createTriggerService } = await import("../triggers/service.ts");
  const manifest = triggerFlow("local.dst-schedule", [{ kind: "manual" }]);
  const r = await triggerRig([{ manifest }]);
  try {
    r.clock.advance(Date.parse("2026-03-28T07:59:00Z") - r.clock.now().getTime());
    const at = r.clock.now().toISOString();
    r.store.putSchedule({
      flowId: manifest.id,
      type: "daily",
      time: "09:00",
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
      zone: () => "Europe/Amsterdam",
      projectDir: r.project,
      request: r.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (trigger) => trigger.kind,
    });
    for (const instant of ["2026-03-28T08:00:00Z", "2026-03-29T07:00:00Z", "2026-03-30T07:00:00Z"]) {
      r.clock.advance(Date.parse(instant) - r.clock.now().getTime());
      await service.tick();
      await r.idle();
    }
    expect(r.store.listStarts().map((row) => row.slotAt)).toEqual([
      "2026-03-28T08:00:00.000Z",
      "2026-03-29T07:00:00.000Z",
      "2026-03-30T07:00:00.000Z",
    ]);
    expect(r.store.listStarts().map((row) => row.outcome)).toEqual(["started", "started", "started"]);
  } finally {
    r.store.close();
  }
});
