import { expect } from "vitest";
import { startChild } from "../claude/child.ts";
import type { AgentAdapter, StepRequest } from "../harness.ts";

export type Scenario =
  | "ok"
  | "missing_proof"
  | "auth"
  | "quota"
  | "outputs"
  | "missing_output"
  | "stop"
  | "stop_normal"
  | "chat"
  | "judge"
  | "unchecked"
  | "oversized";
export interface FakeCli {
  scenarios: Record<Case, (scenario: Scenario, model: string) => void>;
  models: readonly [string, string];
  modelFlag: string;
  audit: string[];
  signals: { pid: number; signal: NodeJS.Signals; at: number }[];
  children(): number[];
  answered(): number;
  denied(): boolean;
  settings(): string | undefined;
  held(rejected?: boolean): Promise<import("../harness.ts").StepResult>;
  finishedEvents(
    adapter: AgentAdapter,
  ): Promise<{ result: import("../harness.ts").StepResult; events: import("../harness.ts").StepEvent[] }>;
  flow(
    scenario: Scenario,
    adapter: AgentAdapter,
  ): Promise<{
    run: import("../storage.ts").RunRow;
    quota: import("../keeper/types.ts").HarnessQuota;
    rows: import("../storage.ts").UsageEventRow[];
  }>;
  prepare(scenario: Scenario, model: string): void;
  calls(): { args: string[]; env: string[]; prompt?: string }[];
}
type Case =
  | "TC-j31-20"
  | "TC-SR4-15"
  | "TC-AGT-34"
  | "TC-AGT-35"
  | "TC-AGT-36"
  | "TC-AGT-37"
  | "TC-AGT-38"
  | "TC-AGT-39";
