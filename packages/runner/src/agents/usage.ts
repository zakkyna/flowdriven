import type { HarnessQuota } from "../keeper/types.ts";

export function agentUsage(quota: HarnessQuota, now: Date, lines: { fiveHour: number; sevenDay: number }) {
  const live = (window: HarnessQuota["fiveHour"]) =>
    window && (window.resetsAt === undefined || window.resetsAt * 1000 > now.getTime()) ? window : undefined;
  const five = live(quota.fiveHour);
  const seven = live(quota.sevenDay);
  const rejected =
    quota.rejectedUntil !== undefined &&
    quota.rejectedUntil > now.getTime() &&
    Number.isFinite(new Date(quota.rejectedUntil).getTime())
      ? quota.rejectedUntil
      : undefined;
  return {
    status:
      rejected !== undefined
        ? ("limited" as const)
        : (five?.utilization !== undefined && five.utilization >= lines.fiveHour) ||
            (seven?.utilization !== undefined && seven.utilization >= lines.sevenDay)
          ? ("warning" as const)
          : five || seven
            ? ("ok" as const)
            : ("unknown" as const),
    ...(five?.utilization === undefined ? {} : { fiveHour: five.utilization }),
    ...(seven?.utilization === undefined ? {} : { sevenDay: seven.utilization }),
    ...(rejected === undefined ? {} : { resetsAt: new Date(rejected).toISOString() }),
  };
}
