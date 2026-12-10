import type { scheduleToTrigger } from "@flowdriven/sdk";

type ScheduleSpec = Parameters<typeof scheduleToTrigger>[0];

export function nextSlot(schedule: ScheduleSpec, now: Date, zone: string): string | undefined {
  if (schedule.type === "manual" || schedule.type === "after") return undefined;
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = (at: number) => {
    const p = Object.fromEntries(fmt.formatToParts(at).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0, p.second ?? 0);
  };
  const local = new Date(parts(now.getTime()));
  const [hour, minute] = schedule.time.split(":").map(Number);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hour, minute);
  const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  for (let i = 0; i < 8; i++) {
    const target = start + i * 86_400_000;
    const day = new Date(target).getUTCDay();
    if (schedule.type === "weekdays" && (day === 0 || day === 6)) continue;
    if (schedule.type === "weekly" && days[day] !== schedule.day) continue;
    let at = target;
    for (let j = 0; j < 4; j++) {
      const delta = target - parts(at);
      if (delta === 0) break;
      at += delta;
    }
    if (at > now.getTime()) return new Date(at).toISOString();
  }
  return undefined;
}

import { FlowManifest } from "@flowdriven/sdk";
import { EngineError } from "../errors.ts";
import { flowState } from "../flow-state.ts";
import { canUseLast } from "../inputs/remember.ts";
import type { SkillHash } from "../skills/pins.ts";
import type { ScheduleRow, Store } from "../storage.ts";

function scheduleText(schedule: ScheduleSpec | ScheduleRow | undefined): string {
  if (!schedule || schedule.type === "manual") return "manual";
  if (schedule.type === "after") return `after ${schedule.afterFlowId}`;
  if (schedule.type === "weekly") return `weekly ${schedule.day} ${schedule.time}`;
  return `${schedule.type} ${schedule.time}`;
}

export function setSchedule(
  deps: { store: Store; now: () => Date; skillHash?: SkillHash },
  input: { flowId: string; hash: string; schedule: ScheduleSpec; by: ScheduleRow["setBy"] },
): void {
  const { store, now } = deps;
  const { flowId, hash, schedule, by } = input;
  const flow = store.getFlow(flowId);
  if (!flow || store.getFlowHead(flowId)?.deletedAt) throw new EngineError("not_found", "Flow not found.");
  if (flowState(store, flowId, deps.skillHash) !== "confirmed")
    throw new EngineError("not_allowed", "Confirm this flow first.", "flow_not_confirmed");
  if (store.getConfirmation(flowId)?.hash !== hash)
    throw new EngineError("conflict", "Flow changed.", "hash_mismatch");
  if (schedule.type === "after") {
    if (schedule.afterFlowId === flowId)
      throw new EngineError("invalid_input", "Choose another flow.", "schedule_self");
    if (!store.getFlow(schedule.afterFlowId) || store.getFlowHead(schedule.afterFlowId)?.deletedAt)
      throw new EngineError("invalid_input", "Choose another flow.", "schedule_target_missing");
    const seen = new Set([flowId]);
    let id: string | undefined = schedule.afterFlowId;
    while (id) {
      if (seen.has(id)) throw new EngineError("invalid_input", "Schedule loop.", "schedule_loop");
      seen.add(id);
      const next: ScheduleRow | undefined = store.getSchedule(id);
      id = next?.type === "after" ? next.afterFlowId : undefined;
    }
  }
  if (
    schedule.type !== "manual" &&
    schedule.whenItsTime === "last" &&
    !canUseLast(FlowManifest.parse(flow.manifest).inputs, store.listRemembered(flowId))
  )
    throw new EngineError("invalid_input", "Last answers are incomplete.", "last_answers_incomplete");
  const previous = store.getSchedule(flowId);
  const at = now().toISOString();
  store.transaction(() => {
    if (schedule.type === "manual") store.deleteSchedule(flowId);
    else
      store.putSchedule({
        flowId,
        ...schedule,
        whenItsTime: schedule.whenItsTime ?? "ask",
        setAt: at,
        setBy: by,
        confirmedHash: hash,
        cursorAt: at,
      });
    store.appendAudit({
      at,
      kind: "schedule_changed",
      detail: { flowId, from: scheduleText(previous), to: scheduleText(schedule), by },
    });
  });
}
