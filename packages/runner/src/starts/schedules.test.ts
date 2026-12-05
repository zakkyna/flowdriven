import { expect, test } from "vitest";
import { nextSlot } from "./schedules.ts";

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
