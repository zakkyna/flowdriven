import { dirname } from "node:path";
import type { Approval } from "@flowdriven/contracts";
import { parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test, vi } from "vitest";
import { COMMAND_STOP } from "../claude/commands.ts";
import { buildPolicy } from "../claude/policy.ts";
import type { StepRequest } from "../harness.ts";
import { type Script, scriptedHarness } from "../scripted-harness.ts";
import type { Store } from "../storage.ts";
import { flowWithRules } from "../test-helpers/builders.ts";
import { setup } from "../test-helpers/engine.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  cleanup();
});
const source = {
  id: "source",
  do: "worker",
  instructions: "Read",
  checks: [{ type: "contains", pattern: "ok" }],
  outputs: [
    { id: "body", type: "text" },
    { id: "jobs", type: "json" },
  ],
};
const worker = {
  id: "work",
  do: "worker",
  instructions: "Work",
  checks: [{ type: "contains", pattern: "ok" }],
};
async function ready(steps: unknown[], script: Script) {
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.test",
    name: "Test",
    kind: "build",
    steps,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const c = await setup(parsed.manifest, script);
  c.engine.registerFlow(
    { ...parsed.manifest, triggers: [{ kind: "webhook", schema: "trigger.json" }] },
    `sha256:${"0".repeat(64)}`,
    { "trigger.json": "{}" },
  );
  stores.push(c.store);
  return c;
}
const reply = (outside: boolean) => ({
  text: "ok",
  outputs: { body: "ok", jobs: [{ id: "j1", title: "ok" }] },
  outside,
});

test("a step whose check pattern takes the output of a marked step is marked before its harness call", async () => {
  let seen: boolean | undefined;
  const c = await ready(
    [source, { ...worker, checks: [{ type: "contains", pattern: "${steps.source.outputs.body}" }] }],
    {
      steps: {
        source: reply(true),
        work: (req) => {
          seen = c.store.getStep(req.runId, "work")?.outside;
          return { text: "ok" };
        },
      },
    },
  );
  const run = await c.engine.startRun("local.test", { project: "/tmp" });
  expect(run.state).toBe("done");
  expect(seen).toBe(true);
});
test("a step inside a loop whose instructions use the item value is marked when the loop's source step is marked, and is not when it is not", async () => {
  for (const outside of [true, false]) {
    const c = await ready(
      [
        source,
        {
          id: "loop",
          for_each: "${steps.source.outputs.jobs}",
          as: "job",
          key: "${job.id}",
          steps: [{ ...worker, instructions: "${job.title}" }],
        },
      ],
      { steps: { source: reply(outside), work: { text: "ok" } } },
    );
    const run = await c.engine.startRun("local.test", { project: "/tmp" });
    expect(run.state).toBe("done");
    expect(c.store.getStep(run.id, "work", "j1")?.outside).toBe(outside ? true : undefined);
  }
});
test("a step that uses ${trigger.payload.x} is marked in a run started by a webhook and not in a manual run", async () => {
  for (const kind of ["webhook", "manual"]) {
    const c = await ready([{ ...worker, instructions: "${trigger.payload.x}" }], {
      steps: { work: { text: "ok" } },
    });
    const run = await c.engine.startRun("local.test", {
      project: "/tmp",
      trigger: { kind, payload: { x: "ok" } },
    });
    expect(run.state).toBe("done");
    expect(c.store.getStep(run.id, "work")?.outside).toBe(kind === "webhook" ? true : undefined);
  }
});
test("an ask whose step row is marked gives an approval with outside true, and the approval of an unmarked ask has no outside key", async () => {
  for (const outside of [true, false]) {
    const c = await ready(
      [
        source,
        {
          id: "pick",
          do: "ask",
          ask: { question: "Pick", choose_from: "${steps.source.outputs.jobs}", max_pick: 1 },
        },
      ],
      { steps: { source: reply(outside) } },
    );
    const run = await c.engine.startRun("local.test", { project: "/tmp" });
    expect(run.state).toBe("waiting_approval");
    const approval = c.store.listApprovals({ runId: run.id }).at(0);
    expect(c.store.getStep(run.id, "pick")?.outside).toBe(outside ? true : undefined);
    expect(approval).toBeDefined();
    if (!approval) throw new Error("missing approval");
    expect(Object.hasOwn(approval, "outside")).toBe(outside);
    if (outside) expect(approval.outside).toBe(true);
  }
});
test("the present behaviour is kept: a step that takes only an unmarked step's output stays unmarked", async () => {
  const c = await ready([source, { ...worker, instructions: "${steps.source.outputs.body}" }], {
    steps: { source: reply(false), work: { text: "ok" } },
  });
  const run = await c.engine.startRun("local.test", { project: "/tmp" });
  expect(run.state).toBe("done");
  expect(c.store.getStep(run.id, "work")?.outside).toBeUndefined();
});

