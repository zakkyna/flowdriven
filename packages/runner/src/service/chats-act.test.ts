import { dirname } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { seedSampleFlow } from "../test-helpers/builders.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";

afterEach(() => cleanup());

test("TC-AST-23 suggestion posts the stored text and preserves chat language", async () => {
  const brain = createFakeBrain([
    { answer: { intent: "answer", reply: "ok", language: "id" }, times: "always" },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    h.store.putSetting("language", "id");
    h.store.putMessage({
      id: "msg-chip",
      chatId,
      seq: 1,
      at: h.clock.now().toISOString(),
      role: "flowdriven",
      kind: "line",
      line: { key: "chat.tellMe" },
      language: "en",
      outside: false,
      chips: [{ kind: "suggestion", index: 0, label: { text: "Every weekday at 17:00" } }],
    });
    await h.call("chats.act", { chatId, messageId: "msg-chip", action: "suggestion", values: { chip: 0 } });
    expect(h.store.listMessages(chatId)).toContainEqual(
      expect.objectContaining({ role: "person", text: "Every weekday at 17:00", fromChip: true }),
    );
    await vi.waitFor(
      () => expect(h.store.listMessages(chatId).some((m) => m.role === "agent")).toBe(true),
      WAIT,
    );
    expect(h.store.getChat(chatId)?.language).toBe("en");
    await expect(
      h.call("chats.act", { chatId, messageId: "msg-chip", action: "suggestion", values: { chip: 7 } }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "unknown_action" });
  } finally {
    await h.close();
  }
});

test("TC-AGT-31 callers cannot access window-only reads", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    for (const caller of ["tool", "phone"] as const) {
      for (const name of [
        "settings.get",
        "agents.list",
        "settings.update",
        "agents.setUp",
        "chats.act",
        "flows.confirm",
      ]) {
        await expect(h.service.call(name, {}, caller)).rejects.toMatchObject({
          code: "not_allowed",
          reason: "caller_not_allowed",
        });
      }
    }
  } finally {
    await h.close();
  }
});

test("TC-AST-23 Line suggestion passes its key and parameters to the turn", async () => {
  const brain = createFakeBrain([{ answer: { intent: "answer", reply: "ok", language: "id" } }]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("language", "id");
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    h.store.putMessage({
      id: "msg-line",
      chatId,
      seq: 1,
      at: h.clock.now().toISOString(),
      role: "flowdriven",
      kind: "line",
      line: { key: "chat.tellMe" },
      outside: false,
      chips: [
        { kind: "suggestion", index: 0, label: { key: "chat.whatToChange", params: { flow: "Example" } } },
      ],
    });
    await h.call("chats.act", { chatId, messageId: "msg-line", action: "suggestion", values: { chip: 0 } });
    await vi.waitFor(() => expect(brain.calls).toHaveLength(1), WAIT);
    expect(h.store.listMessages(chatId)).toContainEqual(
      expect.objectContaining({
        role: "person",
        fromChip: true,
        language: "id",
        line: { key: "chat.whatToChange", params: { flow: "Example" } },
      }),
    );
    expect(brain.calls[0]?.parts.some((part) => part.text.includes("Example"))).toBe(true);
  } finally {
    await h.close();
  }
});

test("TC-AST-29 TC-SR2-07 action and state checks protect cards", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const askCard = {
      type: "ask_run",
      state: "open",
      flowId: "example.fill-timesheet",
      name: "Fill timesheet",
      values: [],
    } as const;
    h.store.putMessage({
      id: "msg-card",
      chatId,
      seq: 1,
      at: h.clock.now().toISOString(),
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: askCard,
    });
    h.store.putMessage({
      id: "msg-empty",
      chatId,
      seq: 2,
      at: h.clock.now().toISOString(),
      role: "person",
      kind: "text",
      outside: false,
      text: "hello",
    });
    const act = (messageId: string, action: string) => h.call("chats.act", { chatId, messageId, action });
    await expect(act("msg-card", "stop_runs")).rejects.toMatchObject({
      code: "invalid_input",
      reason: "unknown_action",
    });
    await expect(act("msg-empty", "retry_turn")).rejects.toMatchObject({ code: "not_found" });
    for (const [state, reason] of [
      ["answered", "card_answered"],
      ["replaced", "card_replaced"],
    ] as const) {
      const card = h.store.getMessage("msg-card");
      if (!card?.card) throw new Error("missing card");
      const failedCard = { type: "turn_failed", state, forMessageId: "msg-empty", failure: "agent_failed" };
      h.store.putMessage({
        ...card,
        card: failedCard,
      });
      await expect(act("msg-card", "retry_turn")).rejects.toMatchObject({ code: "conflict", reason });
    }
    await expect(
      h.service.call("chats.act", { chatId, messageId: "msg-card", action: "retry_turn" }, "tool"),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "caller_not_allowed" });
  } finally {
    await h.close();
  }
});