const forbidden = [
  "--dangerously-skip-permissions",
  "--allow-dangerously-skip-permissions",
  "--permission-mode",
  "--yolo",
  "--trust-all-tools",
  "--dangerously-bypass-approvals-and-sandbox",
  "--full-auto",
  "danger-full-access",
];
export async function runConformance(
  adapter: AgentAdapter,
  fake: FakeCli,
  request: StepRequest,
  caseId: Case,
): Promise<void> {
  const settings: (string | undefined)[] = [];
  const step = async (scenario: Scenario, model = fake.models[0]) => {
    fake.scenarios[caseId](scenario, model);
    return adapter.runStep({
      ...request,
      model,
      onStart: () => settings.push(fake.settings()),
      outputs:
        scenario === "outputs" || scenario === "missing_output" ? [{ id: "report", type: "text" }] : [],
    });
  };
  const chat = async (model: string) => {
    fake.scenarios[caseId]("chat", model);
    if (!adapter.chat) throw new Error("chat is unavailable");
    return adapter.chat({
      chatId: "chat",
      messageId: "message",
      attempt: 1,
      model,
      schema: { type: "object", properties: { ok: { type: "boolean" } } },
      prompt: "Hello.",
      signal: request.signal,
    });
  };
  const judge = async (model: string) => {
    fake.scenarios[caseId]("judge", model);
    return adapter.judge({
      runId: "run",
      stepId: "step",
      model,
      rubric: "ok",
      output: "ok",
      signal: request.signal,
    });
  };
  const compare = async () => {
    expect((await step("ok", fake.models[0])).exit).toBe("ok");
    expect((await step("ok", fake.models[1])).exit).toBe("ok");
    const calls = fake.calls().slice(-2);
    expect(calls).toHaveLength(2);
    const normalize = (args: string[]) =>
      args.map((value, i) =>
        [fake.modelFlag, "--session-id", "--settings", "-C", "--output-schema"].includes(args[i - 1] ?? "")
          ? "<variable>"
          : value,
      );
    expect(normalize(calls[0]?.args ?? [])).toEqual(normalize(calls[1]?.args ?? []));
    expect(calls[0]?.env).toEqual(calls[1]?.env);
    expect(calls[0]?.prompt).toEqual(calls[1]?.prompt);
    if (adapter.id === "claude-code") {
      expect(settings[0]).toBeDefined();
      expect(settings[0]).toEqual(settings[1]);
    }
    expect((await chat(fake.models[0])).exit).toBe("ok");
    expect((await chat(fake.models[1])).exit).toBe("ok");
    const chats = fake.calls().slice(-2);
    expect(normalize(chats[0]?.args ?? [])).toEqual(normalize(chats[1]?.args ?? []));
    expect(chats[0]?.env).toEqual(chats[1]?.env);
    expect(chats[0]?.prompt).toEqual(chats[1]?.prompt);
    for (const call of chats) {
      expect(call.prompt).toBe("Hello.");
      expect(call.args).not.toContain("Hello.");
      expect(call.env).toEqual(["HOME", "LANG", "PATH", "TMPDIR", "USER"]);
      if (adapter.id === "claude-code") expect(call.args[call.args.indexOf("--tools") + 1]).toBe("");
      if (adapter.id === "codex") expect(call.args).toContain("--output-schema");
    }
  };
  try {
    switch (caseId) {
      case "TC-j31-20":
      case "TC-AGT-35":
        await compare();
        break;
      case "TC-SR4-15": {
        fake.scenarios[caseId]("ok", fake.models[0]);
        const input = {
          ...request,
          model: fake.models[0],
          anotherWay: { text: "Only write the summary." },
          approvedCalls: [{ tool: "Bash", input: { command: "echo approved" }, outsideFlow: true as const }],
        };
        // B-22.T9: folder-limited Codex refuses outside text before starting.
        if (adapter.id === "codex") {
          const refused = await adapter.runStep({ ...input, takesOutside: true });
          expect(refused.cause).toMatchObject({ code: "agent_cannot_be_limited" });
          expect(fake.calls()).toHaveLength(0);
        }
        const result = await adapter.runStep({
          ...input,
          takesOutside: adapter.id !== "codex",
        });
        expect(result.exit).toBe("ok");
        expect(fake.calls()).toHaveLength(1);
        const prompt = fake.calls()[0]?.prompt ?? "";
        expect(prompt).toMatch(
          /--- OWNER ANOTHER WAY [a-f0-9]{16} ---\nOnly write the summary\.\n--- END OWNER ANOTHER WAY [a-f0-9]{16} ---/,
        );
        expect(prompt).toContain('Bash {"command":"echo approved"}');
        expect(prompt.indexOf("The owner approved this call")).toBeLessThan(
          prompt.indexOf("--- Step instructions ---"),
        );
        const completed = await fake.finishedEvents(adapter);
        expect(completed.result.exit).toBe("ok");
        expect(completed.events).toEqual([
          expect.objectContaining({ tool: adapter.id === "codex" ? "Write" : "Read" }),
        ]);
        expect((await step("unchecked")).exit).toBe("failed");
        expect((await step("oversized")).exit).toBe("failed");
        expect((await fake.held(true)).hold).toBeUndefined();
        expect(fake.denied()).toBe(true);
        break;
      }
      case "TC-AGT-34": {
        await step("ok");
        await chat(fake.models[0]);
        expect((await judge(fake.models[0])).verdict).toBe("passed");
        expect((await adapter.signInStatus()).state).toBe("ready");
        for (const call of fake.calls()) {
          expect(call.env).toEqual(["HOME", "LANG", "PATH", "TMPDIR", "USER"]);
          if (call.prompt) expect(call.args).not.toContain(call.prompt);
          for (const flag of forbidden) expect(call.args).not.toContain(flag);
          if (adapter.id === "codex" && call.args[0] === "exec")
            expect(call.args.some((arg) => arg === "workspace-write" || arg === "read-only")).toBe(true);
        }
        expect(() =>
          startChild("unused", ["--dangerously-skip-permissions"], { cwd: request.project, env: {} }),
        ).toThrow();
        break;
      }
      case "TC-AGT-36": {
        const result = await step("missing_proof");
        expect(result.exit).toBe("failed");
        expect(result.cause?.code).toBe("limits_not_applied");
        expect(fake.answered()).toBe(0);
        expect(fake.audit).toContain("limits_not_applied");
        expect((await step("ok")).exit).toBe("ok");
        const blocked = await fake.flow("missing_proof", adapter);
        expect(blocked.run).toMatchObject({ state: "blocked", cause: { code: "limits_not_applied" } });
        break;
      }
      case "TC-AGT-37": {
        fake.scenarios[caseId]("stop", fake.models[0]);
        let leader = 0;
        const controller = new AbortController();
        const pending = adapter.runStep({
          ...request,
          signal: controller.signal,
          model: fake.models[0],
          onStart: (pid) => {
            leader = pid;
          },
        });
        await expect.poll(() => fake.children().length, { timeout: 5000 }).toBe(1);
        const started = Date.now();
        controller.abort();
        expect((await pending).exit).toBe(adapter.id === "claude-code" ? "failed" : "interrupted");
        expect(fake.signals.map((entry) => entry.signal)).toContain("SIGTERM");
        const killed = fake.signals.find((entry) => entry.signal === "SIGKILL");
        expect(killed?.at).toBeLessThanOrEqual(started + 1500);
        const alive = (pid: number) => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        await expect
          .poll(() => [leader, ...fake.children()].map(alive), { timeout: 2000 })
          .toEqual([false, false]);
        const stoppedRun = await fake.flow("stop", adapter);
        expect(stoppedRun.run.state).toBe("stopped");
        await expect.poll(() => fake.children().map(alive), { timeout: 2000 }).toEqual([false, false]);
        const normalRun = await fake.flow("stop_normal", adapter);
        expect(normalRun.run.state).toBe("stopped");
        await expect.poll(() => fake.children().map(alive), { timeout: 2000 }).toEqual([false, false, false]);
        break;
      }
      case "TC-AGT-38": {
        expect((await step("auth")).exit).toBe("auth");
        expect((await step("quota")).exit).toBe("quota");
        expect((await fake.flow("auth", adapter)).run).toMatchObject({
          state: "needs_login",
          cause: { code: "agent_signed_out", params: { agent: adapter.id } },
        });
        const limited = await fake.flow("quota", adapter);
        expect(limited.run.state).toBe("blocked");
        expect(limited.quota.rejectedUntil).toBeGreaterThan(0);
        break;
      }
      case "TC-AGT-39": {
        expect(await step("outputs")).toMatchObject({
          exit: "ok",
          text: "Built 1 APK",
          outputs: { report: "Built 1 APK" },
        });
        expect((await step("missing_output")).exit).toBe("failed");
        expect((await fake.held()).hold).toMatchObject({
          outsideFlow: true,
          tool: "Bash",
          input: { command: "echo hello" },
        });
        const done = await fake.flow("ok", adapter);
        expect(done.rows).toContainEqual(
          expect.objectContaining({ kind: "worker", harness: adapter.id, exit: "ok" }),
        );
        break;
      }
    }
  } catch (error) {
    throw new Error(`${caseId}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
