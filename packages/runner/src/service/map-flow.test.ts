import { FlowDetail, FlowManifest, FlowSummary, ReadinessReport, Settings } from "@flowdriven/contracts/v1";
import { Check, parseManifest, Requirement, Trigger } from "@flowdriven/sdk";
import { expect, test } from "vitest";
import { demoFlow } from "../demo/demo-flow.ts";
import type { FlowRow, RunRow } from "../storage.ts";
import { coreVersion } from "./map-flow.ts";
import {
  defaultSettings,
  describeCheck,
  toFlowDetail,
  toFlowManifest,
  toFlowSummary,
  toReadinessReport,
} from "./map-flow-v1.ts";

const date = "2026-11-11T00:00:00.000Z";
function row(): FlowRow {
  const { manifest, files } = demoFlow();
  return {
    id: manifest.id,
    version: manifest.version,
    hash: `sha256:${"a".repeat(64)}`,
    manifest,
    files,
    registeredAt: date,
  };
}
function run(id: string, startedAt: string): RunRow {
  return {
    id,
    flowId: row().id,
    flowHash: "a".repeat(64),
    flowVersion: "0.1.0",
    state: "done",
    project: ".",
    inputs: {},
    params: {},
    requirements: [],
    startedAt,
  };
}
test("toFlowManifest maps loops, asks, when lines, params, triggers and requirement defaults", () => {
  const m = demoFlow().manifest;
  m.requirements = [Requirement.parse({ id: "browser", type: "harness" })];
  m.triggers = [Trigger.parse({ kind: "schedule", every: "1h", days: ["mon", "tue"] })];
  const result = FlowManifest.parse(toFlowManifest(m));
  expect(result.steps.map((s) => s.do)).toEqual(["worker", "loop", "ask", "loop"]);
  expect(result.steps.at(1)?.loop?.steps.at(1)?.when).toBe("rough.score.value >= params.min_score");
  expect(result.params?.min_score?.default).toBe(7);
  expect(result.requirements.at(0)?.ref).toBe("browser");
  expect(result.triggers).toEqual([{ kind: "schedule", summary: "Every 1h on mon, tue" }]);
});
test("check summaries fall back to a description", () => {
  const cases: [unknown, string][] = [
    [{ type: "command", cmd: "npm", args: ["test", "x"] }, "Runs npm test x"],
    [{ type: "files", paths: ["a", "b"] }, "Files exist: a, b"],
    [{ type: "schema", file: "a" }, "Matches a"],
    [{ type: "contains", patterns: ["a", "b"] }, "Contains a, b"],
    [{ type: "not_contains", pattern: "x" }, "Does not contain x"],
    [{ type: "judge", rubric: "quality" }, "A reviewer approves it (quality)"],
    [{ type: "user" }, "You approve the result"],
    [{ type: "probe", tool: "app.ping" }, "app.ping answers"],
  ];
  for (const [input, expected] of cases) expect(describeCheck(Check.parse(input))).toBe(expected);
  const m = demoFlow().manifest;
  expect(FlowManifest.parse(toFlowManifest(m)).steps.at(0)?.checks.at(0)?.summary).toBe(
    "Matches checks/alerts.schema.json",
  );
});

test("R-33 a default answer reads the way the person would type it", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { toFlowDetail } = await import("./map-flow.ts");
  const r = row();
  const parsed = parseManifest({
    ...demoFlow().manifest,
    format: "flowdriven-flow/1.2",
    inputs: [
      { id: "tone", label: "Tone", type: "choice", choices: [{ key: "w", label: "Warm" }], default: "w" },
      { id: "time", label: "Time", type: "duration", default: 90 },
      { id: "tags", label: "Tags", type: "list<text>", default: ["red", "blue, green"] },
      { id: "day", label: "Day", type: "date", default: "today" },
      { id: "client", label: "Client", type: "text", required: true },
    ],
  });
  if (!parsed.ok) throw new Error("invalid manifest");
  r.manifest = parsed.manifest;
  const store = await openSqliteStore(":memory:");
  try {
    expect(toFlowDetail(r, store).inputs.map((input) => input.default)).toEqual([
      { kind: "value", value: "Warm" },
      { kind: "value", value: "1h 30m" },
      { kind: "value", value: 'red, "blue, green"' },
      { kind: "today" },
      undefined,
    ]);
  } finally {
    store.close();
  }
});

