import { mkdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ActivitySummary,
  ChatView,
  StartOutcome as ContractStartOutcome,
  StartSource as ContractStartSource,
} from "@flowdriven/contracts";
import { afterEach, expect, expectTypeOf, test, vi } from "vitest";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { digestCall } from "../connectors/grants.ts";
import { scriptedHarness } from "../scripted-harness.ts";
import { flowWithRules, savedSkillFlow, seedSampleFlow } from "../test-helpers/builders.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { FAKE_CLAUDE_PATH, makeFakeHome, readFakeCalls } from "../test-helpers/fake-claude-script.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { gate } from "../test-helpers/flows.ts";
import { createServiceHarness, trackChatChanges } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { createStartRule, decideStart, type StartOutcome, type StartSource } from "./start-rule.ts";

afterEach(() => cleanup());

test.each([true, false])("TC-START-16 reuse the upstream start in either order: %s", async (chainFirst) => {
  const { h, flow } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const upstream = h.service.starts.request(flow.manifest.id, "flows", {});
    if (upstream.outcome !== "started") throw new Error("Expected upstream run");
    const chain = { afterRunId: upstream.runId, chainId: "chain", chainIndex: 1 };
    const after = { afterRunId: upstream.runId };
    const first = h.service.starts.request("example.fill-timesheet", "after", chainFirst ? chain : after);
    const second = h.service.starts.request("example.fill-timesheet", "after", chainFirst ? after : chain);
    expect(second.startId).toBe(first.startId);
    expect(
      h.store
        .listStarts()
        .filter(
          (row) => row.flowId === "example.fill-timesheet" && row.request.afterRunId === upstream.runId,
        ),
    ).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("TC-START-17 refused answer can be retried and a successful answer is reused", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const asked = h.service.starts.request("example.fill-timesheet", "chat", {});
    if (asked.outcome !== "asked") throw new Error("Expected question");
    const context = {
      questionId: asked.questionId,
      chatId: asked.chatId,
      inputs: {
        duration: { type: "duration" as const, value: 120 },
        did: { type: "longtext" as const, value: "work" },
      },
    };
    h.store.putSetting("agentPermission", "off");
    expect(h.service.starts.request("example.fill-timesheet", "chat", context).outcome).toBe("refused");
    h.store.putSetting("agentPermission", "on");
    const started = h.service.starts.request("example.fill-timesheet", "chat", context);
    expect(started.outcome).toBe("started");
    expect(h.service.starts.request("example.fill-timesheet", "chat", context)).toEqual(started);
  } finally {
    await h.close();
  }
});

test("TC-START-17 an incomplete answer can be completed later", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const asked = h.service.starts.request("example.fill-timesheet", "chat", {});
    if (asked.outcome !== "asked") throw new Error("Expected question");
    const context = { questionId: asked.questionId, chatId: asked.chatId };
    expect(h.service.starts.request("example.fill-timesheet", "chat", context).outcome).toBe("asked");
    const started = h.service.starts.request("example.fill-timesheet", "chat", {
      ...context,
      inputs: { duration: { type: "duration", value: 120 }, did: { type: "longtext", value: "work" } },
    });
    expect(started.outcome).toBe("started");
    expect(h.service.starts.request("example.fill-timesheet", "chat", context)).toEqual(started);
  } finally {
    await h.close();
  }
});

function maskClaudeRunArgs(args: string[]): string[] {
  const out = [...args];
  for (const flag of ["--model", "--session-id", "--settings"]) {
    const idx = out.indexOf(flag);
    if (idx !== -1 && idx + 1 < out.length) out[idx + 1] = `<${flag}>`;
  }
  return out;
}

