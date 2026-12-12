import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseManifest, Requirement, type Touch } from "@flowdriven/sdk";
import { afterEach, describe, expect, test } from "vitest";
import { createClaudeAdapter } from "../claude/adapter.ts";
import { createCodexAdapter } from "../codex/adapter.ts";
import { CODEX_PROFILE } from "../codex/args.ts";
import { digestCall } from "../connectors/grants.ts";
import type { AgentAdapter, StepRequest } from "../harness.ts";
import { createKeeper } from "../keeper/keeper.ts";
import { createKeptHarness } from "../keeper/kept-harness.ts";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import { setup } from "../test-helpers/engine.ts";
import {
  FAKE_CLAUDE_PATH,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import {
  approvalRequest,
  codexResult,
  commandItem,
  FAKE_CODEX_PATH,
  fileItem,
  makeFakeCodexHome,
  readFakeCodexCalls,
  readFakeCodexLog,
  threadStarted,
  writeFakeCodexScript,
} from "../test-helpers/fake-codex-script.ts";
import type { FakeCli, Scenario } from "./conformance.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(id: "claude-code" | "codex"): {
  adapter: AgentAdapter;
  fake: FakeCli;
  request: StepRequest;
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-conformance-")));
  const home = id === "codex" ? makeFakeCodexHome({ profile: AGENT_PROFILES.codex }) : makeFakeHome();
  roots.push(root, home);
  const project = join(root, "project");
  mkdirSync(project);
  const env = () => ({ HOME: home, USER: "test", PATH: process.env.PATH, TMPDIR: "/tmp", LANG: "C" });
  const audit: string[] = [];
  const signals: { pid: number; signal: NodeJS.Signals; at: number }[] = [];
  const common = {
    killGroup: (pid: number, signal: NodeJS.Signals) => {
      signals.push({ pid, signal, at: Date.now() });
      process.kill(-pid, signal);
    },
    env,
    controlRoot: join(root, "control"),
    audit: (kind: string) => {
      audit.push(kind);
    },
    graceMs: 150,
  };
  const write: Touch = {
    id: "write",
    sentence: "Write the report",
    effect: "local_write",
    rule: "runs_alone",
    covers: ["Write"],
    place: { kind: "folder", value: "sources", label: "Sources" },
  };
  let seq = 0;
  const adapter =
    id === "codex"
      ? createCodexAdapter({
          ...common,
          codexPath: () => FAKE_CODEX_PATH,
          catalog: { ...catalog("codex"), toolFreeChat: true },
          policyFor: () => ({ flowId: "local.conformance", touches: [write], onItsOwn: [write.id] }),
          books: {
            rules: () => [
              {
                id: write.id,
                flowId: "local.conformance",
                touchId: write.id,
                effect: "local_write",
                sentence: write.sentence,
                place: { kind: "folder", value: join(project, "sources"), label: "Sources" },
                state: "active",
                createdAt: "2026-11-23",
                createdBy: "confirm",
                uses: 0,
              },
            ],
          },
        })
      : createClaudeAdapter({
          ...common,
          claudePath: () => FAKE_CLAUDE_PATH,
          newId: () => `cc-${++seq}`,
          newSessionId: () => "session-1",
          newToken: () => "0123456789abcdef",
          rounds: 20,
          nowMs: () => Date.parse("2026-11-11T09:00:00.000Z"),
        });
  const request: StepRequest = {
    runId: "run",
    stepId: "step",
    itemKey: "",
    attempt: 1,
    replan: false,
    kind: "worker",
    title: "Step",
    instructions: "Build the report.",
    uses: [],
    project,
    requirements: [],
    outputs: [],
    maxDurationMs: 10000,
    signal: new AbortController().signal,
  };
  const models =
    id === "codex"
      ? (["gpt-6.1-terra", "gpt-6.1-sol"] as const)
      : (["claude-opus-5-5", "claude-sonnet-5-5"] as const);
  const fake: FakeCli = {
    scenarios: {
      "TC-j31-20": (scenario, model) => fake.prepare(scenario, model),
      "TC-SR4-15": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-34": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-35": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-36": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-37": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-38": (scenario, model) => fake.prepare(scenario, model),
      "TC-AGT-39": (scenario, model) => fake.prepare(scenario, model),
    },
    models,
    modelFlag: id === "codex" ? "-m" : "--model",
    audit,
    signals,
    async held(rejected = false) {
      const input = { command: "echo hello" };
      if (id === "codex") {
        writeFakeCodexScript(home, {
          profile: AGENT_PROFILES.codex,
          events: [
            threadStarted,
            approvalRequest(commandItem("held", input.command)),
            ...codexResult("done"),
          ],
        });
        const enforced = createCodexAdapter({
          ...common,
          codexPath: () => FAKE_CODEX_PATH,
          profile: { ...CODEX_PROFILE, canAnswerApprovals: true },
          policyFor: () => ({ flowId: "local.conformance", hash: "hash", touches: [], onItsOwn: [] }),
        });
        return enforced.runStep({
          ...request,
          model: models[0],
          ...(rejected ? { rejectedCalls: [{ tool: "Bash", digest: digestCall("Bash", input) }] } : {}),
        });
      }
      writeFakeScript(home, {
        plays: [
          {
            when: "",
            actions: [
              { do: "tool", id: "held", name: "Bash", input },
              { do: "result", result: "done" },
            ],
          },
        ],
      });
      const claude = createClaudeAdapter({
        ...common,
        claudePath: () => FAKE_CLAUDE_PATH,
        newId: () => "cc-1",
        newSessionId: () => "session-1",
        newToken: () => "0123456789abcdef",
        confirmation: () => ({
          confirmation: { flowId: "local.conformance", hash: "hash", touches: [], onItsOwn: [] },
          rules: [],
          source: "chat",
        }),
      });
      return claude.runStep({
        ...request,
        model: models[0],
        ...(rejected ? { rejectedCalls: [{ tool: "Bash", digest: digestCall("Bash", input) }] } : {}),
      });
    },
    async finishedEvents(agent: AgentAdapter) {
      const source = join(project, "sources");
      mkdirSync(source, { recursive: true });
      const input = { file_path: join(source, "note.txt") };
      if (id === "codex")
        writeFakeCodexScript(home, {
          profile: AGENT_PROFILES.codex,
          events: [
            threadStarted,
            { type: "item.started", item: fileItem("write", [{ path: input.file_path, kind: "add" }]) },
            {
              type: "item.completed",
              item: fileItem("write", [{ path: input.file_path, kind: "add" }], "completed"),
            },
            ...codexResult("done"),
          ],
        });
      else
        writeFakeScript(home, {
          plays: [
            {
              when: "",
              actions: [
                { do: "tool", id: "read", name: "Read", input },
                { do: "result", result: "done" },
              ],
            },
          ],
        });
      const events: import("../harness.ts").StepEvent[] = [];
      const requirement = Requirement.parse({
        id: "sources",
        type: "path",
        ref: "sources",
        access: id === "codex" ? "read_write" : "read",
      });
      const result = await agent.runStep({
        ...request,
        model: models[0],
        requirements: [requirement],
        uses: ["sources"],
        onEvent: (event) => events.push(event),
      });
      return { result, events };
    },
    settings: () =>
      id === "claude-code"
        ? readFileSync(join(root, "control", `cc-${seq}`, "settings.json"), "utf8").replaceAll(
            `cc-${seq}`,
            "cc-<id>",
          )
        : undefined,
    async flow(scenario: Scenario, agent: AgentAdapter) {
      const parsed = parseManifest({
        format: "flowdriven-flow/1.1",
        id: "local.conformance",
        name: "Conformance",
        kind: "build",
        requirements: [],
        steps: [
          {
            id: "step",
            do: "worker",
            instructions: "Build the report.",
            retry: 0,
            checks: [{ type: "contains", pattern: "Built" }],
          },
        ],
      });
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
      const now = Date.parse("2026-11-11T09:00:00.000Z");
      const keeper = createKeeper({
        config: () => ({ ceiling: 1, reserveMb: 0, fiveHourLine: 0.9, sevenDayLine: 0.9 }),
        probes: {
          refresh: async () => {},
          availableMb: () => 8000,
          pressureLevel: () => 1,
          groupRssMb: () => undefined,
          totalMb: () => 16000,
        },
        nowMs: () => now,
        every: () => () => {},
        weeklyAnswer: () => undefined,
      });
      const rows: import("../storage.ts").UsageEventRow[] = [];
      const kept = createKeptHarness({
        inner: agent,
        keeper,
        nowMs: () => now,
        at: () => new Date(now).toISOString(),
        info: () => ({
          cls: 1,
          underWay: false,
          startedAt: new Date(now).toISOString(),
          flowId: "local.conformance",
        }),
        weight: () => 200,
        record: (row) => rows.push(row),
      });
      const c = await setup(parsed.manifest, { steps: {} }, { harness: kept });
      try {
        const childrenBefore = fake.children().length;
        fake.prepare(scenario, models[0]);
        const options = { project, agent: { agent: id, model: models[0], choice: "main" as const } };
        let run: import("../storage.ts").RunRow;
        if (scenario === "stop" || scenario === "stop_normal") {
          const started = c.engine.beginStart(parsed.manifest.id, options);
          await expect.poll(() => fake.children().length, { timeout: 5000 }).toBe(childrenBefore + 1);
          c.engine.stopRun(started.run.id, "person");
          run = await started.settled;
        } else run = await c.engine.startRun(parsed.manifest.id, options);
        return { run, quota: keeper.quotaOf(id), rows };
      } finally {
        keeper.stop();
        c.store.close();
      }
    },
    denied() {
      if (id === "codex")
        return readFakeCodexLog(home).some(
          (row) => row.kind === "answer" && row.id === "held" && row.decision === "denied",
        );
      return readFakeCalls(home).some((row) => row.kind === "tool" && row.id === "held" && !row.ran);
    },
    answered() {
      return id === "codex"
        ? readFakeCodexLog(home).filter((row) => row.kind === "answer").length
        : readFakeCalls(home).filter((row) => row.kind === "tool" && row.ran).length;
    },
    children() {
      const rows = id === "codex" ? readFakeCodexLog(home) : readFakeCalls(home);
      return rows.filter((row) => row.kind === "child").map((row) => row.pid);
    },
    prepare(scenario: Scenario, model: string) {
      const structured =
        scenario === "chat"
          ? { ok: true }
          : scenario === "judge"
            ? { verdict: "passed", reasons: "ok", evidence: "ok" }
            : {
                report: "Built 1 APK",
                outputs: scenario === "missing_output" ? {} : { report: "Built 1 APK" },
              };
      if (id === "codex") {
        const events =
          scenario === "oversized"
            ? [
                {
                  type: "item.completed",
                  item: { type: "agent_message", id: "msg", text: "x".repeat(9 * 1024 * 1024) },
                },
              ]
            : scenario === "unchecked"
              ? [{ type: "item.started", item: commandItem("unchecked", "echo hello") }]
              : scenario === "missing_proof"
                ? [approvalRequest(commandItem("unproved", "echo hello"))]
                : scenario === "auth"
                  ? [{ type: "error", message: "Please sign in again." }]
                  : scenario === "quota"
                    ? [{ type: "turn.failed", error: { message: "Reached usage limit." } }]
                    : codexResult(
                        scenario === "outputs" ||
                          scenario === "missing_output" ||
                          scenario === "chat" ||
                          scenario === "judge"
                          ? JSON.stringify(structured)
                          : "Built 1 APK",
                      );
        writeFakeCodexScript(home, {
          profile: AGENT_PROFILES.codex,
          events: [
            ...(scenario === "missing_proof" ? [] : [threadStarted]),
            ...(scenario === "stop" || scenario === "stop_normal" ? [] : events),
          ],
          actions:
            scenario === "stop"
              ? ["spawn_child", "ignore_sigterm"]
              : scenario === "stop_normal"
                ? ["spawn_child"]
                : [],
        });
      } else {
        const actions =
          scenario === "oversized"
            ? [{ do: "raw" as const, line: "x".repeat(9 * 1024 * 1024) }]
            : scenario === "unchecked"
              ? [
                  { do: "ungated" as const, id: "unchecked", name: "Bash", input: { command: "echo hello" } },
                  { do: "result" as const },
                ]
              : scenario === "missing_proof"
                ? [
                    { do: "tool" as const, id: "unproved", name: "Bash", input: { command: "echo hello" } },
                    { do: "result" as const },
                  ]
                : scenario === "auth"
                  ? [{ do: "auth_failure" as const }]
                  : scenario === "quota"
                    ? [{ do: "rate_limit" as const, status: "rejected", limit: { resetsAt: 1794394800 } }]
                    : scenario === "stop"
                      ? [
                          { do: "ignore_sigterm" as const },
                          { do: "spawn_child" as const },
                          { do: "pause" as const, ms: 20000 },
                        ]
                      : scenario === "stop_normal"
                        ? [{ do: "spawn_child" as const }, { do: "pause" as const, ms: 20000 }]
                        : [
                            {
                              do: "result" as const,
                              result: "Built 1 APK",
                              ...(scenario === "outputs" ||
                              scenario === "missing_output" ||
                              scenario === "chat" ||
                              scenario === "judge"
                                ? { structured }
                                : {}),
                            },
                          ];
        writeFakeScript(home, {
          plays: [{ when: "", ...(scenario === "missing_proof" ? { init: false as const } : {}), actions }],
        });
      }
    },
    calls() {
      return id === "codex"
        ? readFakeCodexCalls(home)
        : readFakeCalls(home).filter((row) => row.kind === "call");
    },
  };
  return { adapter, fake, request };
}