test("toFlowSummary and toFlowDetail show the last run, the approved sign-off and the playback", () => {
  const r = row();
  const runs = [run("run-1", date), run("run-2", date)];
  const summary = FlowSummary.parse(toFlowSummary(r, runs));
  expect(summary.lastRun?.runId).toBe("run-2");
  expect(summary.signOff).toEqual({ state: "approved", version: "0.1.0" });
  expect(summary.stepCount).toBe(4);
  expect(summary.saved).toBe(true);
  const detail = FlowDetail.parse(
    toFlowDetail(r, runs, [
      {
        runId: "run-2",
        stepId: "alerts",
        itemKey: "",
        state: "passed",
        attempts: [],
        outputs: {},
        checks: [],
      },
    ]),
  );
  expect(detail.playback.goal).toBe("Sample job review");
  expect(detail.playback.asksApprovalFor).toContain("Which jobs get a prototype?");
  expect(detail.playback.asksApprovalFor).toContain('Approving the result of "proposal"');
  expect(detail.stepStatus).toEqual({
    alerts: "passed",
    review: "pending",
    pick: "pending",
    build: "pending",
  });
  expect(detail.conversation).toEqual([]);
  expect(detail.canUndo).toBe(false);
  expect(coreVersion("1.2.3-beta.1+7")).toBe("1.2.3");
});
test("toReadinessReport gives one unchecked row per requirement and is ready only without required ones", () => {
  const r = row();
  const m = demoFlow().manifest;
  m.requirements = [
    Requirement.parse({ id: "a", type: "harness" }),
    Requirement.parse({ id: "b", type: "account", required: false }),
  ];
  r.manifest = m;
  const report = ReadinessReport.parse(toReadinessReport(r, date));
  expect(report.ready).toBe(false);
  expect(report.items.map((i) => i.state)).toEqual(["unchecked", "unchecked"]);
  expect(report.items.at(0)?.detail).toBe(
    "Not checked yet. Checking requirements arrives with the readiness engine.",
  );
  m.requirements = m.requirements.slice(1);
  expect(ReadinessReport.parse(toReadinessReport(r, date)).ready).toBe(true);
});
test("defaultSettings validates against Settings and names the month", () => {
  expect(Settings.parse(defaultSettings(date)).budget.month).toBe("2026-11");
});

test("TC-STO-36 root flow model shows live state, required inputs and rule placement", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { toFlowDetail: rootDetail } = await import("./map-flow.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const place = { kind: "account" as const, value: "account", label: "Account" };
    const { manifest, hash } = flowWithRules(
      store,
      [
        { id: "log", sentence: "Log hours", effect: "change", rule: "asks_first", covers: [], place },
        { id: "send", sentence: "Send", effect: "send", rule: "asks_first", covers: [], place },
      ],
      { inputs: [{ id: "name", type: "text", label: "Name", required: true }] },
    );
    const rule = store.makeRule({
      flowId: manifest.id,
      touchId: "log",
      effect: "change",
      place,
      sentence: "Log hours",
      createdAt: date,
      createdBy: "confirm",
    });
    const row = store.getFlow(manifest.id, hash);
    if (!row) throw new Error("Missing version");
    const detail = rootDetail(row, store);
    expect(detail.summary).toMatchObject({ state: "new", live: null, asksFor: ["Name"] });
    expect(detail.touches).toMatchObject([
      { id: "log", list: "on_its_own", byRule: rule.id },
      { id: "send", list: "asks_first", alwaysAsks: true },
    ]);
    expect(detail.confirmLists).toEqual({ onItsOwn: [], asksFirst: ["log", "send"], never: [] });
    store.createRun({
      id: "run-live",
      flowId: manifest.id,
      flowHash: hash,
      flowVersion: manifest.version,
      state: "running",
      project: ".",
      inputs: {},
      params: {},
      requirements: [],
      startedAt: date,
    });
    expect(rootDetail(row, store).summary.live).toBe("running");
  } finally {
    store.close();
  }
});