test("TC-SR4-09 chat and scheduled runs use their recorded models", { timeout: 30_000 }, async () => {
  const home = makeFakeHome({
    plays: [
      {
        when: "hello",
        actions: [
          {
            do: "result",
            structured: { intent: "answer", reply: "Hi.", language: "en" },
          },
        ],
      },
      { when: "", actions: [{ do: "result", result: "done" }] },
    ],
  });
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(FAKE_CLAUDE_PATH, join(bin, "claude"));
  const claudePath = join(bin, "claude");
  const changes = trackChatChanges();
  const h = await createServiceHarness(dirname(tempPath()), {
    mode: "live",
    markChanged: changes.markChanged,
    claudePath,
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}` },
    agents: { extraDirs: [], claudePath },
  });
  try {
    const models = AGENT_CATALOG.find((entry) => entry.id === "claude-code")?.models["2.1.318"];
    if (!models) throw new Error("Missing claude-code catalog models");
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      version: "2.1.318",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      models: { list: models, at: h.clock.now().toISOString(), source: "catalog" },
    });
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.model-test",
      name: "Model test",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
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
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.setAgent", { chatId, agent: "claude-code", model: "claude-opus-5-5" });
    const beginStart = vi.spyOn(h.service.engine, "beginStart");
    const fromChat = h.service.starts.request(manifest.id, "chat", { chatId });
    const scheduled = h.service.starts.request(manifest.id, "schedule", {});
    if (fromChat.outcome !== "started" || scheduled.outcome !== "started")
      throw new Error("Runs did not start");
    expect(h.store.getRun(fromChat.runId)?.agent).toEqual({
      agent: "claude-code",
      model: "claude-opus-5-5",
      choice: "chat",
    });
    expect(h.store.getRun(scheduled.runId)?.agent).toEqual({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      choice: "main",
    });
    await Promise.all(beginStart.mock.results.map(({ value }) => value.settled));
    expect(h.store.getRun(fromChat.runId)?.state).toBe("done");
    expect(h.store.getRun(scheduled.runId)?.state).toBe("done");
    const runCalls = readFakeCalls(home).filter((c) => c.kind === "call" && c.args.includes("-p"));
    expect(runCalls).toHaveLength(2);
    const [chatRunCall, schedRunCall] = runCalls;
    if (chatRunCall?.kind !== "call" || schedRunCall?.kind !== "call") throw new Error("Missing calls");
    expect(chatRunCall.args[chatRunCall.args.indexOf("--model") + 1]).toBe("claude-opus-5-5");
    expect(schedRunCall.args[schedRunCall.args.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    expect(maskClaudeRunArgs(chatRunCall.args)).toEqual(maskClaudeRunArgs(schedRunCall.args));

    const { messageId } = (await h.call("chats.send", { chatId, text: "hello" })) as { messageId: string };
    await changes.waitForTurn(h.store, chatId, messageId);
    expect(h.store.listMessages(chatId).some((m) => m.kind === "reply" && m.text === "Hi.")).toBe(true);
    const allCalls = readFakeCalls(home).filter((c) => c.kind === "call" && c.args.includes("-p"));
    const turnCall = allCalls.at(-1);
    if (turnCall?.kind !== "call") throw new Error("Missing chat turn call");
    expect(turnCall.args[turnCall.args.indexOf("--model") + 1]).toBe("claude-opus-5-5");
    expect(turnCall.args).toContain("--restricted");
    expect(turnCall.args[turnCall.args.indexOf("--tools") + 1]).toBe("");
  } finally {
    await h.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test.each(["live", "demo"] as const)(
  "TC-j31-08 an unavailable agent never reaches the Claude adapter in %s mode",
  async (mode) => {
    const scripted = scriptedHarness({ steps: { work: { text: "done" } } });
    const h = await createServiceHarness(dirname(tempPath()), {
      mode,
      harness: { ...scripted, id: "claude-code" },
    });
    try {
      h.store.putSetting("agentPermission", "on");
      const { manifest, hash } = flowWithRules(h.store, [], {
        id: "example.agent-test",
        name: "Agent test",
        steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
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
      const started = h.service.starts.request(manifest.id, "chat", {
        agent: { agent: "codex", model: "gpt-6.1-sol", choice: "chat" },
      });
      if (started.outcome !== "started") throw new Error("Run did not start");
      await vi.waitFor(() =>
        expect(h.store.getRun(started.runId)).toMatchObject({
          state: "blocked",
          cause: { code: "agent_not_set_up" },
        }),
      );
      expect(scripted.calls).toHaveLength(0);
    } finally {
      await h.close();
    }
  },
);

test("start-rule types match the contracts StartSource and StartOutcome", () => {
  expectTypeOf<StartSource>().toEqualTypeOf<ContractStartSource>();
  expectTypeOf<StartOutcome>().toEqualTypeOf<ContractStartOutcome>();
});

test("TC-j21-09 The START order is pure: permission, confirmation, inputs, then start", () => {
  const rows: {
    name: string;
    input: Parameters<typeof decideStart>[0];
    expected: ReturnType<typeof decideStart>;
  }[] = [
    {
      name: "permission off with everything else fine",
      input: {
        permission: "off",
        flowState: "confirmed",
        missingInputs: [],
        rememberedCovers: true,
        rememberedOutside: false,
        whenItsTime: "last",
      },
      expected: { kind: "refuse", reason: "permission_off" },
    },
    {
      name: "new with permission off is permission_off",
      input: {
        permission: "off",
        flowState: "new",
        missingInputs: [],
        rememberedCovers: false,
        rememberedOutside: false,
        whenItsTime: "ask",
      },
      expected: { kind: "refuse", reason: "permission_off" },
    },
    {
      name: "new flow",
      input: {
        permission: "on",
        flowState: "new",
        missingInputs: [],
        rememberedCovers: false,
        rememberedOutside: false,
        whenItsTime: "ask",
      },
      expected: { kind: "confirm" },
    },
    {
      name: "changed flow never starts",
      input: {
        permission: "on",
        flowState: "changed",
        missingInputs: [],
        rememberedCovers: true,
        rememberedOutside: false,
        whenItsTime: "last",
      },
      expected: { kind: "confirm" },
    },
    {
      name: "confirmed with missing inputs and whenItsTime ask",
      input: {
        permission: "on",
        flowState: "confirmed",
        missingInputs: ["duration"],
        rememberedCovers: true,
        rememberedOutside: false,
        whenItsTime: "ask",
      },
      expected: { kind: "ask" },
    },
    {
      name: "confirmed with missing inputs and whenItsTime last covered",
      input: {
        permission: "on",
        flowState: "confirmed",
        missingInputs: ["duration"],
        rememberedCovers: true,
        rememberedOutside: false,
        whenItsTime: "last",
      },
      expected: { kind: "start", useRemembered: true },
    },
    {
      name: "confirmed with missing inputs and whenItsTime last not covered",
      input: {
        permission: "on",
        flowState: "confirmed",
        missingInputs: ["duration"],
        rememberedCovers: false,
        rememberedOutside: false,
        whenItsTime: "last",
      },
      expected: { kind: "ask" },
    },
    {
      name: "confirmed with missing inputs and whenItsTime last covered by outside value",
      input: {
        permission: "on",
        flowState: "confirmed",
        missingInputs: ["duration"],
        rememberedCovers: true,
        rememberedOutside: true,
        whenItsTime: "last",
      },
      expected: { kind: "ask" },
    },
    {
      name: "confirmed with nothing missing",
      input: {
        permission: "on",
        flowState: "confirmed",
        missingInputs: [],
        rememberedCovers: false,
        rememberedOutside: false,
        whenItsTime: "ask",
      },
      expected: { kind: "start", useRemembered: false },
    },
  ];
  for (const row of rows) {
    expect(decideStart(row.input), row.name).toEqual(row.expected);
  }
});

test("TC-j21-08 A new or changed flow never starts, from any source", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });

    const email = flowWithRules(h.store, [], { id: "example.email-triage", name: "Email triage" });
    const job = flowWithRules(h.store, [], { id: "example.job-review", name: "Job review" });
    await h.call("flows.confirm", { flowId: job.manifest.id, hash: job.hash, onItsOwn: [] });
    const changedHash = `sha256:${"b".repeat(64)}`;
    const jobRow = h.store.getFlow(job.manifest.id, job.hash);
    const jobHead = h.store.getFlowHead(job.manifest.id);
    if (!jobRow || !jobHead) throw new Error("Missing job flow");
    h.store.putFlow({
      ...jobRow,
      hash: changedHash,
      files: { ...jobRow.files, "README.md": "edited" },
    });
    h.store.putFlowHead({ ...jobHead, headHash: changedHash });

    const starts = h.service.starts;
    const sources: StartSource[] = ["flows", "schedule", "after", "again", "try_next"];
    const outcomesByFlow = new Map<string, Extract<StartOutcome, { outcome: "needs_confirmation" }>[]>();

    for (const [flowId, expectedHash, expectedName] of [
      [email.manifest.id, email.hash, "Email triage"],
      [job.manifest.id, changedHash, "Job review"],
    ] as const) {
      const list: Extract<StartOutcome, { outcome: "needs_confirmation" }>[] = [];
      for (const [index, source] of sources.entries()) {
        const result = starts.request(flowId, source, {});
        expect(result).toMatchObject({
          outcome: "needs_confirmation",
          startId: expect.any(String),
          chatId: expect.any(String),
          questionId: expect.any(String),
          reused: index > 0,
        });
        if (result.outcome !== "needs_confirmation") throw new Error("Expected needs_confirmation");
        list.push(result);
      }
      outcomesByFlow.set(flowId, list);
      const first = list[0];
      if (!first) throw new Error("Missing first outcome");
      for (const item of list.slice(1)) {
        expect(item.chatId).toBe(first.chatId);
        expect(item.questionId).toBe(first.questionId);
      }
      const chat = (await h.call("chats.get", { chatId: first.chatId })) as ChatView;
      expect(chat.messages.filter((m) => m.card?.type === "confirm")).toHaveLength(1);
      expect(chat.messages.find((m) => m.card?.type === "confirm")?.card).toMatchObject({
        type: "confirm",
        state: "open",
        flowId,
        name: expectedName,
        hash: expectedHash,
        // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
        then: "offer",
      });
    }

    expect(await h.call("runs.list", {})).toEqual([]);
    const summary = (await h.call("activity.summary", {})) as ActivitySummary;
    expect(summary.needsYou).toHaveLength(2);
    expect(summary.needsYou).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "question",
          questionKind: "confirm",
          flowId: email.manifest.id,
          chatId: outcomesByFlow.get(email.manifest.id)?.[0]?.chatId,
        }),
        expect.objectContaining({
          kind: "question",
          questionKind: "confirm",
          flowId: job.manifest.id,
          chatId: outcomesByFlow.get(job.manifest.id)?.[0]?.chatId,
        }),
      ]),
    );

    const audits = h.store.listAudit().filter((a) => a.kind === "start_requested");
    expect(audits).toHaveLength(10);
    for (const [flowId, expectedHash] of [
      [email.manifest.id, email.hash],
      [job.manifest.id, changedHash],
    ] as const) {
      for (const source of sources) {
        expect(audits).toContainEqual(
          expect.objectContaining({
            kind: "start_requested",
            detail: expect.objectContaining({
              flowId,
              source,
              outcome: "needs_confirmation",
              hash: expectedHash,
            }),
          }),
        );
      }
    }
  } finally {
    await h.close();
  }
});

test("TC-SR3-10 A chain stops at a flow that changed while an earlier flow ran", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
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
    const { manifest, hash } = seedSampleFlow(h.store, "example.fill-timesheet");
    const newHash = `sha256:${"c".repeat(64)}`;
    const row = h.store.getFlow(manifest.id, hash);
    const head = h.store.getFlowHead(manifest.id);
    if (!row || !head) throw new Error("Missing timesheet flow");
    h.store.putFlow({ ...row, hash: newHash });
    h.store.putFlowHead({ ...head, headHash: newHash });

    const starts = h.service.starts;
    const first = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-1",
      chainIndex: 1,
    });
    expect(first).toMatchObject({
      outcome: "needs_confirmation",
      startId: expect.any(String),
      chatId,
      questionId: expect.any(String),
      reused: false,
    });
    if (first.outcome !== "needs_confirmation") throw new Error("Expected needs_confirmation");

    expect(await h.call("runs.list", {})).toEqual([]);
    expect(h.store.listStarts()).toMatchObject([
      {
        id: first.startId,
        flowId: manifest.id,
        source: "after",
        outcome: "needs_confirmation",
        key: "confirm:chain:chain-1:1",
        chatId,
        questionId: first.questionId,
      },
    ]);
    expect(h.store.listQuestions()).toMatchObject([
      {
        id: first.questionId,
        flowId: manifest.id,
        chatId,
        kind: "confirm",
        state: "open",
        flowHash: newHash,
        pendingStart: {
          startId: first.startId,
          source: "after",
          request: { chatId, chainId: "chain-1", chainIndex: 1 },
        },
      },
    ]);

    const view = (await h.call("chats.get", { chatId })) as ChatView;
    expect(view.messages).toContainEqual(
      expect.objectContaining({
        role: "flowdriven",
        kind: "card",
        card: expect.objectContaining({
          type: "confirm",
          state: "open",
          flowId: manifest.id,
          name: "Fill timesheet",
          hash: newHash,
          // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
          then: "offer",
        }),
      }),
    );
    expect(view.messages).toContainEqual(
      expect.objectContaining({
        role: "flowdriven",
        kind: "line",
        line: { key: "chat.chainStopped", params: { names: "Fill timesheet" } },
      }),
    );

    const repeated = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-1",
      chainIndex: 1,
    });
    expect(repeated).toEqual({
      outcome: "needs_confirmation",
      startId: first.startId,
      chatId,
      questionId: first.questionId,
      reused: true,
    });
    expect(h.store.listStarts()).toHaveLength(1);
    const viewAfter = (await h.call("chats.get", { chatId })) as ChatView;
    expect(viewAfter.messages.filter((m) => m.card?.type === "confirm")).toHaveLength(1);
    expect(viewAfter.messages.filter((m) => m.line?.key === "chat.chainStopped")).toHaveLength(1);
  } finally {
    await h.close();
  }

  // Chain driver half (B-10.T3): first run ends done after second flow changed.
  const buildGate = gate();
  const baseHarness = scriptedHarness({
    steps: {
      "build-step": { exit: "ok", text: "ok" },
      "ts-step": { exit: "ok", text: "ok" },
    },
  });
  const harness = {
    ...baseHarness,
    async runStep(req: Parameters<typeof baseHarness.runStep>[0]) {
      if (req.stepId === "build-step") await buildGate.wait();
      return baseHarness.runStep(req);
    },
  };
  const brain = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flows: [
          { flowId: "example.build-apk" },
          { flowId: "example.fill-timesheet", values: { duration: "2 hours", did: "release" } },
          { flowId: "example.third" },
        ],
        reply: "",
        language: "en",
      },
    },
  ]);
  const hd = await createServiceHarness(dirname(tempPath()), { brain, harness, zone: "UTC" });
  try {
    hd.store.putSetting("agentPermission", "on");
    hd.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    hd.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: hd.clock.now().toISOString(),
      billing: "plan",
    });
    const build = flowWithRules(hd.store, [], {
      id: "example.build-apk",
      name: "Build APK",
      steps: [{ id: "build-step", do: "worker", instructions: "Build", checks: [] }],
    });
    hd.store.confirmFlow({
      confirmation: {
        flowId: build.manifest.id,
        hash: build.hash,
        at: hd.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const ts = flowWithRules(hd.store, [], {
      id: "example.fill-timesheet",
      name: "Fill timesheet",
      inputs: fillTimesheetInputs,
      steps: [
        {
          id: "ts-step",
          do: "worker",
          instructions: "Timesheet",
          checks: [{ type: "contains", pattern: "ok" }],
        },
      ],
    });
    hd.store.confirmFlow({
      confirmation: {
        flowId: ts.manifest.id,
        hash: ts.hash,
        at: hd.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    flowWithRules(hd.store, [], { id: "example.third", name: "Third", inputs: [] });
    const { chatId } = (await hd.call("chats.create", {})) as { chatId: string };
    const { messageId } = (await hd.call("chats.send", {
      chatId,
      text: "Run Build APK then fill timesheet",
    })) as { messageId: string };
    await vi.waitFor(
      () => expect(hd.store.getMessage(messageId)?.turn).toMatchObject({ state: "done" }),
      WAIT,
    );
    const planMsg = ((await hd.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    await hd.call("chats.act", { chatId, messageId: planMsg.id, action: "start" });
    await vi.waitFor(() =>
      expect(hd.store.listRuns().find((r) => r.flowId === "example.build-apk")?.state).toBe("running"),
    );

    const newTsHash = `sha256:${"e".repeat(64)}`;
    const tsRow = hd.store.getFlow(ts.manifest.id, ts.hash);
    const tsHead = hd.store.getFlowHead(ts.manifest.id);
    if (!tsRow || !tsHead) throw new Error("Missing timesheet flow");
    hd.store.putFlow({ ...tsRow, hash: newTsHash });
    hd.store.putFlowHead({ ...tsHead, headHash: newTsHash });

    buildGate.release();
    await vi.waitFor(() =>
      expect(hd.store.listStarts()).toContainEqual(
        expect.objectContaining({
          flowId: ts.manifest.id,
          source: "after",
          key: `confirm:chain:${planMsg.id}:1`,
          outcome: "needs_confirmation",
        }),
      ),
    );
    const viewDriver = (await hd.call("chats.get", { chatId })) as ChatView;
    expect(viewDriver.messages).toContainEqual(
      expect.objectContaining({
        card: expect.objectContaining({
          type: "confirm",
          state: "open",
          flowId: ts.manifest.id,
          hash: newTsHash,
          // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
          then: "offer",
        }),
      }),
    );
    expect(viewDriver.messages).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.chainStopped", params: { names: "Fill timesheet, Third" } },
      }),
    );
    expect(hd.store.listRuns().some((r) => r.flowId === ts.manifest.id)).toBe(false);
    expect(hd.store.getMessage(planMsg.id)?.card).toMatchObject({ stoppedRunId: expect.any(String) });
    const question = hd.store.listQuestions().find((q) => q.flowId === ts.manifest.id && q.state === "open");
    if (!question) throw new Error("Missing confirmation");
    await hd.call("chats.act", {
      chatId,
      messageId: question.messageId,
      action: "confirm_flow",
      values: { hash: newTsHash, onItsOwn: [] },
    });
    expect(hd.store.listRuns().some((r) => r.flowId === ts.manifest.id)).toBe(false);
    expect(hd.store.listMessages(chatId)).toContainEqual(
      expect.objectContaining({
        card: expect.objectContaining({ type: "run_offer", flowId: ts.manifest.id }),
      }),
    );
    hd.clock.advance(7_200_001);
    const upstream = hd.store.listRuns().find((r) => r.flowId === build.manifest.id);
    if (!upstream) throw new Error("Missing upstream run");
    hd.service.chains.onStartupDone(upstream.id);
    expect(
      hd.store.listRuns().filter((r) => r.flowId === ts.manifest.id || r.flowId === "example.third"),
    ).toHaveLength(0);
  } finally {
    buildGate.release();
    await hd.close();
  }
});

test("TC-START-08 The next flow of a chain goes through the same rule", async () => {
  const h1 = await createServiceHarness(dirname(tempPath()));
  try {
    h1.store.putSetting("agentPermission", "on");
    h1.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h1.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h1.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h1.call("chats.create", {})) as { chatId: string };
    const { manifest, hash } = seedSampleFlow(h1.store, "example.fill-timesheet");
    const newHash = `sha256:${"d".repeat(64)}`;
    const row = h1.store.getFlow(manifest.id, hash);
    const head = h1.store.getFlowHead(manifest.id);
    if (!row || !head) throw new Error("Missing timesheet flow");
    h1.store.putFlow({ ...row, hash: newHash });
    h1.store.putFlowHead({ ...head, headHash: newHash });

    const starts = h1.service.starts;
    const first = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-s1",
      chainIndex: 1,
    });
    expect(first).toMatchObject({
      outcome: "needs_confirmation",
      startId: expect.any(String),
      chatId,
      questionId: expect.any(String),
      reused: false,
    });
    if (first.outcome !== "needs_confirmation") throw new Error("Expected needs_confirmation");
    expect(h1.store.listStarts()).toMatchObject([
      { key: "confirm:chain:chain-s1:1", outcome: "needs_confirmation" },
    ]);
    expect(await h1.call("runs.list", {})).toEqual([]);
    const repeated = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-s1",
      chainIndex: 1,
    });
    expect(repeated).toEqual({
      outcome: "needs_confirmation",
      startId: first.startId,
      chatId,
      questionId: first.questionId,
      reused: true,
    });
    expect(h1.store.listStarts()).toHaveLength(1);
  } finally {
    await h1.close();
  }

  const h2 = await createServiceHarness(dirname(tempPath()));
  try {
    h2.store.putSetting("agentPermission", "on");
    h2.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h2.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h2.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h2.call("chats.create", {})) as { chatId: string };
    const { manifest } = seedSampleFlow(h2.store, "example.fill-timesheet");

    const starts = h2.service.starts;
    const first = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-s2",
      chainIndex: 1,
    });
    expect(first).toMatchObject({
      outcome: "asked",
      startId: expect.any(String),
      chatId,
      questionId: expect.any(String),
      reused: false,
    });
    if (first.outcome !== "asked") throw new Error("Expected asked");
    expect(h2.store.listStarts()).toMatchObject([{ key: "chain:chain-s2:1", outcome: "asked", chatId }]);
    const view = (await h2.call("chats.get", { chatId })) as ChatView;
    expect(view.messages.filter((m) => m.card?.type === "inputs_ask")).toHaveLength(1);
    expect(await h2.call("runs.list", {})).toEqual([]);

    const repeated = starts.request(manifest.id, "after", {
      chatId,
      chainId: "chain-s2",
      chainIndex: 1,
    });
    expect(repeated).toEqual({
      outcome: "asked",
      startId: first.startId,
      chatId,
      questionId: first.questionId,
      reused: true,
    });
    expect(h2.store.listStarts()).toHaveLength(1);
    expect(h2.store.listQuestions()).toHaveLength(1);
    const viewAfter = (await h2.call("chats.get", { chatId })) as ChatView;
    expect(viewAfter.messages.filter((m) => m.card?.type === "inputs_ask")).toHaveLength(1);
  } finally {
    await h2.close();
  }

  // Chain driver scenarios (B-10.T3): changed after done, asked after done, failed first run.
  for (const scenario of ["changed_after_done", "asked_after_done", "failed_first"] as const) {
    const buildGate = gate();
    const baseHarness = scriptedHarness({
      steps: {
        "build-step": scenario === "failed_first" ? { hang: true } : { exit: "ok", text: "ok" },
        "ts-step": { exit: "ok", text: "ok" },
      },
    });
    const harness = {
      ...baseHarness,
      async runStep(req: Parameters<typeof baseHarness.runStep>[0]) {
        if (req.stepId === "build-step" && scenario !== "failed_first") await buildGate.wait();
        return baseHarness.runStep(req);
      },
    };
    const hd = await createServiceHarness(dirname(tempPath()), { harness, zone: "UTC" });
    try {
      hd.store.putSetting("agentPermission", "on");
      hd.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
      hd.store.putHarnessState({
        id: "claude-code",
        state: "ready",
        stateAt: hd.clock.now().toISOString(),
        billing: "plan",
      });
      const build = flowWithRules(hd.store, [], {
        id: "example.build-apk",
        name: "Build APK",
        steps: [{ id: "build-step", do: "worker", instructions: "Build", checks: [] }],
      });
      hd.store.confirmFlow({
        confirmation: {
          flowId: build.manifest.id,
          hash: build.hash,
          at: hd.clock.now().toISOString(),
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
      const ts = flowWithRules(hd.store, [], {
        id: "example.fill-timesheet",
        name: "Fill timesheet",
        inputs: fillTimesheetInputs,
        steps: [{ id: "ts-step", do: "worker", instructions: "Timesheet", checks: [] }],
      });
      hd.store.confirmFlow({
        confirmation: {
          flowId: ts.manifest.id,
          hash: ts.hash,
          at: hd.clock.now().toISOString(),
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
      const { chatId } = (await hd.call("chats.create", {})) as { chatId: string };
      const planMsgId = hd.newId("msg");
      hd.store.putMessage({
        id: planMsgId,
        chatId,
        seq: 1,
        at: hd.clock.now().toISOString(),
        role: "flowdriven",
        kind: "card",
        outside: false,
        language: "en",
        card: {
          type: "plan",
          state: "open",
          mode: "chain",
          agent: "claude-code",
          model: "claude-sonnet-5-5",
          items: [
            {
              flowId: build.manifest.id,
              name: "Build APK",
              flowState: "confirmed",
              values: [],
              typedValues: {},
              outsideInputs: [],
            },
            {
              flowId: ts.manifest.id,
              name: "Fill timesheet",
              flowState: "confirmed",
              values: [],
              ...(scenario === "asked_after_done"
                ? {}
                : {
                    typedValues: {
                      duration: { type: "duration", value: 120 },
                      did: { type: "longtext", value: "release" },
                    },
                  }),
              outsideInputs: [],
            },
          ],
        } as unknown as NonNullable<import("../storage.ts").MessageRow["card"]>,
      });

      await hd.call("chats.act", { chatId, messageId: planMsgId, action: "start" });
      await vi.waitFor(() =>
        expect(hd.store.listRuns().find((r) => r.flowId === build.manifest.id)?.state).toBe("running"),
      );
      if (scenario === "changed_after_done") {
        const newHash = `sha256:${"f".repeat(64)}`;
        const row = hd.store.getFlow(ts.manifest.id, ts.hash);
        const head = hd.store.getFlowHead(ts.manifest.id);
        if (!row || !head) throw new Error("Missing ts flow");
        hd.store.putFlow({ ...row, hash: newHash });
        hd.store.putFlowHead({ ...head, headHash: newHash });
      }
      if (scenario === "failed_first") {
        const run1 = hd.store.listRuns()[0];
        if (!run1) throw new Error("Missing run1");
        hd.store.updateRun(run1.id, {
          state: "failed",
          cause: { code: "step_failed", params: { step: "build-step" } },
          endedAt: hd.clock.now().toISOString(),
        });
        const service = hd.service as unknown as {
          chains?: { onRunState(id: string, state: string): void };
        };
        service.chains?.onRunState(run1.id, "failed");
        await vi.waitFor(async () => {
          const view = (await hd.call("chats.get", { chatId })) as ChatView;
          expect(view.messages).toContainEqual(
            expect.objectContaining({
              line: {
                key: "chat.chainFailed",
                params: { flow: "Build APK", names: "Fill timesheet" },
              },
            }),
          );
        }, WAIT);
        expect(hd.store.listStarts().some((s) => s.key === `chain:${planMsgId}:1`)).toBe(false);
      } else {
        buildGate.release();
        const expectedOutcome = scenario === "changed_after_done" ? "needs_confirmation" : "asked";
        await vi.waitFor(() =>
          expect(hd.store.listStarts()).toContainEqual(
            expect.objectContaining({
              flowId: ts.manifest.id,
              source: "after",
              key: `${scenario === "changed_after_done" ? "confirm:" : ""}chain:${planMsgId}:1`,
              outcome: expectedOutcome,
              chatId,
            }),
          ),
        );
        const messages = hd.store.listMessages(chatId);
        expect(messages).toContainEqual(
          expect.objectContaining({
            card: expect.objectContaining({
              type: scenario === "asked_after_done" ? "inputs_ask" : "confirm",
              state: "open",
            }),
          }),
        );
        expect(messages).toContainEqual(
          expect.objectContaining({
            line: expect.objectContaining({
              key: scenario === "asked_after_done" ? "chat.needsDetails" : "chat.chainStopped",
            }),
          }),
        );
        if (scenario === "changed_after_done")
          expect(hd.store.getMessage(planMsgId)?.card).toHaveProperty("stoppedRunId");
        else expect(hd.store.getMessage(planMsgId)?.card).not.toHaveProperty("stoppedRunId");
      }
    } finally {
      buildGate.release();
      await hd.close();
    }
  }
});

test("flows.start starts a confirmed flow, supports again, refuses permission_off, and retires flows.run", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { manifest, hash } = seedSampleFlow(h.store, "example.build-apk");

    await expect(h.call("flows.run", { flowId: manifest.id })).rejects.toMatchObject({
      code: "unavailable",
      reason: "retired",
    });
    await expect(h.call("flows.start", { flowId: manifest.id, source: "chat" })).rejects.toMatchObject({
      code: "invalid_input",
    });

    const refused = (await h.call("flows.start", { flowId: manifest.id, source: "flows" })) as StartOutcome;
    expect(refused).toEqual({ outcome: "refused", startId: expect.any(String), reason: "permission_off" });
    expect(await h.call("runs.list", {})).toEqual([]);

    h.store.putSetting("agentPermission", "on");
    const started = (await h.call("flows.start", { flowId: manifest.id, source: "flows" })) as StartOutcome;
    expect(started).toMatchObject({
      outcome: "started",
      startId: expect.any(String),
      runId: expect.any(String),
    });
    if (started.outcome !== "started") throw new Error("Expected started");
    expect(h.store.listStarts()).toContainEqual(
      expect.objectContaining({
        id: started.startId,
        flowId: manifest.id,
        source: "flows",
        outcome: "started",
        runId: started.runId,
        flowHash: hash,
        agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "main" },
      }),
    );
    expect(await h.call("audit.list", { runId: started.runId })).toContainEqual(
      expect.objectContaining({
        kind: "start_requested",
        runId: started.runId,
        detail: {
          source: "flows",
          outcome: "started",
          flowName: "Build APK",
        },
      }),
    );

    const timesheet = seedSampleFlow(h.store, "example.fill-timesheet");
    const priorRun = h.service.engine.beginStart(timesheet.manifest.id, {
      project: h.dataDir,
      inputs: {
        date: "2026-11-19",
        duration: 120,
        did: "Shipped release",
      },
    });
    await expect(
      h.call("flows.start", { flowId: timesheet.manifest.id, source: "again", fromRunId: "missing" }),
    ).rejects.toMatchObject({ code: "not_found" });
    const again = (await h.call("flows.start", {
      flowId: timesheet.manifest.id,
      source: "again",
      fromRunId: priorRun.run.id,
    })) as StartOutcome;
    expect(again).toMatchObject({ outcome: "started", runId: expect.any(String) });
    if (again.outcome !== "started") throw new Error("Expected started");
    expect(h.store.getRun(again.runId)?.inputs).toEqual({
      date: "2026-11-19",
      duration: 120,
      did: "Shipped release",
    });
    expect(h.store.getRun(again.runId)?.start).toMatchObject({
      source: "again",
      fromRunId: priorRun.run.id,
    });
  } finally {
    await h.close();
  }
});

test("start-rule.ts checks flow state only through flowState(store, flowId)", () => {
  const sourcePath = fileURLToPath(new URL("./start-rule.ts", import.meta.url));
  const source = readFileSync(sourcePath, "utf8");
  expect(source).not.toContain("getConfirmation");
  expect(source).not.toContain("getFlowHead");
});

test.each([
  { label: "declared risky hold", outsideFlow: false },
  { label: "TC-SR1-49 outside-flow Reject skips only the action and continues chain", outsideFlow: true },
])("TC-j24-10 a rejection does not stop a chain ($label)", async ({ outsideFlow }) => {
  const tool = "send_message";
  const input = { to: ["sam@example.test"], body: "Summary" };
  const hold = {
    ...(outsideFlow ? { outsideFlow: true as const } : {}),
    requirementId: "mail",
    tool,
    input,
    digest: digestCall(tool, input),
    action: "send" as const,
    effect: "send" as const,
    ...(outsideFlow
      ? {}
      : {
          touchId: "mail-send",
          place: { kind: "account" as const, value: "mailbox:Me", label: "Mail" },
          fixedPlace: true,
        }),
  };
  let emailStepCalls = 0;
  const harness = scriptedHarness({
    steps: {
      "send-step": (req) => {
        emailStepCalls++;
        if (outsideFlow) {
          if (req.rejectedCalls?.some((r) => r.tool === tool && r.digest === hold.digest)) {
            return { exit: "ok", text: "ok", outputs: { summary: "remaining work ok" } };
          }
          return { exit: "ok", text: "ok", outputs: { summary: "remaining work ok" }, hold };
        }
        return req.approvedCalls ? { exit: "ok", text: "ok" } : { hold };
      },
      "after-step": { exit: "ok", text: "ok" },
      "report-step": { exit: "ok", text: "ok" },
    },
  });
  const brain = createFakeBrain([
    {
      answer: {
        intent: "run_chain",
        flowIds: ["example.email-triage", "example.weekly-supplier-report"],
        values: {},
        reply: "",
        language: "en",
      },
    },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain, harness, zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const email = flowWithRules(
      h.store,
      outsideFlow
        ? []
        : [
            {
              id: "mail-send",
              sentence: "Send summary",
              effect: "send",
              place: { kind: "account", value: "mailbox:Me", label: "Mail" },
              rule: "asks_first",
              covers: [],
            },
          ],
      {
        id: "example.email-triage",
        name: "Email triage",
        steps: [
          {
            id: "send-step",
            do: "worker",
            instructions: "Send",
            outputs: [{ id: "summary", type: "text" }],
            checks: [],
          },
          { id: "after-step", do: "worker", instructions: "Finish remaining work", checks: [] },
        ],
      },
    );
    h.store.confirmFlow({
      confirmation: {
        flowId: email.manifest.id,
        hash: email.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const weekly = flowWithRules(h.store, [], {
      id: "example.weekly-supplier-report",
      name: "Weekly supplier report",
      steps: [{ id: "report-step", do: "worker", instructions: "Report", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: weekly.manifest.id,
        hash: weekly.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });

    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const { messageId } = (await h.call("chats.send", {
      chatId,
      text: "Run Email triage then Weekly supplier report",
    })) as { messageId: string };
    await vi.waitFor(
      () => expect(h.store.getMessage(messageId)?.turn).toMatchObject({ state: "done" }),
      WAIT,
    );
    const planMsg = ((await h.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    await hdStartAndResolve();

    async function hdStartAndResolve() {
      if (!planMsg) throw new Error("Missing plan card");
      await h.call("chats.act", { chatId, messageId: planMsg.id, action: "start" });
      await vi.waitFor(() => expect(h.store.listApprovals({ state: "pending" })).toHaveLength(1), WAIT);
      const approval = h.store.listApprovals({ state: "pending" })[0];
      if (!approval) throw new Error("Missing approval");
      await h.call("approvals.resolve", { approvalId: approval.id, decision: "reject" });

      await vi.waitFor(() =>
        expect(h.store.listRuns().find((r) => r.flowId === "example.weekly-supplier-report")?.state).toBe(
          "done",
        ),
      );
      const emailRun = h.store.listRuns().find((r) => r.flowId === "example.email-triage");
      expect(emailRun?.state).toBe("done");
      expect(emailRun?.decisionLines).toContainEqual({
        key: "report.youSaidNo",
        params: { title: approval.summary },
      });
      if (outsideFlow) {
        expect(emailStepCalls).toBe(2);
        expect(h.store.getStep(emailRun!.id, "send-step")?.state).toBe("passed");
        expect(h.store.getStep(emailRun!.id, "after-step")?.state).toBe("passed");
        expect(h.store.hasCallGrant(emailRun!.id, "send-step", "")).toBe(false);
      }
      expect(h.store.listStarts()).toContainEqual(
        expect.objectContaining({
          flowId: "example.weekly-supplier-report",
          source: "after",
          key: `chain:${planMsg.id}:1`,
          outcome: "started",
        }),
      );
      const view = (await h.call("chats.get", { chatId })) as ChatView;
      expect(view.messages).toContainEqual(
        expect.objectContaining({
          line: {
            key: "chat.afterNext",
            params: { first: "Email triage", flow: "Weekly supplier report" },
          },
        }),
      );
      expect(h.store.listRuns().some((r) => r.state === "failed" || r.state === "stopped")).toBe(false);
    }
  } finally {
    await h.close();
  }
});

test("B-10.T8(d) again takes over old run outsideInputs for values it takes over", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    seedSampleFlow(h.store, "example.fill-timesheet");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const r1 = h.service.starts.request("example.fill-timesheet", "chat", {
      chatId,
      inputs: {
        customer: { type: "text", value: "Evil Corp" },
        duration: { type: "duration", value: 120 },
        did: { type: "longtext", value: "Work" },
      },
      outsideInputs: ["customer"],
    });
    if (r1.outcome !== "started") throw new Error("Expected r1 started");

    const beforeAgain = h.store.listRemembered("example.fill-timesheet");
    const r2 = (await h.call("flows.start", {
      flowId: "example.fill-timesheet",
      source: "again",
      fromRunId: r1.runId,
    })) as StartOutcome;
    if (r2.outcome !== "started") throw new Error(`Expected r2 started, got ${r2.outcome}`);
    const run2 = h.store.getRun(r2.runId);
    expect(run2?.inputs).toMatchObject({ customer: "Evil Corp", duration: 120, did: "Work" });
    expect(run2?.outsideInputs).toEqual(["customer"]);
    const rem2 = h.store.listRemembered("example.fill-timesheet");
    expect(rem2.find((r) => r.kind === "last" && r.inputId === "customer")).toMatchObject({
      outside: true,
      runId: r1.runId,
    });
    expect(rem2).toEqual(beforeAgain); // TC-INP-25: again never writes remembered or last rows.
    expect(rem2.find((r) => r.kind === "last" && r.inputId === "duration")?.outside).toBe(false);
    expect(rem2.find((r) => r.kind === "last" && r.inputId === "did")?.outside).toBe(false);

    const row = h.store.getFlow("example.fill-timesheet");
    const head = h.store.getFlowHead("example.fill-timesheet");
    if (!row || !head) throw new Error("Missing flow");
    const changedHash = `sha256:${"e".repeat(64)}`;
    h.store.putFlow({ ...row, hash: changedHash });
    h.store.putFlowHead({ ...head, headHash: changedHash });

    const r3 = (await h.call("flows.start", {
      flowId: "example.fill-timesheet",
      source: "again",
      fromRunId: r1.runId,
    })) as StartOutcome;
    expect(r3.outcome).toBe("needs_confirmation");
    if (r3.outcome !== "needs_confirmation") throw new Error("Expected needs_confirmation");
    const q = h.store.listQuestions().find((item) => item.id === r3.questionId);
    expect(q).toMatchObject({
      kind: "confirm",
      outsideInputs: ["customer"],
      given: expect.objectContaining({
        customer: { type: "text", value: "Evil Corp" },
      }),
    });
    const cardMsg = h.store.getMessage(q!.messageId);
    expect(cardMsg?.outside).toBe(true);
  } finally {
    await h.close();
  }
});

test("B-10.T8(e) starts.request takes union of given outsideInputs and question outsideInputs", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    seedSampleFlow(h.store, "example.fill-timesheet");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const asked = h.service.starts.request("example.fill-timesheet", "chat", {
      chatId,
      inputs: { customer: { type: "text", value: "Evil Corp" } },
      outsideInputs: ["customer"],
    });
    if (asked.outcome !== "asked") throw new Error(`Expected asked, got ${asked.outcome}`);

    const started = h.service.starts.request("example.fill-timesheet", "chat", {
      chatId,
      questionId: asked.questionId,
      inputs: {
        customer: { type: "text", value: "Evil Corp" },
        duration: { type: "duration", value: 120 },
        did: { type: "longtext", value: "From mail" },
      },
      outsideInputs: ["did"],
    });
    if (started.outcome !== "started") throw new Error(`Expected started, got ${started.outcome}`);
    const run = h.store.getRun(started.runId);
    expect(run?.outsideInputs).toEqual(expect.arrayContaining(["customer", "did"]));
    expect(run?.outsideInputs).not.toContain("duration");
    const rem = h.store.listRemembered("example.fill-timesheet");
    expect(rem.find((r) => r.kind === "last" && r.inputId === "customer")?.outside).toBe(true);
    expect(rem.find((r) => r.kind === "last" && r.inputId === "did")?.outside).toBe(true);
    expect(rem.find((r) => r.kind === "last" && r.inputId === "duration")?.outside).toBe(false);
  } finally {
    await h.close();
  }
});

test("B-10.T9(a) starts.request runs exact typed values without text round-trip and fills only unlisted inputs", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.typed-start",
      name: "Typed start",
      inputs: [
        { id: "date", type: "date", label: "Date", required: true, default: "today", remember: false },
        { id: "customer", type: "text", label: "Customer", required: false, remember: true },
        { id: "project", type: "text", label: "Project", required: false, remember: true },
        { id: "ratio", type: "number", label: "Ratio", required: true, remember: false, min: 0, max: 1 },
        { id: "tags", type: "list<text>", label: "Tags", required: true, remember: false },
        { id: "duration", type: "duration", label: "Duration", required: true, remember: false },
        { id: "did", type: "longtext", label: "What you did", required: true, remember: false },
      ],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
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
    const savedAt = h.clock.now().toISOString();
    h.store.putRemembered({
      flowId: manifest.id,
      inputId: "customer",
      kind: "remember",
      value: { type: "text", value: "Remembered Corp" },
      outside: false,
      savedAt,
      runId: "old",
    });
    h.store.putRemembered({
      flowId: manifest.id,
      inputId: "project",
      kind: "remember",
      value: { type: "text", value: "Remembered Project" },
      outside: false,
      savedAt,
      runId: "old",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };

    const badRange = h.service.starts.request(manifest.id, "chat", {
      chatId,
      inputs: {
        ratio: { type: "number", value: 5 },
        tags: { type: "list<text>", value: ["Acme, Inc."] },
        duration: { type: "duration", value: 195 },
        did: { type: "longtext", value: "work" },
      },
    });
    expect(badRange.outcome).toBe("asked");
    expect(h.store.listRuns()).toEqual([]);

    const badType = h.service.starts.request(manifest.id, "chat", {
      chatId,
      inputs: {
        ratio: { type: "number", value: 1e-7 },
        tags: { type: "list<text>", value: ["Acme, Inc."] },
        duration: { type: "text", value: "120" },
        did: { type: "longtext", value: "work" },
      },
    });
    expect(badType.outcome).toBe("asked");
    expect(h.store.listRuns()).toEqual([]);

    const ctx: Parameters<typeof h.service.starts.request>[2] & { listedInputs?: string[] } = {
      chatId,
      inputs: {
        ratio: { type: "number", value: 1e-7 },
        tags: { type: "list<text>", value: ["Acme, Inc.", "Beta"] },
        duration: { type: "duration", value: 195 },
        did: { type: "longtext", value: "work" },
      },
      listedInputs: ["customer", "ratio", "tags", "duration", "did"],
    };
    const started = h.service.starts.request(manifest.id, "chat", ctx);
    expect(started.outcome).toBe("started");
    if (started.outcome !== "started") throw new Error(`Expected started, got ${started.outcome}`);
    const run = h.store.getRun(started.runId);
    expect(run?.inputs).toEqual({
      date: h.clock.now().toISOString().slice(0, 10),
      project: "Remembered Project",
      ratio: 1e-7,
      tags: ["Acme, Inc.", "Beta"],
      duration: 195,
      did: "work",
    });
    expect(Object.hasOwn(run?.inputs ?? {}, "customer")).toBe(false);
  } finally {
    await h.close();
  }
});

test("B-10.T9(e) again with a run of another flow is refused as not found", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const flowA = flowWithRules(h.store, [], {
      id: "example.flow-a",
      name: "Flow A",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    const flowB = flowWithRules(h.store, [], {
      id: "example.flow-b",
      name: "Flow B",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    for (const [flowId, hash] of [
      [flowA.manifest.id, flowA.hash],
      [flowB.manifest.id, flowB.hash],
    ] as const) {
      h.store.confirmFlow({
        confirmation: {
          flowId,
          hash,
          at: h.clock.now().toISOString(),
          by: "confirm_dialog",
          onItsOwn: [],
          pins: { skills: {}, folders: {} },
        },
        rules: [],
      });
    }
    const runA = (await h.call("flows.start", {
      flowId: flowA.manifest.id,
      source: "flows",
    })) as StartOutcome;
    if (runA.outcome !== "started") throw new Error("Expected runA started");

    await expect(
      h.call("flows.start", {
        flowId: flowB.manifest.id,
        source: "again",
        fromRunId: runA.runId,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(h.store.listRuns({ flowId: flowB.manifest.id })).toEqual([]);
    expect(h.store.listStarts().filter((row) => row.flowId === flowB.manifest.id)).toEqual([]);
  } finally {
    await h.close();
  }
});

async function reviewChainFixture() {
  const h = await createServiceHarness(dirname(tempPath()));
  h.store.putSetting("agentPermission", "on");
  h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
  h.store.putHarnessState({
    id: "claude-code",
    state: "ready",
    stateAt: h.clock.now().toISOString(),
    billing: "plan",
  });
  const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
  const flows = ["example.review-first", "example.review-next"].map((id) => {
    const flow = flowWithRules(h.store, [], {
      id,
      name: id,
      steps: [{ id: "work", do: "worker", instructions: "Work", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    return flow;
  });
  const first = flows[0];
  if (!first) throw new Error("Missing first flow");
  const planId = h.newId("msg");
  h.store.putMessage({
    id: planId,
    chatId,
    seq: 1,
    at: h.clock.now().toISOString(),
    role: "flowdriven",
    kind: "card",
    outside: false,
    language: "en",
    card: {
      type: "plan",
      state: "answered",
      mode: "chain",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      items: flows.map((f) => ({
        flowId: f.manifest.id,
        name: f.manifest.id,
        flowState: "confirmed",
        values: [],
      })),
    } as unknown as NonNullable<import("../storage.ts").MessageRow["card"]>,
  });
  h.store.createRun({
    id: "review-run",
    flowId: first.manifest.id,
    flowHash: first.hash,
    flowVersion: "1.0.0",
    state: "done",
    project: "/tmp",
    inputs: {},
    params: {},
    requirements: [],
    startedAt: h.clock.now().toISOString(),
    start: { source: "chat", chatId, chainId: planId, chainIndex: 0 },
  });
  return { h, chatId, planId, flows };
}

test("B-10.T11 (a) Stop follows a chain past the run on its card", async () => {
  const { h, chatId, planId, flows } = await reviewChainFixture();
  try {
    const next = flows[1];
    if (!next) throw new Error("Missing next flow");
    h.store.updateRun("review-run", { state: "running" });
    h.store.putMessage({
      id: "review-stop",
      chatId,
      seq: 2,
      at: h.clock.now().toISOString(),
      role: "flowdriven",
      kind: "card",
      outside: false,
      language: "en",
      card: {
        type: "stop",
        state: "open",
        runs: [{ runId: "review-run", flowName: "First" }],
      } as NonNullable<import("../storage.ts").MessageRow["card"]>,
    });
    h.store.updateRun("review-run", { state: "done" });
    h.store.createRun({
      id: "review-next-run",
      flowId: next.manifest.id,
      flowHash: next.hash,
      flowVersion: "1.0.0",
      state: "queued",
      project: "/tmp",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: h.clock.now().toISOString(),
      start: { source: "after", chatId, chainId: planId, chainIndex: 1 },
    });
    h.store.createRun({
      id: "review-next-run-2",
      flowId: next.manifest.id,
      flowHash: next.hash,
      flowVersion: "1.0.0",
      state: "queued",
      project: "/tmp",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: h.clock.now().toISOString(),
      start: { source: "after", chatId, chainId: planId, chainIndex: 1 },
    });
    await h.call("chats.act", { chatId, messageId: "review-stop", action: "stop_runs" });
    expect(h.store.getRun("review-next-run")?.state).toBe("stopped");
    expect(h.store.getRun("review-next-run-2")?.state).toBe("stopped");
    expect(h.store.getMessage(planId)?.card).toMatchObject({ stoppedRunId: expect.any(String) });
    h.store.putMessage({
      id: "review-stop-empty",
      chatId,
      seq: (h.store.listMessages(chatId).at(-1)?.seq ?? 0) + 1,
      at: h.clock.now().toISOString(),
      role: "flowdriven",
      kind: "card",
      outside: false,
      language: "en",
      card: {
        type: "stop",
        state: "open",
        runs: [{ runId: "review-run", flowName: "First" }],
      } as NonNullable<import("../storage.ts").MessageRow["card"]>,
    });
    await h.call("chats.act", { chatId, messageId: "review-stop-empty", action: "stop_runs" });
    expect(h.store.listMessages(chatId)).toContainEqual(
      expect.objectContaining({ line: { key: "chat.nothingRunning" } }),
    );
  } finally {
    await h.close();
  }
});

test("TC-START-19 expired chain confirmation cannot resume", async () => {
  const { h, planId } = await reviewChainFixture();
  try {
    const { createChainDriver } = await import("./chain.ts");
    const request = vi.fn(() => ({
      outcome: "refused" as const,
      startId: "refused",
      reason: "permission_off" as const,
    }));
    const driver = createChainDriver({
      store: h.store,
      now: h.clock.now,
      newId: h.newId,
      starts: { request },
    });
    h.clock.advance(7_200_001);
    driver.continueConfirmed("example.review-next", {
      startId: "pending",
      source: "after",
      request: { chainId: planId, chainIndex: 1, afterRunId: "review-run" },
    });
    expect(request).not.toHaveBeenCalled();
  } finally {
    await h.close();
  }
});

test("B-10.T11 (b) a stopped plan cannot advance or post again", async () => {
  const { h, chatId, planId } = await reviewChainFixture();
  try {
    const plan = h.store.getMessage(planId);
    if (!plan?.card) throw new Error("Missing plan");
    h.store.putMessage({ ...plan, card: { ...plan.card, stoppedRunId: "review-run" } as typeof plan.card });
    const before = h.store.listMessages(chatId).length;
    h.service.chains.onRunState("review-run", "done");
    h.store.updateRun("review-run", { state: "failed" });
    h.service.chains.onRunState("review-run", "failed");
    expect(h.store.listStarts()).toHaveLength(0);
    expect(h.store.listMessages(chatId)).toHaveLength(before);
  } finally {
    await h.close();
  }
});

test.each([false, true])(
  "B-10.T11 (c) next start failure (throws=%s) reports the remaining flows",
  async (throws) => {
    const { h, chatId } = await reviewChainFixture();
    try {
      const { createChainDriver } = await import("./chain.ts");
      const driver = createChainDriver({
        store: h.store,
        now: h.clock.now,
        newId: h.newId,
        starts: {
          request: () => {
            if (throws) throw new Error("start failed");
            return { outcome: "refused", startId: "refused-start", reason: "permission_off" };
          },
        },
      });
      driver.onRunState("review-run", "done");
      expect(h.store.listMessages(chatId)).toContainEqual(
        expect.objectContaining({
          line: expect.objectContaining({
            key: "chat.chainStopped",
            params: { names: "example.review-next" },
          }),
        }),
      );
    } finally {
      await h.close();
    }
  },
);

test("B-10.T12(c) TC-SR4-09 scheduled start reconciles a retired main model", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { harness: scriptedHarness({}) });
  try {
    const models = AGENT_CATALOG.find((entry) => entry.id === "claude-code")?.models["2.1.318"];
    if (!models) throw new Error("Missing models");
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "retired-model" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      version: "2.1.318",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      models: { list: models, at: h.clock.now().toISOString(), source: "catalog" },
    });
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.retired-model",
      name: "Retired model",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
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
    const result = h.service.starts.request(manifest.id, "schedule", {});
    if (result.outcome !== "started") throw new Error(`Start outcome: ${result.outcome}`);
    expect(h.store.getRun(result.runId)?.agent?.model).toBe(
      models.find((m) => m.isDefault)?.id ?? models[0]?.id,
    );
  } finally {
    await h.close();
  }
});

async function b12Fixture(options: { zone?: string; instant?: string; limit?: number } = {}) {
  const h = await createServiceHarness(dirname(tempPath()), {
    zone: options.zone ?? "UTC",
    instant: options.instant,
  });
  h.store.putSetting("agentPermission", "on");
  h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
  const flow = flowWithRules(h.store, [], {
    id: "example.weekly-supplier-report",
    name: "Weekly supplier report",
    inputs: [
      { id: "days_back", type: "number", label: "Days", required: false, default: 7, remember: false },
    ],
    ...(options.limit !== undefined ? { limits: { max_runs_per_day: options.limit } } : {}),
    steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
  });
  h.store.confirmFlow({
    confirmation: {
      flowId: flow.manifest.id,
      hash: flow.hash,
      at: h.clock.now().toISOString(),
      by: "confirm_dialog",
      onItsOwn: [],
      pins: { skills: {}, folders: {} },
    },
    rules: [],
  });
  return { h, flow };
}

test("TC-j21-04 TC-STR-03 TC-START-03 confirmed starts record defaults, agent, hash and audit without chat", async () => {
  const { h, flow } = await b12Fixture();
  try {
    const chats = await h.call("chats.list", {});
    for (const source of ["flows", "schedule"] as const) {
      const result =
        source === "flows"
          ? ((await h.call("flows.start", { flowId: flow.manifest.id, source })) as StartOutcome)
          : h.service.starts.request(flow.manifest.id, source, { slotAt: h.clock.now().toISOString() });
      expect(result.outcome).toBe("started");
      if (result.outcome !== "started") throw new Error("Expected started");
      expect(h.store.getRun(result.runId)).toMatchObject({
        flowHash: flow.hash,
        inputs: { days_back: 7 },
        start: { source },
        agent: { agent: "claude-code", model: "claude-sonnet-5-5", choice: "main" },
      });
      expect(h.store.listStarts()).toContainEqual(
        expect.objectContaining({
          id: result.startId,
          outcome: "started",
          runId: result.runId,
          flowHash: flow.hash,
        }),
      );
      expect(h.store.listAudit()).toContainEqual(
        expect.objectContaining({
          kind: "start_requested",
          detail: expect.objectContaining({
            source,
            outcome: "started",
            startId: result.startId,
            runId: result.runId,
          }),
        }),
      );
    }
    expect(await h.call("chats.list", {})).toEqual(chats);
  } finally {
    await h.close();
  }
});

test("TC-j21-06 missing inputs create and reuse one question", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const first = (await h.call("flows.start", {
      flowId: "example.fill-timesheet",
      source: "flows",
    })) as StartOutcome;
    const second = (await h.call("flows.start", {
      flowId: "example.fill-timesheet",
      source: "flows",
    })) as StartOutcome;
    expect(first).toMatchObject({ outcome: "asked", reused: false });
    expect(second).toMatchObject({ outcome: "asked", reused: true });
    if (first.outcome !== "asked" || second.outcome !== "asked") throw new Error("Expected questions");
    expect(second.questionId).toBe(first.questionId);
    expect(second.chatId).toBe(first.chatId);
    expect(h.store.listQuestions()).toHaveLength(1);
    expect(h.store.listRuns()).toHaveLength(0);
    expect(h.store.listMessages(first.chatId)).toContainEqual(
      expect.objectContaining({
        card: expect.objectContaining({
          type: "inputs_ask",
          lead: { key: "chat.needsDetails", params: { flow: "Fill timesheet" } },
        }),
      }),
    );
  } finally {
    await h.close();
  }
});

test("TC-j21-24 TC-STR-05 TC-j25-30 permission off refuses every source and records the slot missed", async () => {
  const { h, flow } = await b12Fixture();
  try {
    h.store.putSetting("agentPermission", "off");
    for (const source of ["flows", "schedule", "after", "try_next", "again", "proactive"] as const) {
      const result = h.service.starts.request(flow.manifest.id, source, {
        slotAt: h.clock.now().toISOString(),
      });
      expect(result).toMatchObject({ outcome: "refused", reason: "permission_off" });
      expect(h.store.listStarts().find((row) => row.id === result.startId)).toMatchObject({
        outcome: source === "schedule" ? "missed" : "refused",
        reason: "permission_off",
        slotAt: h.clock.now().toISOString(),
      });
      expect(h.store.listAudit()).toContainEqual(
        expect.objectContaining({
          kind: "start_requested",
          detail: expect.objectContaining({
            startId: result.startId,
            source,
            outcome: source === "schedule" ? "missed" : "refused",
            reason: "permission_off",
          }),
        }),
      );
    }
    expect(h.store.listRuns()).toEqual([]);
    expect(h.store.listQuestions()).toEqual([]);
    expect(h.store.listChats()).toEqual([]);
    h.store.putSetting("agentPermission", "on");
    expect(h.store.listRuns()).toEqual([]);
    expect(h.service.starts.request(flow.manifest.id, "flows", {}).outcome).toBe("started");
  } finally {
    await h.close();
  }
});

test.each([2, 24])(
  "TC-SR9-07 TC-j21-22 TC-STR-06 TC-START-09 daily limit %i counts all runs by local day",
  async (limit) => {
    const { h, flow } = await b12Fixture({
      zone: "Asia/Jakarta",
      instant: "2026-11-19T16:30:00.000Z",
      ...(limit === 2 ? { limit } : {}),
    });
    try {
      for (let i = 0; i < limit; i++)
        h.store.createRun({
          id: `seed-${i}`,
          flowId: flow.manifest.id,
          flowHash: flow.hash,
          flowVersion: flow.manifest.version,
          state: i % 2 ? "done" : "failed",
          project: ".",
          inputs: {},
          params: {},
          requirements: [],
          startedAt: "2026-11-18T18:05:00.000Z",
          start: { source: i % 2 ? "chat" : "flows" },
        });
      for (const source of ["chat", "flows", "schedule"] as const) {
        const result = h.service.starts.request(flow.manifest.id, source, {
          slotAt: h.clock.now().toISOString(),
        });
        expect(result).toMatchObject({ outcome: "refused", reason: "daily_limit" });
        expect(h.store.listStarts().find((r) => r.id === result.startId)).toMatchObject({
          outcome: source === "schedule" ? "missed" : "refused",
          reason: "daily_limit",
        });
        expect(h.store.listAudit()).toContainEqual(
          expect.objectContaining({
            kind: "start_requested",
            detail: expect.objectContaining({
              flowId: flow.manifest.id,
              source,
              outcome: source === "schedule" ? "missed" : "refused",
              reason: "daily_limit",
              startId: result.startId,
            }),
          }),
        );
      }
      h.clock.advance(24 * 60 * 60 * 1000);
      expect(h.service.starts.request(flow.manifest.id, "flows", {}).outcome).toBe("started");
    } finally {
      await h.close();
    }
  },
);

test("TC-STR-07 TC-START-09 deleted flow is refused and unknown flow is not found", async () => {
  const { h, flow } = await b12Fixture();
  try {
    const head = h.store.getFlowHead(flow.manifest.id);
    if (!head) throw new Error("Missing head");
    h.store.putFlowHead({ ...head, deletedAt: h.clock.now().toISOString() });
    const result = h.service.starts.request(flow.manifest.id, "flows", {});
    expect(result).toMatchObject({ outcome: "refused", reason: "flow_deleted" });
    expect(h.store.listStarts()).toContainEqual(
      expect.objectContaining({ id: result.startId, reason: "flow_deleted" }),
    );
    expect(() => h.service.starts.request("example.never-existed", "flows", {})).toThrow();
    expect(h.store.listStarts()).toHaveLength(1);
    expect(h.store.listRuns()).toHaveLength(0);
  } finally {
    await h.close();
  }
});

test("TC-START-07 TC-STR-10 duplicate keys reuse a single effect", async () => {
  const { h, flow } = await b12Fixture();
  try {
    const cases = [
      ["schedule", { slotAt: "2026-11-19T10:00:00.000Z" }],
      ["after", { afterRunId: "previous" }],
      ["after", { chainId: "chain", chainIndex: 1 }],
      ["proactive", { questionId: "question" }],
    ] as const;
    for (const [source, context] of cases) {
      const first = h.service.starts.request(flow.manifest.id, source, context);
      const again = h.service.starts.request(flow.manifest.id, source, context);
      expect(again).toEqual(first);
    }
    expect(h.store.listStarts()).toHaveLength(4);
    expect(h.store.listRuns()).toHaveLength(4);
  } finally {
    await h.close();
  }
});

test("TC-j26-41 unconfirmed flow cannot start from any source", async () => {
  const { h } = await b12Fixture();
  try {
    const flow = flowWithRules(h.store, [], { id: "example.new-flow", name: "New flow" });
    for (const source of [
      "chat",
      "flows",
      "again",
      "schedule",
      "after",
      "try_next",
      "proactive",
      "phone",
      "tool",
    ] as const)
      expect(h.service.starts.request(flow.manifest.id, source, {}).outcome).toBe("needs_confirmation");
    expect(h.store.listRuns()).toEqual([]);
  } finally {
    await h.close();
  }
});

test("TC-j31-11 TC-AGT-16 starts outside chat use the current main agent", async () => {
  const { h, flow } = await b12Fixture();
  try {
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-terra" });
    for (const source of ["flows", "schedule", "after", "try_next", "proactive", "phone", "tool"] as const) {
      const result = h.service.starts.request(flow.manifest.id, source, {});
      if (result.outcome !== "started") throw new Error(`Expected started: ${result.outcome}`);
      expect(h.store.getRun(result.runId)?.agent).toEqual({
        agent: "codex",
        model: "gpt-6.1-terra",
        choice: "main",
      });
    }
  } finally {
    await h.close();
  }
});

test("TC-j21-25 signed out or unavailable agent leaves a run explaining why", async () => {
  for (const kind of ["signed_out", "not_set_up"] as const) {
    const script = scriptedHarness({ steps: { alerts: { exit: "auth" } } });
    const h = await createServiceHarness(dirname(tempPath()), { harness: script });
    try {
      h.store.putSetting("agentPermission", "on");
      h.store.putSetting("mainAgent", {
        agent: kind === "signed_out" ? "claude-code" : "codex",
        model: "model",
      });
      const flow = seedSampleFlow(h.store, "example.build-apk");
      for (const source of ["flows", "schedule"] as const) {
        const result = h.service.starts.request(flow.manifest.id, source, {});
        if (result.outcome !== "started") throw new Error("Expected started");
        await vi.waitFor(() =>
          expect(h.store.getRun(result.runId)).toMatchObject(
            kind === "signed_out"
              ? {
                  state: "needs_login",
                  cause: { code: "agent_signed_out" },
                  blockedReason: expect.any(String),
                }
              : { state: "blocked", cause: { code: "agent_not_set_up" } },
          ),
        );
      }
    } finally {
      await h.close();
    }
  }
});

test("TC-j21-27 a held action in a Flows start appears in activity and sends a notice", async () => {
  const input = { id: "draft" };
  const hold = {
    requirementId: "gmail",
    tool: "delete_draft",
    input,
    digest: digestCall("delete_draft", input),
    action: "delete" as const,
  };
  const harness = scriptedHarness({ steps: { work: { hold } } });
  const notices: { kind: string }[] = [];
  const h = await createServiceHarness(dirname(tempPath()), {
    harness,
    notify: (notice) => notices.push(notice),
  });
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = flowWithRules(h.store, [], {
      id: "example.held-start",
      name: "Held start",
      requirements: [{ id: "gmail", type: "mcp_server", ref: "connector:gmail", tools: ["delete_draft"] }],
      steps: [{ id: "work", do: "worker", instructions: "Work", uses: ["gmail"], checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const result = (await h.call("flows.start", {
      flowId: flow.manifest.id,
      source: "flows",
    })) as StartOutcome;
    if (result.outcome !== "started") throw new Error("Expected started");
    await vi.waitFor(() => expect(h.store.getRun(result.runId)?.state).toBe("waiting_approval"), WAIT);
    expect(h.store.listApprovals({ state: "pending" })).toHaveLength(1);
    const activity = (await h.call("activity.summary", {})) as ActivitySummary;
    expect(activity.needsYou).toHaveLength(1);
    expect(notices).toContainEqual(
      expect.objectContaining({
        kind: "approval_waiting",
        title: { key: "notice.decisionTitle" },
        body: { key: "notice.decisionBody" },
      }),
    );
    expect(h.store.listChats()).toEqual([]);
  } finally {
    await h.close();
  }
});

test("TC-START-07 TC-STR-10 slot key remains claimed after service restart", async () => {
  const dataDir = tempPath();
  mkdirSync(dataDir, { recursive: true });
  const first = await createServiceHarness(dirname(dataDir), { dataDir });
  let original: StartOutcome;
  try {
    first.store.putSetting("agentPermission", "on");
    const flow = seedSampleFlow(first.store, "example.fill-timesheet");
    original = first.service.starts.request(flow.manifest.id, "schedule", {
      slotAt: "2026-11-19T10:00:00.000Z",
    });
    expect(original).toMatchObject({ outcome: "asked", reused: false });
  } finally {
    await first.close();
  }
  const second = await createServiceHarness(dirname(dataDir), { dataDir });
  try {
    const repeated = second.service.starts.request("example.fill-timesheet", "schedule", {
      slotAt: "2026-11-19T10:00:00.000Z",
    });
    expect(repeated).toEqual({ ...original, reused: true });
    expect(second.store.listStarts()).toHaveLength(1);
    expect(second.store.listQuestions()).toHaveLength(1);
    expect(second.store.listChats()).toHaveLength(1);
    expect(second.store.listRuns()).toHaveLength(0);
  } finally {
    await second.close();
  }
});

test("TC-j21-25 Claude Code not installed leaves the run blocked with setup reason", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { mode: "live" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    const flow = seedSampleFlow(h.store, "example.build-apk");
    for (const source of ["flows", "schedule"] as const) {
      const result = h.service.starts.request(flow.manifest.id, source, {});
      if (result.outcome !== "started") throw new Error("Expected started");
      await vi.waitFor(() =>
        expect(h.store.getRun(result.runId)).toMatchObject({
          state: "blocked",
          cause: { code: "agent_not_set_up" },
          blockedReason: "Set up Claude Code in Settings.",
        }),
      );
    }
  } finally {
    await h.close();
  }
});

async function againFixture(
  inputs: Record<string, string | number> = { date: "2026-11-19", duration: 120, did: "release build" },
) {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  h.store.putSetting("agentPermission", "on");
  const flow = seedSampleFlow(h.store, "example.fill-timesheet");
  h.store.createRun({
    id: "prior",
    flowId: flow.manifest.id,
    flowHash: flow.hash,
    flowVersion: flow.manifest.version,
    state: "done",
    project: ".",
    inputs,
    params: {},
    requirements: [],
    startedAt: "2026-11-19T00:00:00Z",
  });
  return { h, flow };
}

test("TC-j21-36 again reuses the run inputs and refuses a changed flow", async () => {
  const { h, flow } = await againFixture();
  try {
    const result = h.service.starts.request(flow.manifest.id, "again", { fromRunId: "prior" });
    expect(result.outcome).toBe("started");
    if (result.outcome !== "started") throw new Error("Expected started");
    expect(h.store.getRun(result.runId)).toMatchObject({
      inputs: { duration: 120, did: "release build" },
      start: { source: "again", fromRunId: "prior" },
    });
    const row = h.store.getFlow(flow.manifest.id);
    const head = h.store.getFlowHead(flow.manifest.id);
    if (!row || !head) throw new Error("Missing flow");
    const hash = `sha256:${"e".repeat(64)}`;
    h.store.putFlow({ ...row, hash });
    h.store.putFlowHead({ ...head, headHash: hash });
    const changed = h.service.starts.request(flow.manifest.id, "again", { fromRunId: "prior" });
    expect(changed.outcome).toBe("needs_confirmation");
    const summary = (await h.call("activity.summary", {})) as ActivitySummary;
    expect(summary.needsYou).toContainEqual(
      expect.objectContaining({ kind: "question", questionKind: "confirm", flowId: flow.manifest.id }),
    );
    expect(h.store.listRuns()).toHaveLength(2);
  } finally {
    await h.close();
  }
});

test.each(["new", "changed"] as const)(
  "TC-j25-17 again on a %s flow asks for confirmation",
  async (state) => {
    const { h, flow } = await againFixture();
    try {
      const row = h.store.getFlow(flow.manifest.id);
      const head = h.store.getFlowHead(flow.manifest.id);
      if (!row || !head) throw new Error("Missing flow");
      const hash = `sha256:${"f".repeat(64)}`;
      h.store.putFlow({ ...row, hash });
      h.store.putFlowHead({ ...head, headHash: hash });
      if (state === "new") h.store.deleteConfirmation(flow.manifest.id);
      const result = (await h.call("flows.start", {
        flowId: flow.manifest.id,
        source: "again",
        fromRunId: "prior",
      })) as StartOutcome;
      expect(result).toMatchObject({ outcome: "needs_confirmation", reused: false });
      if (result.outcome !== "needs_confirmation") throw new Error("Expected confirmation");
      expect(h.store.listMessages(result.chatId)).toContainEqual(
        expect.objectContaining({
          card: expect.objectContaining({ type: "confirm", flowId: flow.manifest.id }),
        }),
      );
      expect(((await h.call("activity.summary", {})) as ActivitySummary).needsYou).toContainEqual(
        expect.objectContaining({ questionKind: "confirm", flowId: flow.manifest.id }),
      );
      expect(h.store.listRuns()).toHaveLength(1);
      expect(h.store.listAudit()).toContainEqual(
        expect.objectContaining({
          kind: "start_requested",
          detail: expect.objectContaining({ source: "again", outcome: "needs_confirmation" }),
        }),
      );
    } finally {
      await h.close();
    }
  },
);

test("TC-j25-18 again asks for missing required inputs", async () => {
  const { h, flow } = await againFixture({ date: "2026-11-19", did: "release build" });
  try {
    const result = (await h.call("flows.start", {
      flowId: flow.manifest.id,
      source: "again",
      fromRunId: "prior",
    })) as StartOutcome;
    expect(result).toMatchObject({ outcome: "asked", reused: false });
    if (result.outcome !== "asked") throw new Error("Expected question");
    expect(h.store.listMessages(result.chatId)).toContainEqual(
      expect.objectContaining({
        card: expect.objectContaining({
          type: "inputs_ask",
          missing: expect.arrayContaining([
            expect.objectContaining({ inputId: "duration", example: "2 hours" }),
          ]),
        }),
        chips: expect.arrayContaining([expect.objectContaining({ action: "use_form" })]),
      }),
    );
    expect(h.store.listRuns()).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test("TC-j25-19 again uses the current confirmed hash and earlier inputs", async () => {
  const { h, flow } = await againFixture();
  try {
    const row = h.store.getFlow(flow.manifest.id);
    const head = h.store.getFlowHead(flow.manifest.id);
    if (!row || !head) throw new Error("Missing flow");
    const hash = `sha256:${"d".repeat(64)}`;
    h.store.putFlow({ ...row, hash });
    h.store.putFlowHead({ ...head, headHash: hash });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const result = (await h.call("flows.start", {
      flowId: flow.manifest.id,
      source: "again",
      fromRunId: "prior",
    })) as StartOutcome;
    expect(result.outcome).toBe("started");
    if (result.outcome !== "started") throw new Error("Expected started");
    expect(h.store.getRun(result.runId)).toMatchObject({
      flowHash: hash,
      inputs: { date: "2026-11-19", duration: 120, did: "release build" },
      start: { source: "again" },
    });
    expect(await h.call("runs.status", { runId: result.runId })).toMatchObject({
      inputs: expect.arrayContaining([
        expect.objectContaining({ id: "date", label: "Date", value: "2026-11-19" }),
        expect.objectContaining({ id: "duration", label: "Duration", value: "120" }),
      ]),
    });
  } finally {
    await h.close();
  }
});

test("TC-j27-33 chat and proactive starts audit their source without input text", async () => {
  const { h, flow } = await againFixture();
  try {
    const inputs = {
      date: { type: "date", value: "2026-11-19" },
      duration: { type: "duration", value: 120 },
      did: { type: "longtext", value: "release build" },
    } as const;
    const first = h.service.starts.request(flow.manifest.id, "chat", { inputs });
    const second = h.service.starts.request(flow.manifest.id, "proactive", {
      questionId: "question",
      inputs,
    });
    if (first.outcome !== "started" || second.outcome !== "started") throw new Error("Expected starts");
    const audits = h.store.listAudit().filter((a) => a.kind === "start_requested");
    for (const [source, runId] of [
      ["chat", first.runId],
      ["proactive", second.runId],
    ])
      expect(audits).toContainEqual(
        expect.objectContaining({
          runId,
          detail: expect.objectContaining({ flowId: flow.manifest.id, source, runId }),
        }),
      );
    expect(JSON.stringify(audits)).not.toContain("release build");
  } finally {
    await h.close();
  }
});

test("TC-j31-11 again uses the current main agent instead of the earlier run's agent", async () => {
  const { h, flow } = await againFixture();
  try {
    h.store.updateRun("prior", { agent: { agent: "claude-code", model: "claude-opus-5-5", choice: "chat" } });
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-terra" });
    const result = h.service.starts.request(flow.manifest.id, "again", { fromRunId: "prior" });
    if (result.outcome !== "started") throw new Error(`Expected started: ${result.outcome}`);
    expect(h.store.getRun(result.runId)?.agent).toEqual({
      agent: "codex",
      model: "gpt-6.1-terra",
      choice: "main",
    });
    expect(await h.call("runs.status", { runId: result.runId })).toMatchObject({
      agent: "codex",
      model: "gpt-6.1-terra",
    });
  } finally {
    await h.close();
  }
});

test.each(["TC-j27-25", "TC-j28-33"])(
  "%s keeps the answered question when the flow changes",
  async (caseId) => {
    const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
    try {
      h.store.putSetting("agentPermission", "on");
      const { manifest } = seedSampleFlow(h.store, "example.fill-timesheet");
      const source = caseId === "TC-j28-33" ? "proactive" : "schedule";
      const asked = h.service.starts.request(manifest.id, source, {});
      if (asked.outcome !== "asked") throw new Error(`Expected asked, got ${asked.outcome}`);
      const row = h.store.getFlow(manifest.id);
      const head = h.store.getFlowHead(manifest.id);
      if (!row || !head) throw new Error("Missing flow");
      const hash = `sha256:${"d".repeat(64)}`;
      h.store.putFlow({ ...row, hash });
      h.store.putFlowHead({ ...head, headHash: hash });
      const result = h.service.starts.request(manifest.id, source, {
        chatId: asked.chatId,
        questionId: asked.questionId,
        inputs: {
          duration: { type: "duration", value: 120 },
          did: { type: "longtext", value: "built the login page" },
        },
      });
      expect(result).toMatchObject({ outcome: "needs_confirmation", questionId: asked.questionId });
      const question = h.store.listQuestions().find((q) => q.id === asked.questionId);
      expect(question).toMatchObject({
        kind: "confirm",
        state: "open",
        flowHash: hash,
        given: {
          duration: { type: "duration", value: 120 },
          did: { type: "longtext", value: "built the login page" },
        },
      });
      expect(h.store.getMessage(question?.messageId ?? "")?.card).toMatchObject({
        type: "confirm",
        // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
        then: "start",
      });
      expect(h.store.listRuns()).toHaveLength(0);
      if (!question) throw new Error("Missing question");
      await h.call("chats.act", {
        chatId: question.chatId,
        messageId: question.messageId,
        action: "confirm_flow",
        values: { hash, onItsOwn: [] },
      });
      expect(h.store.listRuns()).toHaveLength(1);
      expect(h.store.listRuns()[0]?.inputs).toMatchObject({ duration: 120, did: "built the login page" });
      expect(h.store.listRuns()[0]?.start?.source).toBe(source);
    } finally {
      await h.close();
    }
  },
);

test.each(["TC-j28-19", "TC-START-04", "TC-STR-04"])(
  "%s confirms an outside start and offers a run",
  async () => {
    const h = await createServiceHarness(dirname(tempPath()));
    try {
      h.store.putSetting("agentPermission", "on");
      const flow = flowWithRules(h.store, [], {
        id: "example.confirm-offer",
        name: "Confirm offer",
        inputs: fillTimesheetInputs,
      });
      const result = h.service.starts.request(flow.manifest.id, "schedule", {});
      if (result.outcome !== "needs_confirmation") throw new Error("Expected confirmation");
      const question = h.store.listQuestions().find((q) => q.id === result.questionId);
      if (!question) throw new Error("Missing question");
      await h.call("chats.act", {
        chatId: result.chatId,
        messageId: question.messageId,
        action: "confirm_flow",
        values: { hash: flow.hash, onItsOwn: [] },
      });
      expect(h.store.listRuns()).toHaveLength(0);
      expect(h.store.listMessages(result.chatId)).toContainEqual(
        expect.objectContaining({
          line: { key: "chat.confirmedRunNow" },
          card: expect.objectContaining({ type: "run_offer", flowId: flow.manifest.id }),
        }),
      );
      const offer = h.store.listMessages(result.chatId).find((m) => m.card?.type === "run_offer");
      if (!offer) throw new Error("Missing run offer");
      await h.call("chats.act", { chatId: result.chatId, messageId: offer.id, action: "run_now" });
      expect(h.store.listStarts().at(-1)).toMatchObject({
        source: "chat",
        outcome: "asked",
        chatId: result.chatId,
      });
      expect(h.store.listRuns()).toHaveLength(0);
      const pending = h.store.listQuestions().find((item) => item.state === "open");
      if (!pending) throw new Error("Missing inputs question");
      await h.call("chats.act", { chatId: result.chatId, messageId: pending.messageId, action: "use_form" });
      const form = h.store
        .listMessages(result.chatId)
        .find((item) => item.card?.type === "form" && item.card.state === "open");
      if (!form) throw new Error("Missing form");
      await h.call("chats.act", {
        chatId: result.chatId,
        messageId: form.id,
        action: "submit_form",
        values: { fields: { duration: "2 hours", did: "work" } },
      });
      expect(h.store.listRuns()).toHaveLength(1);
      expect(h.store.listRuns()[0]?.inputs).toMatchObject({ duration: 120, did: "work" });
    } finally {
      await h.close();
    }
  },
);

test.each(["TC-j23-16", "TC-j28-18", "TC-SR3-03", "TC-START-01", "TC-STR-01"])(
  "%s blocks unconfirmed starts and records them",
  async () => {
    const h = await createServiceHarness(dirname(tempPath()));
    try {
      h.store.putSetting("agentPermission", "on");
      const flow = flowWithRules(h.store, [], { id: "example.confirm-required", name: "Confirm required" });
      const changed = seedSampleFlow(h.store, "example.build-apk");
      const row = h.store.getFlow(changed.manifest.id);
      const head = h.store.getFlowHead(changed.manifest.id);
      if (!row || !head) throw new Error("Missing flow");
      const changedHash = `sha256:${"e".repeat(64)}`;
      h.store.putFlow({ ...row, hash: changedHash });
      h.store.putFlowHead({ ...head, headHash: changedHash });
      for (const [flowId, hash] of [
        [flow.manifest.id, flow.hash],
        [changed.manifest.id, changedHash],
      ] as const) {
        for (const source of [
          "flows",
          "again",
          "schedule",
          "after",
          "try_next",
          "proactive",
          "phone",
          "tool",
        ] as const) {
          const result = h.service.starts.request(flowId, source, {});
          expect(result.outcome).toBe("needs_confirmation");
          if (result.outcome !== "needs_confirmation") throw new Error("Expected confirmation");
          const q = h.store.listQuestions().find((item) => item.id === result.questionId);
          expect(q).toMatchObject({ kind: "confirm", state: "open", proactive: true, flowHash: hash });
          expect(h.store.getMessage(q?.messageId ?? "")?.card).toMatchObject({
            type: "confirm",
            // biome-ignore lint/suspicious/noThenProperty: The contract names this field then.
            then: "offer",
          });
        }
      }
      expect(h.store.listRuns()).toHaveLength(0);
      expect(h.store.listStarts()).toHaveLength(16);
      expect(h.store.listAudit().filter((a) => a.kind === "start_requested")).toHaveLength(16);
    } finally {
      await h.close();
    }
  },
);

test("TC-j28-18 calls the question seam only for a new proactive confirmation", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = flowWithRules(h.store, [], { id: "example.question-seam", name: "Question seam" });
    const onQuestion = vi.fn();
    const starts = createStartRule({
      store: h.store,
      engine: h.service.engine,
      projectDir: h.dataDir,
      now: h.clock.now,
      dayOf: () => "2026-11-19",
      newId: h.newId,
      onQuestion,
    });
    const first = starts.request(flow.manifest.id, "schedule", {});
    starts.request(flow.manifest.id, "phone", {});
    expect(first.outcome).toBe("needs_confirmation");
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ flowId: flow.manifest.id, kind: "confirm", proactive: true }),
    );
  } finally {
    await h.close();
  }
});

test("TC-j27-25 removes old answers and asks once for a new required input in the same chat", async () => {
  const h = await createServiceHarness(dirname(tempPath()), { zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest } = seedSampleFlow(h.store, "example.fill-timesheet");
    const asked = h.service.starts.request(manifest.id, "schedule", {});
    if (asked.outcome !== "asked") throw new Error("Expected question");
    const row = h.store.getFlow(manifest.id);
    const head = h.store.getFlowHead(manifest.id);
    if (!row || !head) throw new Error("Missing flow");
    const hash = `sha256:${"f".repeat(64)}`;
    h.store.putFlow({
      ...row,
      hash,
      manifest: {
        ...manifest,
        inputs: [
          ...fillTimesheetInputs.filter((item) => item.id !== "did"),
          { id: "ticket", type: "text", label: "Ticket", required: true, remember: false },
        ],
      },
    });
    h.store.putFlowHead({ ...head, headHash: hash });
    const confirmation = h.service.starts.request(manifest.id, "schedule", {
      chatId: asked.chatId,
      questionId: asked.questionId,
      inputs: { duration: { type: "duration", value: 120 }, did: { type: "longtext", value: "work" } },
    });
    if (confirmation.outcome !== "needs_confirmation") throw new Error("Expected confirmation");
    const q = h.store.listQuestions().find((item) => item.id === confirmation.questionId);
    if (!q) throw new Error("Missing confirmation");
    expect(q.given).not.toHaveProperty("did");
    await h.call("chats.act", {
      chatId: q.chatId,
      messageId: q.messageId,
      action: "confirm_flow",
      values: { hash, onItsOwn: [] },
    });
    const open = h.store.listQuestions().filter((item) => item.state === "open");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      kind: "inputs",
      chatId: asked.chatId,
      missing: ["ticket"],
      given: { duration: { type: "duration", value: 120 } },
    });
    expect(h.store.listRuns()).toHaveLength(0);
    const pending = open[0];
    if (!pending) throw new Error("Missing new question");
    await h.call("chats.act", { chatId: asked.chatId, messageId: pending.messageId, action: "use_form" });
    const form = h.store
      .listMessages(asked.chatId)
      .find((message) => message.card?.type === "form" && message.card.state === "open");
    if (!form) throw new Error("Missing form");
    await h.call("chats.act", {
      chatId: asked.chatId,
      messageId: form.id,
      action: "submit_form",
      values: { fields: { ticket: "ABC-123" } },
    });
    expect(h.store.listRuns()).toHaveLength(1);
    expect(h.store.listRuns()[0]?.inputs).toMatchObject({ duration: 120, ticket: "ABC-123" });
    expect(h.store.listRuns()[0]?.inputs).not.toHaveProperty("did");
  } finally {
    await h.close();
  }
});

test("TC-j23-16 TC-j28-18 TC-STR-01 changed flow is held until the new hash is confirmed", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = seedSampleFlow(h.store, "example.build-apk");
    const row = h.store.getFlow(flow.manifest.id);
    const head = h.store.getFlowHead(flow.manifest.id);
    if (!row || !head) throw new Error("Missing flow");
    const hash = `sha256:${"c".repeat(64)}`;
    h.store.putFlow({ ...row, hash });
    h.store.putFlowHead({ ...head, headHash: hash });
    const result = h.service.starts.request(flow.manifest.id, "schedule", {
      slotAt: "2026-11-19T10:00:00.000Z",
    });
    expect(result).toMatchObject({ outcome: "needs_confirmation", reused: false });
    expect(h.store.listRuns()).toHaveLength(0);
    await h.call("flows.confirm", { flowId: flow.manifest.id, hash, onItsOwn: [] });
    expect(
      h.service.starts.request(flow.manifest.id, "schedule", { slotAt: "2026-11-20T10:00:00.000Z" }).outcome,
    ).toBe("started");
  } finally {
    await h.close();
  }
});

test("TC-j28-10 TC-j28-48 scheduled question has a time lead, slot and notice", async () => {
  const notices: unknown[] = [];
  const h = await createServiceHarness(dirname(tempPath()), {
    zone: "UTC",
    instant: "2026-11-19T14:32:00Z",
    notify: (notice) => notices.push(notice),
  });
  try {
    h.store.putSetting("agentPermission", "on");
    seedSampleFlow(h.store, "example.fill-timesheet");
    h.store.putHarnessState({
      id: "claude-code",
      state: "needs_login",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const result = h.service.starts.request("example.fill-timesheet", "try_next", {
      slotAt: "2026-11-19T14:32:00.000Z",
    });
    if (result.outcome !== "asked") throw new Error("Expected question");
    expect(h.store.listMessages(result.chatId)).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.itsTime", params: { time: "14:32", flow: "Fill timesheet" } },
      }),
    );
    expect(h.store.listQuestions().find((q) => q.id === result.questionId)).toMatchObject({
      slot: { at: "2026-11-19T14:32:00.000Z", date: "2026-11-19", time: "14:32" },
    });
    expect(notices).toContainEqual(expect.objectContaining({ kind: "question_waiting" }));
  } finally {
    await h.close();
  }
});

test("TC-j28-12 incomplete last answers ask only for remaining inputs", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const hash = h.store.getFlowHead("example.fill-timesheet")?.headHash;
    if (!hash) throw new Error("Missing head");
    h.store.putSchedule({
      flowId: "example.fill-timesheet",
      type: "weekdays",
      time: "17:00",
      whenItsTime: "last",
      setAt: h.clock.now().toISOString(),
      setBy: "window",
      confirmedHash: hash,
    });
    h.store.putRemembered({
      flowId: "example.fill-timesheet",
      inputId: "duration",
      kind: "last",
      value: { type: "duration", value: 480 },
      outside: false,
      savedAt: h.clock.now().toISOString(),
      runId: "old",
    });
    const result = h.service.starts.request("example.fill-timesheet", "schedule", {
      slotAt: "2026-11-19T17:00:00.000Z",
    });
    if (result.outcome !== "asked") throw new Error("Expected question");
    expect(h.store.listQuestions().find((q) => q.id === result.questionId)?.missing).toEqual(["did"]);
  } finally {
    await h.close();
  }
});

test("TC-STR-02 TC-START-02 missing inputs produce one question and audited start", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const result = h.service.starts.request("example.fill-timesheet", "flows", {});
    if (result.outcome !== "asked") throw new Error("Expected question");
    expect(h.store.listQuestions().find((q) => q.id === result.questionId)).toMatchObject({
      missing: ["duration", "did"],
      pendingStart: { source: "flows" },
    });
    expect(h.store.listMessages(result.chatId)).toContainEqual(
      expect.objectContaining({
        card: expect.objectContaining({
          lead: { key: "chat.needsDetails", params: { flow: "Fill timesheet" } },
        }),
      }),
    );
    expect(h.store.listRuns()).toHaveLength(0);
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "start_requested",
        detail: expect.objectContaining({ outcome: "asked", questionId: result.questionId }),
      }),
    );
  } finally {
    await h.close();
  }
});

test("TC-STR-08 one waiting question is reused and the store rejects another", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const a = h.service.starts.request("example.fill-timesheet", "try_next", {});
    const b = h.service.starts.request("example.fill-timesheet", "try_next", {});
    if (a.outcome !== "asked" || b.outcome !== "asked") throw new Error("Expected questions");
    expect(b).toMatchObject({ questionId: a.questionId, chatId: a.chatId, reused: true });
    const q = h.store.listQuestions().find((row) => row.id === a.questionId);
    if (!q) throw new Error("Missing question");
    expect(() => h.store.putQuestion({ ...q, id: "question-duplicate" })).toThrow();
  } finally {
    await h.close();
  }
});

test("TC-j28-27 TC-j28-47 permission off records a missed slot and audit without values", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    h.store.putSetting("agentPermission", "off");
    const result = h.service.starts.request("example.fill-timesheet", "schedule", {
      slotAt: "2026-11-19T17:00:00.000Z",
    });
    expect(result).toMatchObject({ outcome: "refused", reason: "permission_off" });
    expect(h.store.listQuestions()).toHaveLength(0);
    expect(h.store.listRuns()).toHaveLength(0);
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "start_requested",
        detail: expect.objectContaining({ source: "schedule", outcome: "missed", reason: "permission_off" }),
      }),
    );
  } finally {
    await h.close();
  }
});

test("TC-j28-11 complete last answers start a scheduled chat flow", async () => {
  const { h } = await b12Fixture({ instant: "2026-11-19T17:00:00Z" });
  try {
    const { hash } = seedSampleFlow(h.store, "example.fill-timesheet");
    h.store.putSchedule({
      flowId: "example.fill-timesheet",
      type: "weekdays",
      time: "17:00",
      whenItsTime: "last",
      setAt: h.clock.now().toISOString(),
      setBy: "window",
      confirmedHash: hash,
    });
    for (const [inputId, value] of [
      ["duration", { type: "duration", value: 480 }],
      ["did", { type: "longtext", value: "Feature work" }],
    ] as const)
      h.store.putRemembered({
        flowId: "example.fill-timesheet",
        inputId,
        kind: "last",
        value,
        outside: false,
        savedAt: h.clock.now().toISOString(),
        runId: "old",
      });
    const result = h.service.starts.request("example.fill-timesheet", "schedule", {
      slotAt: "2026-11-19T17:00:00.000Z",
    });
    if (result.outcome !== "started") throw new Error("Expected run");
    expect(h.store.getRun(result.runId)?.inputs).toMatchObject({ duration: 480, did: "Feature work" });
    expect(result.chatId).toBeDefined();
    expect(h.store.listMessages(result.chatId ?? "")).toContainEqual(
      expect.objectContaining({ line: { key: "chat.starting", params: { flow: "Fill timesheet" } } }),
    );
    expect(h.store.listMessages(result.chatId ?? "")).toContainEqual(
      expect.objectContaining({ card: expect.objectContaining({ type: "runs" }) }),
    );
    expect(h.store.getRun(result.runId)?.inputs.date).toBe("2026-11-19");
  } finally {
    await h.close();
  }
});

test("TC-STR-09 another chat points to the existing question", async () => {
  const { h } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const first = h.service.starts.request("example.fill-timesheet", "flows", {});
    if (first.outcome !== "asked") throw new Error("Expected question");
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const result = h.service.starts.request("example.fill-timesheet", "chat", { chatId });
    expect(result).toMatchObject({ outcome: "asked", questionId: first.questionId, reused: true });
    expect(h.store.listMessages(chatId)).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.alreadyWaiting", params: { flow: "Fill timesheet" } },
        chips: expect.arrayContaining([expect.objectContaining({ kind: "open", chatId: first.chatId })]),
      }),
    );
  } finally {
    await h.close();
  }
});

test("TC-START-12 run offer not now and permission off start nothing", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const flow = flowWithRules(h.store, [], {
      id: "example.offer",
      name: "Offer",
      inputs: fillTimesheetInputs,
    });
    const first = h.service.starts.request(flow.manifest.id, "schedule", {});
    if (first.outcome !== "needs_confirmation") throw new Error("Expected confirmation");
    const question = h.store.listQuestions().find((q) => q.id === first.questionId);
    if (!question) throw new Error("Missing question");
    await h.call("chats.act", {
      chatId: first.chatId,
      messageId: question.messageId,
      action: "confirm_flow",
      values: { hash: flow.hash, onItsOwn: [] },
    });
    const offer = h.store.listMessages(first.chatId).find((message) => message.card?.type === "run_offer");
    if (!offer) throw new Error("Missing offer");
    h.store.putSetting("agentPermission", "off");
    await expect(
      h.call("chats.act", { chatId: first.chatId, messageId: offer.id, action: "run_now" }),
    ).rejects.toMatchObject({ code: "not_allowed" });
    expect(h.store.getMessage(offer.id)?.card?.state).toBe("open");
    h.store.putSetting("agentPermission", "on");
    await h.call("chats.act", { chatId: first.chatId, messageId: offer.id, action: "not_now" });
    expect(h.store.getMessage(offer.id)?.card?.state).toBe("answered");
    expect(h.store.listRuns()).toHaveLength(0);
  } finally {
    await h.close();
  }
});

test("TC-j28-11 an after start opens a chat when its upstream run has none", async () => {
  const { h, flow } = await b12Fixture();
  try {
    seedSampleFlow(h.store, "example.fill-timesheet");
    const upstream = h.service.starts.request(flow.manifest.id, "flows", {});
    if (upstream.outcome !== "started") throw new Error("Expected upstream run");
    const result = h.service.starts.request("example.fill-timesheet", "after", {
      afterRunId: upstream.runId,
      inputs: { duration: { type: "duration", value: 120 }, did: { type: "longtext", value: "Work" } },
    });
    if (result.outcome !== "started") throw new Error("Expected after run");
    expect(result.chatId).toBeDefined();
    expect(h.store.listMessages(result.chatId ?? "")).toContainEqual(
      expect.objectContaining({ line: { key: "chat.starting", params: { flow: "Fill timesheet" } } }),
    );
  } finally {
    await h.close();
  }
});

test("TC-j21-15 after schedule asks in the upstream chat", async () => {
  const { h, flow } = await b12Fixture();
  try {
    const target = seedSampleFlow(h.store, "example.fill-timesheet");
    await h.call("flows.setSchedule", {
      flowId: target.manifest.id,
      hash: target.hash,
      schedule: { type: "after", afterFlowId: flow.manifest.id, whenItsTime: "ask" },
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const upstream = h.service.starts.request(flow.manifest.id, "chat", { chatId });
    if (upstream.outcome !== "started") throw new Error("Expected upstream run");
    const result = h.service.starts.request(target.manifest.id, "after", {
      afterRunId: upstream.runId,
      chatId,
    });
    expect(result).toMatchObject({ outcome: "asked", chatId });
    expect(h.store.listQuestions().filter((question) => question.flowId === target.manifest.id)).toHaveLength(
      1,
    );
  } finally {
    await h.close();
  }
});

test("TC-SR7-06 every source and each refusal or question has exactly one audit", async () => {
  const { h, flow } = await b12Fixture();
  try {
    for (const source of ["chat", "flows", "again", "schedule", "after", "try_next", "proactive"] as const) {
      const result = h.service.starts.request(flow.manifest.id, source, {});
      expect(result.outcome).toBe("started");
    }
    h.store.putSetting("agentPermission", "off");
    expect(h.service.starts.request(flow.manifest.id, "flows", {}).outcome).toBe("refused");
    h.store.putSetting("agentPermission", "on");
    const fresh = flowWithRules(h.store, [], {
      id: "example.fresh",
      name: "Fresh",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    expect(h.service.starts.request(fresh.manifest.id, "flows", {}).outcome).toBe("needs_confirmation");
    const missing = flowWithRules(h.store, [], {
      id: "example.missing",
      name: "Missing",
      inputs: [{ id: "answer", type: "text", label: "Answer", required: true }],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: missing.manifest.id,
        hash: missing.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    expect(h.service.starts.request(missing.manifest.id, "flows", {}).outcome).toBe("asked");
    const rows = h.store.listStarts();
    const audits = h.store.listAudit().filter((entry) => entry.kind === "start_requested");
    expect(rows).toHaveLength(10);
    expect(audits).toHaveLength(rows.length);
    for (const row of rows) {
      expect(
        audits.filter(
          (entry) =>
            entry.detail &&
            typeof entry.detail === "object" &&
            !Array.isArray(entry.detail) &&
            entry.detail.startId === row.id,
        ),
      ).toEqual([
        expect.objectContaining({
          detail: expect.objectContaining({
            flowId: row.flowId,
            source: row.source,
            outcome: row.outcome,
            startId: row.id,
            ...(row.reason ? { reason: row.reason } : {}),
            ...(row.runId ? { runId: row.runId } : {}),
          }),
        }),
      ]);
    }
  } finally {
    await h.close();
  }
});

test.each(["TC-j29-18", "TC-SR3-08"])("%s a changed skill blocks scheduled and manual starts", async () => {
  const { h } = await b12Fixture();
  try {
    const dir = join(h.dataDir, ".claude/skills/timesheet-skill");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    const original = "---\nname: timesheet-skill\ndescription: Timesheet\n---\nOriginal";
    const { writeFileSync } = await import("node:fs");
    const { contentHash } = await import("@flowdriven/sdk/node");
    writeFileSync(file, original);
    const flow = savedSkillFlow(h.store, contentHash(new Map([["SKILL.md", Buffer.from(original)]])));
    writeFileSync(file, `${original} changed`);
    const detail = await h.call("flows.get", { flowId: flow.manifest.id });
    expect(detail).toMatchObject({
      summary: { state: "changed" },
      changes: [{ sign: "~", text: "timesheet-skill", code: "skill_changed", skill: "timesheet-skill" }],
    });
    expect(
      h.service.starts.request(flow.manifest.id, "schedule", { slotAt: h.clock.now().toISOString() }).outcome,
    ).toBe("needs_confirmation");
    expect(
      ((await h.call("flows.start", { flowId: flow.manifest.id, source: "flows" })) as { outcome: string })
        .outcome,
    ).toBe("needs_confirmation");
    const { prepareSkillStep, SKILL_STOP } = await import("../claude/skill-step.ts");
    const requirement = flow.manifest.requirements.find((req) => req.type === "skill");
    if (!requirement) throw new Error("Missing skill requirement");
    expect(
      prepareSkillStep({
        requirement,
        pin: contentHash(new Map([["SKILL.md", Buffer.from(original)]])),
        home: h.dataDir,
        flowFiles: {},
        copyRoot: join(h.dataDir, "copies"),
        id: "test",
      }),
    ).toEqual({ ok: false, block: SKILL_STOP.changed("timesheet-skill") });
    expect(h.store.listRuns()).toEqual([]);
    expect(h.store.listAudit()).toContainEqual(
      expect.objectContaining({
        kind: "start_requested",
        detail: expect.objectContaining({ outcome: "needs_confirmation" }),
      }),
    );
    await h.call("flows.confirm", { flowId: flow.manifest.id, hash: flow.hash, onItsOwn: [] });
    expect(
      ((await h.call("flows.get", { flowId: flow.manifest.id })) as { summary: { state: string } }).summary
        .state,
    ).toBe("confirmed");
    expect(h.store.getConfirmation(flow.manifest.id)?.pins.skills["timesheet-skill"]).toBe(
      contentHash(new Map([["SKILL.md", Buffer.from(`${original} changed`)]])),
    );
    expect(
      ((await h.call("flows.start", { flowId: flow.manifest.id, source: "flows" })) as { outcome: string })
        .outcome,
    ).toBe("started");
  } finally {
    await h.close();
  }
});

test("TC-START-15 TC-STR-31 refuses account work for folder-limited Codex", async () => {
  const { h } = await b12Fixture();
  try {
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const flow = flowWithRules(h.store, [], {
      id: "example.email-triage",
      requirements: [{ id: "mail", type: "account" }],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    for (const source of ["flows", "schedule"] as const) {
      const result = h.service.starts.request(flow.manifest.id, source, {});
      expect(result).toMatchObject({ outcome: "refused", reason: "agent_cannot_be_limited" });
      expect(h.store.listStarts().find((row) => row.id === result.startId)).toMatchObject({
        outcome: source === "schedule" ? "missed" : "refused",
        reason: "agent_cannot_be_limited",
      });
    }
    expect(h.store.listRuns({ flowId: flow.manifest.id })).toEqual([]);
    expect(h.store.listQuestions()).toEqual([]);
  } finally {
    await h.close();
  }
});

test("TC-SR4-16 fallback selects Codex only for work it can limit", async () => {
  const { h, flow } = await b12Fixture();
  try {
    h.store.putSetting("busyFallback", true);
    h.store.putHarnessState({
      id: "codex",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      models: {
        list: AGENT_CATALOG.find((entry) => entry.id === "codex")?.models["0.166.0"] ?? [],
        at: h.clock.now().toISOString(),
        source: "catalog",
      },
    });
    const mail = flowWithRules(h.store, [], {
      id: "example.email-triage",
      requirements: [{ id: "mail", type: "account" }],
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: mail.manifest.id,
        hash: mail.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const starts = createStartRule({
      store: h.store,
      engine: h.service.engine,
      projectDir: h.dataDir,
      now: h.clock.now,
      dayOf: (date) => date.toISOString().slice(0, 10),
      newId: h.newId,
      agentAtLimit: () => true,
    });
    const build = starts.request(flow.manifest.id, "schedule");
    const email = starts.request(mail.manifest.id, "schedule");
    expect(build.outcome).toBe("started");
    expect(email.outcome).toBe("started");
    if (build.outcome !== "started" || email.outcome !== "started") throw new Error("Expected starts");
    expect(h.store.getRun(build.runId)?.agent).toMatchObject({ agent: "codex", choice: "busy_fallback" });
    expect(h.store.getRun(email.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
  } finally {
    await h.close();
  }
});

test.each(["TC-j21-26", "TC-j27-29"])("%s starts and waits at the spending limit", async (id) => {
  const { h, flow } = await b12Fixture();
  try {
    h.store.addUsage({
      at: h.clock.now().toISOString(),
      runId: "usage",
      stepId: "step",
      itemKey: "",
      attempt: 1,
      kind: "brain",
      harness: "claude-code",
      models: [],
      turns: 1,
      wallMs: 0,
      queuedMs: 0,
      exit: "ok",
      billing: "per_use",
      costUsd: 10,
    });
    const started =
      id === "TC-j21-26"
        ? ((await h.call("flows.start", { flowId: flow.manifest.id, source: "flows" })) as StartOutcome)
        : (() => {
            seedSampleFlow(h.store, "example.fill-timesheet");
            const question = h.service.starts.request("example.fill-timesheet", "chat", {});
            if (question.outcome !== "asked") throw new Error("Expected question");
            return h.service.starts.request("example.fill-timesheet", "chat", {
              questionId: question.questionId,
              chatId: question.chatId,
              inputs: {
                duration: { type: "duration", value: 120 },
                did: { type: "longtext", value: "built the login page" },
              },
            });
          })();
    if (started.outcome !== "started") throw new Error(`Expected started: ${started.outcome}`);
    await vi.waitFor(() => expect(h.store.getRun(started.runId)?.state).toBe("waiting_approval"), WAIT);
    expect(await h.call("approvals.list", { state: "pending" })).toMatchObject([{ kind: "budget_raise" }]);
    expect(await h.call("activity.summary", {})).toMatchObject({
      needsYou: [
        expect.objectContaining({
          kind: "decision",
          decision: expect.objectContaining({ kind: "budget_raise" }),
        }),
      ],
    });
    expect(h.store.listUsage()).toHaveLength(1);
    if (id === "TC-j27-29") {
      expect(h.store.listRemembered("example.fill-timesheet")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ inputId: "duration", value: { type: "duration", value: 120 } }),
          expect.objectContaining({
            inputId: "did",
            value: { type: "longtext", value: "built the login page" },
          }),
        ]),
      );
      h.clock.advance(600000);
      expect(h.store.getRun(started.runId)?.state).toBe("waiting_approval");
    }
  } finally {
    await h.close();
  }
});

test.each(["TC-j12-19", "TC-j31-14", "TC-STR-29"])(
  "%s selects a ready capable fallback outside chat",
  async (_id) => {
    const { h, flow } = await b12Fixture();
    try {
      h.store.putSetting("busyFallback", true);
      h.store.putHarnessState({
        id: "codex",
        state: "ready",
        stateAt: h.clock.now().toISOString(),
        billing: "plan",
      });
      const starts = createStartRule({
        store: h.store,
        engine: h.service.engine,
        projectDir: h.dataDir,
        now: h.clock.now,
        dayOf: (date) => date.toISOString().slice(0, 10),
        newId: h.newId,
        agentAtLimit: () => true,
      });
      for (const source of ["flows", "schedule"] as const) {
        const result = starts.request(flow.manifest.id, source);
        if (result.outcome !== "started") throw new Error("Expected a start");
        expect(h.store.getRun(result.runId)?.agent).toMatchObject({
          agent: "codex",
          model: "gpt-6.1-sol",
          choice: "busy_fallback",
        });
      }
      h.store.putHarnessState({ id: "codex", state: "needs_login", stateAt: h.clock.now().toISOString() });
      const signedOut = starts.request(flow.manifest.id, "flows");
      if (signedOut.outcome !== "started") throw new Error("Expected a start");
      expect(h.store.getRun(signedOut.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
      h.store.putSetting("busyFallback", false);
      h.store.putHarnessState({ id: "codex", state: "ready", stateAt: h.clock.now().toISOString() });
      const disabled = starts.request(flow.manifest.id, "flows");
      if (disabled.outcome !== "started") throw new Error("Expected a start");
      expect(h.store.getRun(disabled.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
    } finally {
      await h.close();
    }
  },
);

test("TC-j12-20 a chat start keeps its agent when fallback is enabled", async () => {
  const { h, flow } = await b12Fixture();
  try {
    h.store.putSetting("busyFallback", true);
    h.store.putHarnessState({ id: "claude-code", state: "ready", stateAt: h.clock.now().toISOString() });
    h.store.putHarnessState({ id: "codex", state: "ready", stateAt: h.clock.now().toISOString() });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const starts = createStartRule({
      store: h.store,
      engine: h.service.engine,
      projectDir: h.dataDir,
      now: h.clock.now,
      dayOf: (date) => date.toISOString().slice(0, 10),
      newId: h.newId,
      agentAtLimit: () => true,
    });
    const result = starts.request(flow.manifest.id, "chat", { chatId });
    if (result.outcome !== "started") throw new Error("Expected a start");
    expect(h.store.getRun(result.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "chat" });
    expect(h.store.getChat(chatId)?.agent).toBe("claude-code");
  } finally {
    await h.close();
  }
});

test.each([
  { main: "codex", source: "main_default", expected: "codex", model: "gpt-6.1-sol", choice: "main" },
  { main: "codex", source: "person", expected: "claude-code", model: "claude-sonnet-5-5", choice: "chat" },
  {
    main: "claude-code",
    source: "main_default",
    expected: "claude-code",
    model: "claude-sonnet-5-5",
    choice: "chat",
  },
] as const)(
  "B-22.T26 main $main and chat source $source select $choice",
  async ({ main, source, expected, model, choice }) => {
    const { h, flow } = await b12Fixture();
    try {
      h.store.putSetting("mainAgent", {
        agent: main,
        model: main === "codex" ? "gpt-6.1-sol" : "claude-sonnet-5-5",
      });
      const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
      const chat = h.store.getChat(chatId);
      if (!chat) throw new Error("Expected chat");
      h.store.putChat({ ...chat, agent: "claude-code", model: "claude-sonnet-5-5", agentSource: source });
      const result = h.service.starts.request(flow.manifest.id, "chat", { chatId });
      if (result.outcome !== "started") throw new Error(`Expected a start: ${result.outcome}`);
      expect(h.store.getRun(result.runId)?.agent).toMatchObject({ agent: expected, model, choice });
      expect(h.store.listAudit()).toContainEqual(
        expect.objectContaining({
          kind: "start_requested",
          detail: expect.objectContaining({ startId: result.startId, agent: expected, model, choice }),
        }),
      );
    } finally {
      await h.close();
    }
  },
);

test("TC-j12-19 a usage warning alone does not trigger fallback", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const dataDir = tempPath();
  mkdirSync(dataDir, { recursive: true });
  const store = await openSqliteStore(join(dataDir, "flowdriven.sqlite"));
  store.putSetting("quota:claude-code", {
    sevenDay: { utilization: 0.95, resetsAt: Date.parse("2026-11-20T10:00:00Z") / 1000 },
  });
  store.close();
  const h = await createServiceHarness(dirname(tempPath()), { dataDir });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putSetting("busyFallback", true);
    h.store.putHarnessState({ id: "codex", state: "ready", stateAt: h.clock.now().toISOString() });
    const flow = flowWithRules(h.store, [], {
      id: "example.warning",
      steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const result = h.service.starts.request(flow.manifest.id, "flows");
    if (result.outcome !== "started") throw new Error("Expected a start");
    expect(h.store.getRun(result.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
  } finally {
    await h.close();
  }
});

test("B-22.T9(b) refuses an asks-first write before starting Codex", async () => {
  const { h } = await b12Fixture();
  try {
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const flow = flowWithRules(
      h.store,
      [
        {
          id: "write",
          sentence: "Write output",
          effect: "local_write",
          rule: "asks_first",
          covers: ["Write"],
          place: { kind: "folder", value: "out", label: "out" },
        },
      ],
      {
        id: "example.local-write",
        requirements: [{ id: "out", type: "path" }],
        steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
      },
    );
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    expect(h.service.starts.request(flow.manifest.id, "flows", {})).toMatchObject({
      outcome: "refused",
      reason: "agent_cannot_be_limited",
    });
    expect(h.store.listRuns({ flowId: flow.manifest.id })).toEqual([]);
  } finally {
    await h.close();
  }
});

test("B-22.T9(b) Codex starts ruled writes and busy fallback leaves asks-first writes on Claude", async () => {
  const { h } = await b12Fixture();
  try {
    h.store.putSetting("busyFallback", true);
    h.store.putHarnessState({
      id: "codex",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      models: {
        list: AGENT_CATALOG.find((entry) => entry.id === "codex")?.models["0.166.0"] ?? [],
        at: h.clock.now().toISOString(),
        source: "catalog",
      },
    });
    const touch = {
      id: "write",
      sentence: "Write output",
      effect: "local_write" as const,
      rule: "asks_first" as const,
      covers: ["Write"],
      place: { kind: "folder" as const, value: "out", label: "out" },
    };
    const make = (id: string, allowed: boolean) => {
      const flow = flowWithRules(h.store, [touch], {
        id,
        name: id,
        requirements: [{ id: "out", type: "path" }],
        steps: [{ id: "work", do: "worker", instructions: "Work.", checks: [] }],
      });
      h.store.confirmFlow({
        confirmation: {
          flowId: id,
          hash: flow.hash,
          at: h.clock.now().toISOString(),
          by: "confirm_dialog",
          onItsOwn: allowed ? ["write"] : [],
          pins: { skills: {}, folders: {} },
        },
        rules: allowed ? [{ flowId: id, touchId: "write", effect: "local_write", place: touch.place }] : [],
      });
      return flow;
    };
    const no = make("example.asks-write", false);
    const yes = make("example.ruled-write", true);
    const starts = createStartRule({
      store: h.store,
      engine: h.service.engine,
      projectDir: h.dataDir,
      now: h.clock.now,
      dayOf: (date) => date.toISOString().slice(0, 10),
      newId: h.newId,
      agentAtLimit: () => true,
    });
    const first = starts.request(no.manifest.id, "flows");
    const second = starts.request(yes.manifest.id, "flows");
    if (first.outcome !== "started" || second.outcome !== "started") throw new Error("Expected starts");
    expect(h.store.getRun(first.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
    expect(h.store.getRun(second.runId)?.agent).toMatchObject({ agent: "codex", choice: "busy_fallback" });
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    expect(h.service.starts.request(yes.manifest.id, "flows", {}).outcome).toBe("started");
  } finally {
    await h.close();
  }
});

test("B-22.T9(b) refuses a start whose instructions take an outside input", async () => {
  const { h } = await b12Fixture();
  try {
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const flow = flowWithRules(h.store, [], {
      id: "example.outside-input",
      name: "Outside input",
      inputs: [{ id: "note", type: "text", label: "Note", required: true }],
      requirements: [],
      steps: [{ id: "work", do: "worker", instructions: "Read ${inputs.note}", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    const result = h.service.starts.request(flow.manifest.id, "flows", {
      inputs: { note: { type: "text", value: "Outside" } },
      outsideInputs: ["note"],
    });
    expect(result).toMatchObject({ outcome: "refused", reason: "agent_cannot_be_limited" });
    expect(h.store.listRuns({ flowId: flow.manifest.id })).toEqual([]);
  } finally {
    await h.close();
  }
});

test.each(["per_use", "unknown"] as const)(
  "B-24.T8 does not fall back to an agent billed %s whose cost cannot be reported",
  async (billing) => {
    const { h, flow } = await b12Fixture();
    try {
      h.store.putSetting("busyFallback", true);
      h.store.putHarnessState({ id: "codex", state: "ready", stateAt: h.clock.now().toISOString(), billing });
      const starts = createStartRule({
        store: h.store,
        engine: h.service.engine,
        projectDir: h.dataDir,
        now: h.clock.now,
        dayOf: (date) => date.toISOString().slice(0, 10),
        newId: h.newId,
        agentAtLimit: () => true,
      });
      const result = starts.request(flow.manifest.id, "schedule");
      if (result.outcome !== "started") throw new Error("Expected a start");
      expect(h.store.getRun(result.runId)?.agent).toMatchObject({ agent: "claude-code", choice: "main" });
    } finally {
      await h.close();
    }
  },
);

test("B-22.T32(b) refuses a saved flow with a writable folder but no write touch", async () => {
  const { h } = await b12Fixture();
  try {
    h.store.putSetting("mainAgent", { agent: "codex", model: "gpt-6.1-sol" });
    const flow = flowWithRules(h.store, [], {
      id: "example.removed-write",
      requirements: [{ id: "out", type: "path", ref: "out", access: "read_write" }],
      steps: [{ id: "work", do: "worker", uses: ["out"], instructions: "Work.", checks: [] }],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: flow.manifest.id,
        hash: flow.hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });
    expect(h.service.starts.request(flow.manifest.id, "flows", {})).toMatchObject({
      outcome: "refused",
      reason: "agent_cannot_be_limited",
    });
    expect(h.store.listRuns({ flowId: flow.manifest.id })).toEqual([]);
  } finally {
    await h.close();
  }
});
