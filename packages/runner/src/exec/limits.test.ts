import { expect, test } from "vitest";
import { effectiveLimits, limits } from "./limits.ts";

const step = (retry: number, effort?: "low" | "medium" | "high", cap?: number) =>
  ({
    do: "worker",
    retry,
    ...(effort ? { worker: { effort } } : {}),
    ...(cap ? { limits: { max_attempts: cap } } : {}),
  }) as never;
const flow = {} as never;
test("a low step gets one more attempt, at medium, before the re-plan, when max_attempts leaves room for both", () => {
  expect(limits(step(1, "low"), flow)).toMatchObject({ attempts: 4, mediumAt: 3, replanAt: 4 });
  expect(limits(step(1, "low", 4), flow)).toMatchObject({ attempts: 4, mediumAt: 3, replanAt: 4 });
  expect(limits(step(1, "medium"), flow)).toMatchObject({ attempts: 3, replanAt: 3 });
  expect(limits(step(1, "medium"), flow).mediumAt).toBeUndefined();
  expect(limits(step(1), flow)).toMatchObject({ attempts: 3, replanAt: 3 });
});
test("with less room the re-plan keeps its attempt and the medium attempt is dropped", () => {
  expect(limits(step(1, "low", 3), flow)).toMatchObject({ attempts: 3, replanAt: 3 });
  expect(limits(step(1, "low", 3), flow).mediumAt).toBeUndefined();
  expect(limits(step(1, "low", 2), flow)).toMatchObject({ attempts: 2, replanAt: 3 });
  expect(limits(step(1, "medium", 2), flow)).toMatchObject({ attempts: 2, replanAt: 3 });
});

test("TC-SR9-06 flow caps cannot raise daily runs or items", () => {
  expect(
    effectiveLimits({ triggers: [], limits: { max_runs_per_day: 1000, max_items: 500 } } as never),
  ).toEqual({ dailyRuns: 24, items: 20 });
  expect(effectiveLimits({ triggers: [], limits: { max_runs_per_day: 5, max_items: 3 } } as never)).toEqual({
    dailyRuns: 5,
    items: 3,
  });
});

test("TC-SR9-06 attempts, duration and undeclared item defaults", () => {
  expect(limits(step(5, undefined, 2), flow).attempts).toBe(2);
  for (const [duration, expected] of [
    ["10h", 36000000],
    ["5m", 300000],
  ] as const)
    expect(
      limits({ do: "worker", retry: 2 } as never, { limits: { max_duration: duration } } as never).duration,
    ).toBe(expected);
  expect(effectiveLimits({ triggers: [] } as never)).toEqual({ dailyRuns: 24, items: undefined });
  expect(effectiveLimits({ triggers: [{ kind: "schedule" }] } as never)).toEqual({
    dailyRuns: 24,
    items: 20,
  });
});
