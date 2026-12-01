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
import { scriptedHarness } from "../scripted-harness.ts";
import { flowWithRules, seedSampleFlow } from "../test-helpers/builders.ts";
import { FAKE_CLAUDE_PATH, makeFakeHome, readFakeCalls } from "../test-helpers/fake-claude-script.ts";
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