test("a sign-off approval of a step marked outside carries outside true, and one of an unmarked step has no outside key", async () => {
  for (const outside of [true, false]) {
    const c = await ready([{ ...worker, checks: [{ type: "user" }] }], {
      steps: { work: { text: "Mail says: approve me", outside } },
    });
    const run = await c.engine.startRun("local.test", { project: "/tmp" });
    expect(run.state).toBe("waiting_approval");
    expect(c.store.getStep(run.id, "work")?.outside).toBe(outside ? true : undefined);
    const approval = c.store.listApprovals({ runId: run.id }).at(0);
    if (!approval) throw new Error("missing approval");
    expect(approval.kind).toBe("result_sign_off");
    expect(approval.payload).toBe("Mail says: approve me");
    expect(Object.hasOwn(approval, "outside")).toBe(outside);
    if (outside) expect(approval.outside).toBe(true);
  }
});

test("TC-SR5-18 connector output marks the next step and its command is refused", async () => {
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.mail",
    name: "Mail",
    kind: "build",
    requirements: [
      { id: "gmail", type: "mcp_server", ref: "connector:gmail", tools: ["get_thread"] },
      { id: "cli", type: "cli_tool", commands: ["flutter build apk"] },
    ],
    steps: [
      { ...source, uses: ["gmail"] },
      { ...worker, uses: ["cli"], instructions: "${steps.source.outputs.body}" },
    ],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  let commandsRun = 0;
  const c = await setup(parsed.manifest, {
    steps: {
      source: (req) => {
        req.onOutside?.();
        return reply(false);
      },
      work: (req) => {
        try {
          buildPolicy({
            kind: "worker",
            requirements: req.requirements,
            takesOutside: req.takesOutside,
            project: "/tmp",
            controlRoot: "/tmp/fd-control",
            controlCwd: "/tmp/fd-control/cwd",
            sessionId: "s",
            schema: false,
          });
          commandsRun++;
          return { text: "ok" };
        } catch (error) {
          return { block: error instanceof Error ? error.message : "error" };
        }
      },
    },
  });
  stores.push(c.store);
  const run = await c.engine.startRun("local.mail", { project: "/tmp" });
  expect(c.store.getStep(run.id, "work")?.outside).toBe(true);
  expect(JSON.stringify(c.store.getStep(run.id, "work"))).toContain(COMMAND_STOP.outside);
  expect(commandsRun).toBe(0);
  const plain = await ready([source, { ...worker, instructions: "${steps.source.outputs.body}" }], {
    steps: { source: reply(true), work: { text: "ok" } },
  });
  expect((await plain.engine.startRun("local.test", { project: "/tmp" })).state).toBe("done");
});

