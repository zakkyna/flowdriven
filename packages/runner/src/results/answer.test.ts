import { dirname } from "node:path";
import type { ChatView, RunDetail, RunReport } from "@flowdriven/contracts";
import { InputDeclV12 } from "@flowdriven/sdk";
import { afterEach, expect, test } from "vitest";
import { scriptedHarness } from "../scripted-harness.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { pickAnswerLines, postRunResult } from "./answer.ts";

afterEach(() => cleanup());

function seedChat(
  h: Awaited<ReturnType<typeof createServiceHarness>>,
  id: string,
  language = "en",
  title = "Chat",
) {
  const at = h.clock.now().toISOString();
  h.store.putChat({
    id,
    title,
    titleSource: "first_message",
    createdAt: at,
    updatedAt: at,
    from: "person",
    language,
    languageSource: "app",
    agent: "claude-code",
    model: "claude-sonnet-5-5",
    agentSource: "main_default",
  });
}

function seedTimesheetFlow(h: Awaited<ReturnType<typeof createServiceHarness>>) {
  h.store.putSetting("agentPermission", "on");
  const extraInputs = fillTimesheetInputs.map((decl) =>
    decl.id === "did"
      ? InputDeclV12.parse({
          id: "did",
          ask: "What did you work on?",
          type: "text",
          label: "What you did",
          required: true,
          remember: false,
        })
      : decl,
  );
  const { manifest, hash } = flowWithRules(h.store, [], {
    id: "example.fill-timesheet",
    name: "Fill timesheet",
    inputs: extraInputs,
    steps: [
      {
        id: "log",
        do: "worker",
        instructions: "Log hours",
        outputs: [
          { id: "entry_id", type: "text" },
          { id: "raw", type: "json" },
          { id: "customer", type: "text" },
        ],
        checks: [{ type: "contains", pattern: "ok" }],
      },
    ],
    result: {
      kind: "chat",
      answer: [
        "Logged {duration} for {customer}, {project} ({activity}).",
        "{date}, {start}.",
        "Note: {did} #{entry_id}",
      ],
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
  return { manifest, hash };
}

test("TC-RES-03 picks answer lines for the run's language with English fallback", () => {
  const localized = {
    kind: "chat" as const,
    answer: {
      en: ["Logged {duration}."],
      id: ["Dicatat {duration}."],
    },
  };
  expect(pickAnswerLines(localized, "id")).toEqual(["Dicatat {duration}."]);
  expect(pickAnswerLines(localized, "en")).toEqual(["Logged {duration}."]);
  expect(pickAnswerLines(localized, "pt")).toEqual(["Logged {duration}."]);

  const plain = {
    kind: "chat" as const,
    answer: ["Logged {duration}."],
  };
  expect(pickAnswerLines(plain, "id")).toEqual(["Logged {duration}."]);
});

test("TC-RES-04 posts chat result with template lines, typed values, search_text and outside mark", async () => {
  let stepOutside = false;
  const harness = scriptedHarness({
    steps: {
      log: () => ({
        text: "ok",
        outputs: {
          entry_id: 4812,
          raw: { nested: true },
          customer: "Wrong Corp",
        },
        ...(stepOutside ? { outside: true } : {}),
      }),
    },
  });
  const h = await createServiceHarness(dirname(tempPath()), { harness });
  try {
    seedTimesheetFlow(h);
    seedChat(h, "chat-000000000001", "en");

    const inputs = {
      duration: 120,
      customer: "Example Corp",
      project: "Project Example",
      activity: "feature_work",
      date: "2026-11-19",
      start: "09:00",
      did: "built the login page",
    };

    const run1 = await h.service.engine.beginStart("example.fill-timesheet", {
      project: ".",
      inputs,
      language: "en",
      start: { source: "chat", chatId: "chat-000000000001" },
    }).settled;
    expect(run1.state).toBe("done");

    const chats = (await h.call("chats.list", {})) as { id: string }[];
    expect(chats.map((c) => c.id)).toEqual(["chat-000000000001"]);

    const chatView = (await h.call("chats.get", { chatId: "chat-000000000001" })) as ChatView;
    const resultMessages = chatView.messages.filter((m) => m.kind === "result");
    expect(resultMessages).toHaveLength(1);
    const msg = resultMessages[0];
    if (!msg) throw new Error("Missing result message");
    const expectedLines = [
      "Logged {duration} for {customer}, {project} ({activity}).",
      "{date}, {start}.",
      "Note: {did} #{entry_id}",
    ];
    expect(msg).toMatchObject({
      role: "flowdriven",
      kind: "result",
      language: "en",
      outside: false,
      result: {
        runId: run1.id,
        lines: expectedLines,
        values: {
          duration: { type: "duration", value: 120 },
          customer: { type: "text", value: "Example Corp" },
          project: { type: "text", value: "Project Example" },
          activity: { type: "choice", value: "feature_work" },
          date: { type: "date", value: "2026-11-19" },
          start: { type: "time", value: "09:00" },
          did: { type: "text", value: "built the login page" },
          entry_id: { type: "text", value: "4812" },
        },
      },
    });
    expect(Object.hasOwn(msg.result?.values ?? {}, "raw")).toBe(false);

    const detail = (await h.call("runs.status", { runId: run1.id })) as RunDetail;
    expect(detail.answer).toEqual({
      lines: expectedLines,
      chatId: "chat-000000000001",
      messageId: msg.id,
    });

    const searchRows = h.store.searchRows("SELECT search_text FROM messages WHERE id = ?", [msg.id]);
    expect(searchRows[0]?.search_text).toBe(
      "Logged {duration} for Example Corp, Project Example (feature_work).\n{date}, {start}.\nNote: built the login page #4812",
    );

    const run2 = await h.service.engine.beginStart("example.fill-timesheet", {
      project: ".",
      inputs,
      outsideInputs: ["did"],
      language: "en",
      start: { source: "chat", chatId: "chat-000000000001" },
    }).settled;
    expect(run2.state).toBe("done");
    const chatAfterRun2 = (await h.call("chats.get", { chatId: "chat-000000000001" })) as ChatView;
    const msg2 = chatAfterRun2.messages.filter((m) => m.kind === "result").at(-1);
    expect(msg2?.outside).toBe(true);

    stepOutside = true;
    const run3 = await h.service.engine.beginStart("example.fill-timesheet", {
      project: ".",
      inputs,
      language: "en",
      start: { source: "chat", chatId: "chat-000000000001" },
    }).settled;
    expect(run3.state).toBe("done");
    const chatAfterRun3 = (await h.call("chats.get", { chatId: "chat-000000000001" })) as ChatView;
    const msg3 = chatAfterRun3.messages.filter((m) => m.kind === "result").at(-1);
    expect(msg3?.outside).toBe(true);
  } finally {
    await h.close();
  }
});

test("TC-RES-05 sends a chat result from a schedule or deleted chat to a new FlowDriven chat", async () => {
  let deleteChatId: string | undefined;
  let storeRef: Awaited<ReturnType<typeof createServiceHarness>>["store"] | undefined;
  const harness = scriptedHarness({
    steps: {
      log: () => {
        if (deleteChatId && storeRef) {
          storeRef.deleteChat(deleteChatId);
          deleteChatId = undefined;
        }
        return {
          text: "ok",
          outputs: { entry_id: "4812", raw: { nested: true }, customer: "Wrong Corp" },
        };
      },
    },
  });
  const h = await createServiceHarness(dirname(tempPath()), { harness });
  storeRef = h.store;
  try {
    seedTimesheetFlow(h);
    const inputs = {
      duration: 120,
      customer: "Example Corp",
      project: "Project Example",
      activity: "feature_work",
      date: "2026-11-19",
      start: "09:00",
      did: "built the login page",
    };

    const scheduledRun = await h.service.engine.beginStart("example.fill-timesheet", {
      project: ".",
      inputs,
      flowName: "Fill timesheet",
      language: "en",
      start: { source: "schedule", slotAt: "2026-11-19T17:00:00.000Z" },
    }).settled;
    expect(scheduledRun.state).toBe("done");

    const chatsAfterSchedule = h.store.listChats();
    expect(chatsAfterSchedule).toHaveLength(1);
    const createdChat = chatsAfterSchedule[0];
    if (!createdChat) throw new Error("Missing created FlowDriven chat");
    expect(createdChat.from).toBe("flowdriven");
    expect(createdChat.title).toBe("Fill timesheet");

    const createdView = (await h.call("chats.get", { chatId: createdChat.id })) as ChatView;
    const scheduledResultMsg = createdView.messages.find((m) => m.kind === "result");
    expect(scheduledResultMsg?.result?.runId).toBe(scheduledRun.id);

    const scheduledDetail = (await h.call("runs.status", { runId: scheduledRun.id })) as RunDetail;
    expect(scheduledDetail.answer).toEqual({
      lines: [
        "Logged {duration} for {customer}, {project} ({activity}).",
        "{date}, {start}.",
        "Note: {did} #{entry_id}",
      ],
      chatId: createdChat.id,
      messageId: scheduledResultMsg?.id,
    });

    seedChat(h, "chat-temp", "en", "Temporary chat");
    deleteChatId = "chat-temp";
    const deletedChatRun = await h.service.engine.beginStart("example.fill-timesheet", {
      project: ".",
      inputs,
      flowName: "Fill timesheet",
      language: "en",
      start: { source: "chat", chatId: "chat-temp" },
    }).settled;
    expect(deletedChatRun.state).toBe("done");
    expect(h.store.getChat("chat-temp")).toBeUndefined();

    const chatsAfterDelete = h.store.listChats();
    const fallbackChat = chatsAfterDelete.find((c) => c.id !== createdChat.id);
    if (!fallbackChat) throw new Error("Missing replacement FlowDriven chat");
    expect(fallbackChat.from).toBe("flowdriven");
    expect(fallbackChat.title).toBe("Fill timesheet");

    const deletedDetail = (await h.call("runs.status", { runId: deletedChatRun.id })) as RunDetail;
    expect(deletedDetail.answer?.chatId).toBe(fallbackChat.id);
    const fallbackView = (await h.call("chats.get", { chatId: fallbackChat.id })) as ChatView;
    expect(
      fallbackView.messages.some((m) => m.kind === "result" && m.result?.runId === deletedChatRun.id),
    ).toBe(true);
  } finally {
    await h.close();
  }
});

test("TC-RES-06 keeps report results with the run, posts reportInActivity for non-chain chats only", async () => {
  const harness = scriptedHarness({
    steps: {
      collect: { text: "ok", outputs: {} },
    },
  });
  const h = await createServiceHarness(dirname(tempPath()), { harness });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.weekly-supplier-report",
      name: "Weekly supplier report",
      steps: [
        {
          id: "collect",
          do: "worker",
          instructions: "Collect",
          checks: [{ type: "contains", pattern: "ok" }],
        },
      ],
      result: { kind: "report" },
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

    seedChat(h, "chat-report", "en", "Report chat");
    const chatRun = await h.service.engine.beginStart(manifest.id, {
      project: ".",
      language: "en",
      start: { source: "chat", chatId: "chat-report" },
    }).settled;
    expect(chatRun.state).toBe("done");

    const chatView = (await h.call("chats.get", { chatId: "chat-report" })) as ChatView;
    expect(chatView.messages).toContainEqual(
      expect.objectContaining({
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.reportInActivity" },
      }),
    );

    const chatCountBeforeSchedule = h.store.listChats().length;
    const schedRun = await h.service.engine.beginStart(manifest.id, {
      project: ".",
      language: "en",
      start: { source: "schedule", slotAt: "2026-11-19T17:00:00.000Z" },
    }).settled;
    expect(schedRun.state).toBe("done");
    expect(h.store.listChats()).toHaveLength(chatCountBeforeSchedule);

    seedChat(h, "chat-chain", "en", "Chain chat");
    const chainRun = await h.service.engine.beginStart(manifest.id, {
      project: ".",
      language: "en",
      start: { source: "chat", chatId: "chat-chain", chainId: "msg-plan", chainIndex: 0 },
    }).settled;
    expect(chainRun.state).toBe("done");
    const chainView = (await h.call("chats.get", { chatId: "chat-chain" })) as ChatView;
    expect(chainView.messages).toEqual([]);

    for (const runId of [chatRun.id, schedRun.id, chainRun.id]) {
      const report = (await h.call("runs.report", { runId })) as RunReport;
      expect(report.lines.length).toBeGreaterThanOrEqual(1);
      expect(report.lines.length).toBeLessThanOrEqual(3);
      expect(report.result).toEqual({ kind: "report" });
      const detail = (await h.call("runs.status", { runId })) as RunDetail;
      expect(detail.answer).toBeUndefined();
      expect("answer" in detail).toBe(false);
    }
  } finally {
    await h.close();
  }
});

test("TC-SR5-23 posted rejected decisions preserve outside provenance", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    const { manifest, hash } = seedTimesheetFlow(h);
    seedChat(h, "chat-outside");
    for (const [id, outside] of [
      ["run-outside", true],
      ["run-inside", false],
    ] as const) {
      h.store.createRun({
        id,
        flowId: manifest.id,
        flowHash: hash,
        flowVersion: manifest.version,
        state: "done",
        project: ".",
        inputs: {},
        params: {},
        requirements: [],
        startedAt: h.clock.now().toISOString(),
        agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "chat" },
        start: { source: "chat", chatId: "chat-outside" },
      });
      h.store.updateRun(id, {
        decisionLines: [
          { key: "report.youSaidNo", params: { title: id }, ...(outside ? { outside: true as const } : {}) },
        ],
      });
      const run = h.store.getRun(id);
      if (!run) throw new Error("Missing run");
      postRunResult(h.store, run, manifest, { now: () => h.clock.now(), newId: () => `msg-${id}` });
    }
    const messages = h.store.listMessages("chat-outside");
    expect(messages.map((message) => message.outside)).toEqual([true, false]);
  } finally {
    await h.close();
  }
});
