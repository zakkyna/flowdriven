import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { createRunnerService } from "./service.ts";

test("TC-j21-29 delete refuses active flow and cleans its links while keeping history", async () => {
  const root = mkdtempSync(join(tmpdir(), "flow-delete-"));
  const dir = join(root, ".claude/skills/timesheet-skill");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), "---\nname: timesheet-skill\ndescription: Example\n---\nBody");
  const store = await openSqliteStore(":memory:");
  const { manifest, hash } = flowWithRules(store, [], {
    requirements: [{ id: "sheet", type: "skill", ref: "claude-code:timesheet-skill" }],
  });
  const at = "2026-11-23T00:00:00.000Z";
  store.makeRule({
    flowId: manifest.id,
    touchId: "log",
    effect: "change",
    place: { kind: "account", value: "sheet", label: "Sheet" },
    sentence: "Log",
    createdAt: at,
    createdBy: "confirm",
  });
  store.putSchedule({
    flowId: "example.follower",
    type: "after",
    afterFlowId: manifest.id,
    whenItsTime: "ask",
    setAt: at,
    setBy: "window",
    confirmedHash: hash,
  });
  for (const [id, state] of [
    ["active", "running"],
    ["queued", "queued"],
    ["done-1", "done"],
    ["done-2", "done"],
  ] as const)
    store.createRun({
      id,
      state,
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      flowName: manifest.name,
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: at,
    });
  const service = createRunnerService({
    store,
    dataDir: root,
    mode: "demo",
    env: { HOME: root },
    now: () => new Date(at),
  });
  try {
    expect(await service.call("skills.list", {})).toEqual([
      expect.objectContaining({ usedBy: [{ flowId: manifest.id, name: manifest.name }] }),
    ]);
    const before = {
      head: store.getFlowHead(manifest.id),
      rules: store.listRules(),
      runs: store.listRuns({ flowId: manifest.id }),
      schedules: store.listSchedules(),
      audit: store.listAudit(),
    };
    await expect(service.call("flows.delete", { flowId: manifest.id })).rejects.toMatchObject({
      code: "conflict",
      reason: "flow_running",
    });
    expect({
      head: store.getFlowHead(manifest.id),
      rules: store.listRules(),
      runs: store.listRuns({ flowId: manifest.id }),
      schedules: store.listSchedules(),
      audit: store.listAudit(),
    }).toEqual(before);
    store.updateRun("active", { state: "done" });
    expect(await service.call("flows.delete", { flowId: manifest.id })).toEqual({
      deleted: true,
      schedulesTurnedOff: ["example.follower"],
    });
    await expect(service.call("flows.get", { flowId: manifest.id })).rejects.toMatchObject({
      code: "not_found",
      reason: "flow_deleted",
    });
    expect(store.listRules()[0]).toMatchObject({ state: "revoked", revokedBy: "flow_deleted" });
    expect(store.getRun("queued")).toMatchObject({ state: "stopped", stoppedBy: "flow_deleted" });
    expect(store.getSchedule("example.follower")).toBeUndefined();
    expect(await service.call("runs.list", {})).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "done-1", flowName: manifest.name }),
        expect.objectContaining({ id: "done-2", flowName: manifest.name }),
      ]),
    );
    expect(await service.call("skills.list", {})).toEqual([expect.objectContaining({ usedBy: [] })]);
  } finally {
    service.stop();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
