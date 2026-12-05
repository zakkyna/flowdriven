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
import { flowWithRules, seedSampleFlow } from "../test-helpers/builders.ts";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { FAKE_CLAUDE_PATH, makeFakeHome, readFakeCalls } from "../test-helpers/fake-claude-script.ts";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { gate } from "../test-helpers/flows.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { decideStart, type StartOutcome, type StartSource } from "./start-rule.ts";

afterEach(() => cleanup());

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
  const h = await createServiceHarness(dirname(tempPath()), {
    mode: "live",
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
    await vi.waitFor(() => {
      expect(h.store.getRun(fromChat.runId)?.state).toBe("done");
      expect(h.store.getRun(scheduled.runId)?.state).toBe("done");
    });
    const runCalls = readFakeCalls(home).filter((c) => c.kind === "call" && c.args.includes("-p"));
    expect(runCalls).toHaveLength(2);
    const [chatRunCall, schedRunCall] = runCalls;
    if (chatRunCall?.kind !== "call" || schedRunCall?.kind !== "call") throw new Error("Missing calls");
    expect(chatRunCall.args[chatRunCall.args.indexOf("--model") + 1]).toBe("claude-opus-5-5");
    expect(schedRunCall.args[schedRunCall.args.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    expect(maskClaudeRunArgs(chatRunCall.args)).toEqual(maskClaudeRunArgs(schedRunCall.args));

    await h.call("chats.send", { chatId, text: "hello" });
    await vi.waitFor(() =>
      expect(h.store.listMessages(chatId).some((m) => m.kind === "reply" && m.text === "Hi.")).toBe(true),
    );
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
        key: "chain:chain-1:1",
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
          then: "start",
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
    const { messageId } = (await hd.call("chats.send", {
      chatId,
      text: "Run Build APK then fill timesheet",
    })) as { messageId: string };
    await vi.waitFor(() => expect(hd.store.getMessage(messageId)?.turn).toMatchObject({ state: "done" }));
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
          key: `chain:${planMsg.id}:1`,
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
          then: "start",
        }),
      }),
    );
    expect(viewDriver.messages).toContainEqual(
      expect.objectContaining({
        line: { key: "chat.chainStopped", params: { names: "Fill timesheet" } },
      }),
    );
    expect(hd.store.listRuns().some((r) => r.flowId === ts.manifest.id)).toBe(false);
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
    expect(h1.store.listStarts()).toMatchObject([{ key: "chain:chain-s1:1", outcome: "needs_confirmation" }]);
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
        });
        expect(hd.store.listStarts().some((s) => s.key === `chain:${planMsgId}:1`)).toBe(false);
      } else {
        buildGate.release();
        const expectedOutcome = scenario === "changed_after_done" ? "needs_confirmation" : "asked";
        await vi.waitFor(() =>
          expect(hd.store.listStarts()).toContainEqual(
            expect.objectContaining({
              flowId: ts.manifest.id,
              source: "after",
              key: `chain:${planMsgId}:1`,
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
        expect(hd.store.getMessage(planMsgId)?.card).not.toHaveProperty("stoppedRunId");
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
        detail: expect.objectContaining({
          flowId: manifest.id,
          source: "flows",
          outcome: "started",
          startId: started.startId,
          runId: started.runId,
        }),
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
    await vi.waitFor(() => expect(h.store.getMessage(messageId)?.turn).toMatchObject({ state: "done" }));
    const planMsg = ((await h.call("chats.get", { chatId })) as ChatView).messages.find(
      (m) => m.card?.type === "plan",
    );
    if (!planMsg) throw new Error("Missing plan card");
    await hdStartAndResolve();

    async function hdStartAndResolve() {
      if (!planMsg) throw new Error("Missing plan card");
      await h.call("chats.act", { chatId, messageId: planMsg.id, action: "start" });
      await vi.waitFor(() => expect(h.store.listApprovals({ state: "pending" })).toHaveLength(1));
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
      runId: r2.runId,
    });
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