test("TC-STO-36 required defaults and remembered answers do not appear in asksFor", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { toFlowDetail: rootDetail } = await import("./map-flow.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const { manifest, hash } = flowWithRules(store, [], {
      inputs: [
        { id: "saved", type: "text", label: "Saved", required: true, remember: true },
        { id: "defaulted", type: "text", label: "Defaulted", required: true, default: "hello" },
        { id: "needed", type: "text", label: "Needed", required: true },
      ],
    });
    store.putRemembered({
      flowId: manifest.id,
      inputId: "saved",
      kind: "remember",
      value: { type: "text", value: "Example" },
      outside: false,
      savedAt: date,
      runId: "run-1",
    });
    const row = store.getFlow(manifest.id, hash);
    if (!row) throw new Error("Missing version");
    const detail = rootDetail(row, store);
    expect(detail.summary.asksFor).toEqual(["Needed"]);
    expect(detail.inputs).toMatchObject([
      { id: "saved", line: "remembers", remembered: "Example" },
      { id: "defaulted", line: "default", default: { kind: "value", value: "hello" } },
      { id: "needed", line: "asks" },
    ]);
  } finally {
    store.close();
  }
});

test("B-01.T23 flow detail answers the input question", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { toFlowDetail: rootDetail } = await import("./map-flow.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const { manifest, hash } = flowWithRules(store, [], {
      inputs: [{ id: "hours", type: "duration", label: "Hours", required: true, ask: "How long?" }],
    });
    const row = store.getFlow(manifest.id, hash);
    if (!row) throw new Error("Missing version");
    expect(rootDetail(row, store).inputs[0]?.ask).toBe("How long?");
  } finally {
    store.close();
  }
});

test("TC-j21-29 skill origin shows the skill name", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { toFlowDetail: rootDetail } = await import("./map-flow.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const { manifest, hash } = flowWithRules(store, []);
    const row = store.getFlow(manifest.id, hash);
    const head = store.getFlowHead(manifest.id);
    if (!row || !head) throw new Error("Missing flow");
    store.putFlowHead({
      ...head,
      origin: { kind: "skill", chatId: "chat", draftId: "draft", skillId: "claude-code:timesheet-skill" },
    });
    expect(rootDetail(row, store).summary.madeFromSkill).toEqual({
      skillId: "claude-code:timesheet-skill",
      name: "timesheet-skill",
    });
    store.putFlowHead({ ...head, origin: { kind: "chat", chatId: "chat", draftId: "draft" } });
    expect(rootDetail(row, store).summary.madeFromSkill).toBeUndefined();
    store.putFlowHead({
      ...head,
      origin: { kind: "skill", chatId: "chat", draftId: "draft", skillId: "timesheet-skill" },
    });
    expect(rootDetail(row, store).summary.madeFromSkill?.name).toBe("timesheet-skill");
  } finally {
    store.close();
  }
});

test("B-13.T29 project folder displays its pinned path", async () => {
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const { flowWithRules } = await import("../test-helpers/builders.ts");
  const { toFlowDetail } = await import("./map-flow.ts");
  const store = await openSqliteStore(":memory:");
  try {
    const place = { kind: "folder" as const, value: "project", label: "Project" };
    const { manifest, hash } = flowWithRules(
      store,
      [{ id: "write", sentence: "Write", effect: "local_write", rule: "runs_alone", covers: [], place }],
      { requirements: [{ id: "project", type: "path", ref: "project", access: "read_write" }] },
    );
    store.putConfirmation({
      flowId: manifest.id,
      hash,
      at: date,
      by: "confirm_dialog",
      onItsOwn: ["write"],
      pins: { skills: {}, folders: { project: { path: "/tmp/project", access: "read_write" } } },
    });
    const row = store.getFlow(manifest.id, hash);
    if (!row) throw new Error("Missing flow");
    expect(toFlowDetail(row, store).touches[0]?.place?.value).toBe("/tmp/project");
  } finally {
    store.close();
  }
});