test("TC-AST-29 retry with an unready agent leaves the failed card open", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const at = h.clock.now().toISOString();
    const failedCard = {
      type: "turn_failed",
      state: "open",
      forMessageId: "msg-person",
      failure: "agent_failed",
    } as const;
    h.store.putMessage({
      id: "msg-person",
      chatId,
      seq: 1,
      at,
      role: "person",
      kind: "text",
      text: "hello",
      outside: false,
    });
    h.store.putMessage({
      id: "msg-failed",
      chatId,
      seq: 2,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: failedCard,
    });
    await h.call("chats.act", { chatId, messageId: "msg-failed", action: "retry_turn" });
    expect(h.store.getMessage("msg-failed")?.card?.state).toBe("open");
    expect(h.store.listMessages(chatId).some((m) => m.card?.type === "agent_needed")).toBe(true);
  } finally {
    await h.close();
  }
});

test("TC-AST-29 permission off refuses retry and suggestion without answering", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const at = h.clock.now().toISOString();
    const card = {
      type: "turn_failed",
      state: "open",
      forMessageId: "person",
      failure: "agent_failed",
    } as const;
    h.store.putMessage({
      id: "person",
      chatId,
      seq: 1,
      at,
      role: "person",
      kind: "text",
      text: "hi",
      outside: false,
    });
    h.store.putMessage({
      id: "failed",
      chatId,
      seq: 2,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card,
      chips: [{ kind: "suggestion", index: 0, label: { text: "try" } }],
    });
    for (const action of [{ action: "retry_turn" }, { action: "suggestion", values: { chip: 0 } }]) {
      await expect(h.call("chats.act", { chatId, messageId: "failed", ...action })).rejects.toMatchObject({
        code: "not_allowed",
        reason: "permission_off",
      });
      expect(h.store.getMessage("failed")?.card?.state).toBe("open");
      expect(h.store.listMessages(chatId)).toHaveLength(2);
    }
  } finally {
    await h.close();
  }
});

