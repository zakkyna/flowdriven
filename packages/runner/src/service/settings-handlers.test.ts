import { dirname } from "node:path";
import { expect, test } from "vitest";
import { setSchedule } from "../starts/schedules.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { tempPath } from "../test-helpers/tmp.ts";
import { createTriggerService } from "../triggers/service.ts";

test("TC-AGT-28 TC-j25-31 turning permission off stops runs and records a due slot without replay", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { instant: "2026-11-19T09:00:00Z", zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.permission-schedule",
      name: "Scheduled",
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
    setSchedule(
      { store: h.store, now: h.clock.now },
      { flowId: manifest.id, hash, schedule: { type: "daily", time: "10:00" }, by: "window" },
    );
    const at = h.clock.now().toISOString();
    for (const [id, state] of [
      ["one", "running"],
      ["two", "queued"],
      ["three", "waiting_approval"],
    ] as const)
      h.store.createRun({
        id,
        flowId: manifest.id,
        flowHash: hash,
        flowVersion: manifest.version,
        state,
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: at,
      });
    h.store.createApproval({
      id: "permission-decision",
      runId: "three",
      stepId: "alerts",
      itemKey: "",
      kind: "result_sign_off",
      summary: "Review",
      payload: "Review",
      approves: [],
      onExpiry: "end",
      createdAt: at,
      expiresAt: "2026-11-20T09:00:00.000Z",
      state: "pending",
    });
    const trigger = createTriggerService({
      store: h.store,
      now: h.clock.now,
      zone: () => "UTC",
      dayOf: (date) => date.toISOString().slice(0, 10),
      projectDir: h.dataDir,
      request: h.service.starts.request,
      every: () => () => {},
      watch: () => undefined,
      summaryOf: (item) => item.kind,
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("settings.update", { patch: { agentPermission: "off" } });
    h.clock.advance(3_600_000);
    await trigger.tick();
    expect(h.store.listRuns({ flowId: manifest.id })).toHaveLength(3);
    expect(
      h.store
        .listRuns({ flowId: manifest.id })
        .every((run) => run.state === "stopped" && run.cause?.code === "permission_off"),
    ).toBe(true);
    expect(h.store.listStarts()).toMatchObject([{ outcome: "missed", reason: "permission_off" }]);
    expect(h.store.getApproval("permission-decision")).toMatchObject({
      state: "expired",
      resolvedVia: "permission_off",
    });
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "permission_changed",
        detail: expect.objectContaining({ source: "window" }),
      }),
    );
    await expect(h.call("chats.send", { chatId, text: "Hello" })).rejects.toMatchObject({
      code: "not_allowed",
      reason: "permission_off",
    });
    const activity = (await h.call("activity.summary", {})) as {
      needsYou: unknown[];
      running: unknown[];
      earlier: unknown[];
    };
    expect(activity.needsYou).toEqual([]);
    expect(activity.running).toEqual([]);
    expect(activity.earlier).toHaveLength(3);
    await h.call("settings.update", { patch: { agentPermission: "on" } });
    await trigger.tick();
    expect(h.store.listStarts()).toHaveLength(1);
  } finally {
    await h.close();
  }
});