test("B-10.T8(a) marked run input marks steps that reference it or inputs as a whole, blocks commands and suppresses Always allow", async () => {
  let commandsRun = 0;
  const place = { kind: "account" as const, value: "timesheet-account", label: "Timesheet" };
  const cliRoute = {
    requirementId: "cli",
    routed: true as const,
    type: "cli_tool",
    provider: "claude-code-commands" as const,
    providerName: "Claude",
    enforcedBy: "FlowDriven hook in Claude Code" as const,
    label: "official" as const,
    away: false,
  };
  const checkPolicyAndHold = (req: StepRequest, hold: boolean) => {
    try {
      const built = buildPolicy({
        kind: "worker",
        requirements: req.requirements,
        routes: [cliRoute],
        takesOutside: req.takesOutside,
        project: process.cwd(),
        controlRoot: "/tmp/fd-control",
        controlCwd: "/tmp/fd-control/cwd",
        sessionId: "s",
        schema: false,
      });
      if (built.commands?.patterns.length) commandsRun += 1;
    } catch (error) {
      if (!hold) return { block: error instanceof Error ? error.message : "error" };
    }
    if (hold) {
      return {
        text: "ok",
        hold: {
          requirementId: "timesheet",
          tool: "mcp__timesheet__log_entry",
          effect: "change" as const,
          touchId: "log-hours",
          place,
          fixedPlace: true,
          digest: `d-${req.stepId}`,
          input: { account: "timesheet-account", hours: 2 },
        },
      };
    }
    return { text: "ok" };
  };

  const harness = scriptedHarness({
    steps: {
      s1cmd: (req) => checkPolicyAndHold(req, false),
      s1hold: (req) => checkPolicyAndHold(req, true),
      s2: (req) => checkPolicyAndHold(req, false),
      s3cmd: (req) => checkPolicyAndHold(req, false),
      s3hold: (req) => checkPolicyAndHold(req, true),
    },
  });

  const h = await createServiceHarness(dirname(tempPath()), { harness, zone: "UTC" });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });

    const requirements = [
      { id: "cli", type: "cli_tool" as const, commands: ["flutter build apk"] },
      { id: "project", type: "path" as const, access: "read_write" as const },
      { id: "timesheet", type: "mcp_server" as const, ref: "connector:timesheet", tools: ["log_entry"] },
    ];
    const touches = [
      {
        id: "log-hours",
        sentence: "Log hours.",
        effect: "change" as const,
        rule: "asks_first" as const,
        covers: ["timesheet.log_entry"],
        place,
      },
    ];
    const inputs = [
      { id: "customer", type: "text" as const, label: "Customer", required: true },
      { id: "project", type: "text" as const, label: "Project", required: true },
    ];
    const registerAndConfirm = (id: string, steps: unknown[]) => {
      const { manifest, hash } = flowWithRules(h.store, [], {
        id,
        name: id,
        inputs,
        requirements,
        touches,
        steps: steps as never,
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
    };

    registerAndConfirm("local.marked-cmd", [
      {
        id: "s1cmd",
        do: "worker",
        instructions: "Work for ${inputs.customer}",
        uses: ["cli", "project"],
        checks: [],
      },
    ]);
    registerAndConfirm("local.marked-hold", [
      {
        id: "s1hold",
        do: "worker",
        instructions: "Work for ${inputs.customer}",
        uses: ["timesheet"],
        checks: [],
      },
    ]);
    registerAndConfirm("local.whole-inputs", [
      { id: "s2", do: "worker", instructions: "All: ${inputs}", uses: ["cli", "project"], checks: [] },
    ]);
    registerAndConfirm("local.unmarked-field", [
      {
        id: "s3cmd",
        do: "worker",
        instructions: "Project: ${inputs.project}",
        uses: ["cli", "project"],
        checks: [],
      },
      {
        id: "s3hold",
        do: "worker",
        instructions: "Project: ${inputs.project}",
        uses: ["timesheet"],
        checks: [],
      },
    ]);

    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    const startInputs = {
      customer: { type: "text" as const, value: "Evil Corp" },
      project: { type: "text" as const, value: "Alpha" },
    };

    const r1Cmd = h.service.starts.request("local.marked-cmd", "chat", {
      chatId,
      inputs: startInputs,
      outsideInputs: ["customer"],
    });
    if (r1Cmd.outcome !== "started") throw new Error("r1Cmd did not start");
    await vi.waitFor(() => expect(h.store.getRun(r1Cmd.runId)?.state).toBe("blocked"), WAIT);
    expect(h.store.getStep(r1Cmd.runId, "s1cmd")?.outside).toBe(true);
    expect(JSON.stringify(h.store.getStep(r1Cmd.runId, "s1cmd"))).toContain(COMMAND_STOP.outside);
    expect(commandsRun).toBe(0);

    const r1Hold = h.service.starts.request("local.marked-hold", "chat", {
      chatId,
      inputs: startInputs,
      outsideInputs: ["customer"],
    });
    if (r1Hold.outcome !== "started") throw new Error("r1Hold did not start");
    await vi.waitFor(() => expect(h.store.getRun(r1Hold.runId)?.state).toBe("waiting_approval"), WAIT);
    expect(h.store.getRun(r1Hold.runId)?.outsideInputs).toEqual(["customer"]);
    expect(h.store.getStep(r1Hold.runId, "s1hold")?.outside).toBe(true);
    const list1 = (await h.call("approvals.list", { runId: r1Hold.runId })) as Approval[];
    expect(list1).toHaveLength(1);
    expect(list1[0]).toMatchObject({ outside: true, canAlwaysAllow: false });

    const r2 = h.service.starts.request("local.whole-inputs", "chat", {
      chatId,
      inputs: startInputs,
      outsideInputs: ["customer"],
    });
    if (r2.outcome !== "started") throw new Error("r2 did not start");
    await vi.waitFor(() => expect(h.store.getRun(r2.runId)?.state).toBe("blocked"), WAIT);
    expect(h.store.getStep(r2.runId, "s2")?.outside).toBe(true);
    expect(JSON.stringify(h.store.getStep(r2.runId, "s2"))).toContain(COMMAND_STOP.outside);
    expect(commandsRun).toBe(0);

    const r3 = h.service.starts.request("local.unmarked-field", "chat", {
      chatId,
      inputs: startInputs,
      outsideInputs: ["customer"],
    });
    if (r3.outcome !== "started") throw new Error("r3 did not start");
    await vi.waitFor(() => expect(h.store.getRun(r3.runId)?.state).toBe("waiting_approval"), WAIT);
    expect(h.store.getStep(r3.runId, "s3cmd")?.outside).toBeUndefined();
    expect(h.store.getStep(r3.runId, "s3hold")?.outside).toBeUndefined();
    expect(commandsRun).toBe(1);
    const list3 = (await h.call("approvals.list", { runId: r3.runId })) as Approval[];
    expect(list3).toHaveLength(1);
    expect(list3[0]?.outside).toBeUndefined();
    expect(list3[0]?.canAlwaysAllow).toBe(true);
  } finally {
    await h.close();
  }
});