import { AGENT_CATALOG, type AgentId } from "./catalog.ts";

function catalog(id: AgentId) {
  const entry = AGENT_CATALOG.find((value) => value.id === id);
  if (!entry) throw new Error("missing catalog");
  return entry;
}

for (const id of ["claude-code", "codex"] as const)
  describe(id, () => {
    for (const caseId of [
      "TC-j31-20",
      "TC-SR4-15",
      "TC-AGT-34",
      "TC-AGT-35",
      "TC-AGT-36",
      "TC-AGT-37",
      "TC-AGT-38",
      "TC-AGT-39",
    ] as const) {
      test(caseId, { timeout: 30000 }, async () => {
        const { runConformance } = await import("./conformance.ts");
        const { adapter, fake, request } = fixture(id);
        await runConformance(adapter, fake, request, caseId);
      });
    }
  });

test("TC-SR4-15 names the rule broken by a third adapter", async () => {
  const { runConformance } = await import("./conformance.ts");
  const { adapter, fake, request } = fixture("codex");
  const broken: AgentAdapter = {
    ...adapter,
    id: "third",
    runStep: async () => ({ exit: "ok", text: "", outputs: {} }),
  };
  await expect(runConformance(broken, fake, request, "TC-AGT-36")).rejects.toThrow("TC-AGT-36");
});

test.each(["claude-code", "codex"] as const)(
  "TC-AGT-38 TC-j31-22 %s records its quota cause and keeper wait",
  async (id) => {
    const { adapter, fake } = fixture(id);
    const result = await fake.flow("quota", adapter);
    // B-22.T11: the real Codex error has no reset, so the keeper uses its first back-off.
    expect(result.run.state).toBe("blocked");
    expect(result.run.cause).toEqual({
      code: "usage_limit",
      params:
        id === "codex" ? { agent: adapter.name } : { agent: adapter.name, until: "2026-11-11T11:00:00.000Z" },
    });
    expect(result.quota.rejectedUntil).toBe(
      Date.parse(id === "codex" ? "2026-11-11T09:15:00.000Z" : "2026-11-11T11:00:00.000Z"),
    );
  },
);