test("TC-AST-29 TC-SR2-07 TC-j31-18 run action obeys permission, caller, and single-answer rules", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    seedSampleFlow(h.store, "example.build-apk");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const at = h.clock.now().toISOString();
    h.store.putMessage({
      id: "ask-run-1",
      chatId,
      seq: 1,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: {
        type: "ask_run",
        state: "open",
        flowId: "example.build-apk",
        name: "Build APK",
        values: [],
      } as NonNullable<ReturnType<typeof h.store.getMessage>>["card"],
    });
    for (const caller of ["tool", "phone"] as const) {
      await expect(
        h.service.call("chats.act", { chatId, messageId: "ask-run-1", action: "run" }, caller),
      ).rejects.toMatchObject({ code: "not_allowed", reason: "caller_not_allowed" });
    }
    await expect(
      h.call("chats.act", { chatId, messageId: "ask-run-1", action: "run" }),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "permission_off" });
    expect(h.store.getMessage("ask-run-1")?.card?.state).toBe("open");
    expect(h.store.listRuns()).toEqual([]);

    h.store.putSetting("agentPermission", "on");
    const first = (await h.call("chats.act", { chatId, messageId: "ask-run-1", action: "run" })) as {
      card?: { state: string };
      starts?: { outcome: string; runId?: string }[];
    };
    expect(first.card?.state).toBe("answered");
    expect(first.starts).toMatchObject([{ outcome: "started" }]);
    expect(h.store.listRuns()).toMatchObject([{ start: { source: "chat", chatId } }]);
    await expect(
      h.call("chats.act", { chatId, messageId: "ask-run-1", action: "run" }),
    ).rejects.toMatchObject({ code: "conflict", reason: "card_answered" });
    expect(h.store.listRuns()).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("TC-SR2-07 save_flow and decision cards obey caller, card-action, and idempotent-save rules", async () => {
  const brain = createFakeBrain([
    {
      answer: {
        intent: "make_flow",
        language: "en",
        reply: "Here is the draft.",
        draft: {
          name: "Invoice collector",
          summary: "Collects invoices",
          steps: ["Read invoices"],
          inputs: [],
          result: { kind: "report" },
          schedule: { type: "manual" },
          touches: [
            {
              id: "read-email",
              sentence: "Reads invoices",
              tool: "mcp__claude_ai_Gmail__search_threads",
              place: null,
            },
          ],
        },
      },
    },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain, mode: "live" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "make a flow" });
    await vi.waitFor(() => expect(h.store.listDrafts(chatId)).toHaveLength(1), WAIT);
    const draft = h.store.listDrafts(chatId)[0];
    if (!draft) throw new Error("Missing draft");

    const at = h.clock.now().toISOString();
    h.store.putMessage({
      id: "msg-answered-ask",
      chatId,
      seq: 90,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: {
        type: "ask_run",
        state: "answered",
        flowId: "local.invoice-collector",
        name: "Invoice collector",
        values: [],
        answer: { action: "not_now", at },
      } as NonNullable<ReturnType<typeof h.store.getMessage>>["card"],
    });
    h.store.putMessage({
      id: "msg-decision-card",
      chatId,
      seq: 91,
      at,
      role: "flowdriven",
      kind: "card",
      outside: false,
      card: {
        type: "decision",
        state: "open",
        decision: { id: "dec-1" },
      } as NonNullable<ReturnType<typeof h.store.getMessage>>["card"],
    });
    h.store.putMessage({
      id: "msg-plain-text",
      chatId,
      seq: 92,
      at,
      role: "person",
      kind: "text",
      outside: false,
      text: "just text",
    });

    await expect(
      h.service.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" }, "tool"),
    ).rejects.toMatchObject({ code: "not_allowed", reason: "caller_not_allowed" });

    const first = (await h.service.call(
      "chats.act",
      { chatId, messageId: draft.messageId, action: "save_flow" },
      "window",
    )) as { card?: { type: string; state: string; draft?: { flowId?: string } }; posted: string[] };
    expect(first.card?.type).toBe("draft");
    expect(first.card?.state).toBe("answered");
    expect(first.card?.draft?.flowId).toBeTruthy();
    expect(await h.call("flows.list", {})).toHaveLength(1);

    const second = (await h.service.call(
      "chats.act",
      { chatId, messageId: draft.messageId, action: "save_flow" },
      "window",
    )) as { card?: { type: string; state: string; draft?: { flowId?: string } }; posted: string[] };
    expect(second.card?.draft?.flowId).toBe(first.card?.draft?.flowId);
    expect(second.posted).toEqual([]);
    expect(h.store.listAudit().filter((row) => row.kind === "flow_saved")).toHaveLength(1);

    await expect(
      h.call("chats.act", { chatId, messageId: draft.messageId, action: "run" }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "unknown_action" });
    await expect(
      h.call("chats.act", { chatId, messageId: "msg-decision-card", action: "approve" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      h.call("chats.act", { chatId, messageId: "msg-decision-card", action: "run" }),
    ).rejects.toMatchObject({ code: "invalid_input", reason: "unknown_action" });
    await expect(
      h.call("chats.act", { chatId, messageId: "msg-answered-ask", action: "run" }),
    ).rejects.toMatchObject({ code: "conflict", reason: "card_answered" });
    await expect(
      h.call("chats.act", { chatId, messageId: "msg-plain-text", action: "save_flow" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(await h.call("flows.list", {})).toHaveLength(1);
  } finally {
    await h.close();
  }
});
