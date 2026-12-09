import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivitySummary, RunDetail } from "@flowdriven/contracts";
import { FlowManifest } from "@flowdriven/sdk";
import { createRunnerService, DEMO_HASH } from "../service/service.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { FAKE_CLAUDE_PATH, makeFakeHome, writeFakeScript } from "./fake-claude-script.ts";

export async function runKeeperDemo(o: { releaseFile: string }): Promise<string[]> {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven- ")));
  const home = makeFakeHome();
  const store = await openSqliteStore(":memory:");
  let id = 0;
  const service = createRunnerService({
    store,
    dataDir,
    mode: "live",
    env: { HOME: home, PATH: process.env.PATH, USER: "u" },
    claudePath: FAKE_CLAUDE_PATH,
    now: () => new Date("2026-11-11T00:00:00.000Z"),
    newId: (prefix) => `${prefix}-${++id}`,
    keeper: {
      probes: {
        refresh: async () => {},
        availableMb: () => 8000,
        pressureLevel: () => 1,
        groupRssMb: () => undefined,
        totalMb: () => 16000,
      },
      every: () => () => {},
    },
  });
  try {
    const usage = {
      models: [{ model: "claude-haiku-5-5", input: 4, output: 384, cacheRead: 8454, cacheWrite: 156 }],
      turns: 2,
    };
    const result = {
      do: "result" as const,
      result: "x",
      structured: { report: "x", outputs: { draft: "x" } },
      usage,
    };
    writeFakeScript(home, {
      plays: [
        { when: "ALPHA", actions: [{ do: "hold", file: o.releaseFile }, result] },
        { when: "BETA", actions: [result] },
      ],
    });
    await service.start().settled;
    await service.call("settings.update", { patch: { agentPermission: "on" } });
    await service.call("settings.update", { patch: { keeper: { ceiling: 1 } } });
    for (const [name, marker] of [
      ["alpha", "ALPHA"],
      ["beta", "BETA"],
    ] as const) {
      const flow = FlowManifest.parse({
        format: "flowdriven-flow/1.1",
        id: `local.${name}`,
        name,
        kind: "build",
        steps: [
          {
            id: "a",
            do: "worker",
            instructions: `${marker} Say x`,
            outputs: [{ id: "draft", type: "text" }],
            checks: [{ type: "contains", pattern: "x" }],
          },
        ],
      });
      service.engine.registerFlow(flow, DEMO_HASH, {});
    }
    const a = service.engine.beginStart("local.alpha", { project: join(dataDir, "project") });
    const b = service.engine.beginStart("local.beta", { project: join(dataDir, "project") });
    let detailA: RunDetail | undefined;
    let detailB: RunDetail | undefined;
    let activity: ActivitySummary | undefined;
    for (let turn = 0; turn < 200; turn++) {
      detailA = RunDetail.parse(await service.call("runs.status", { runId: a.run.id }));
      detailB = RunDetail.parse(await service.call("runs.status", { runId: b.run.id }));
      activity = ActivitySummary.parse(await service.call("activity.summary", {}));
      if (
        detailA.state === "running" &&
        detailB.waiting?.reason === "ceiling" &&
        activity.running.length === 2
      )
        break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const waiting = detailB?.waiting;
    if (
      !activity ||
      !detailA ||
      !detailB ||
      detailA.state !== "running" ||
      detailB.state !== "running" ||
      waiting?.reason !== "ceiling" ||
      waiting.running === undefined ||
      waiting.ceiling === undefined ||
      !activity.running.some((row) => row.id === a.run.id) ||
      !activity.running.some((row) => row.id === b.run.id)
    )
      throw new Error("Expected ceiling queue was not reached");
    const label = `Waiting: ${waiting.running} of ${waiting.ceiling} running`;
    const lines = [
      `ceiling 1: ${a.run.id} running, ${b.run.id} waiting: ${label}`,
      `queue: ${waiting.running} step running, ${activity.running.filter((row) => row.waiting?.reason === "ceiling").length} waiting`,
      `${a.run.id} ${detailA.state}`,
      `${b.run.id} ${detailB.state}, waiting: ${waiting.reason}`,
    ];
    writeFileSync(o.releaseFile, "release");
    const [doneA, doneB] = await Promise.all([a.settled, b.settled]);
    if (doneA.state !== "done" || doneB.state !== "done") throw new Error("Demo runs did not finish");
    lines.push(`${doneA.id} ${doneA.state}, ${doneB.id} ${doneB.state}`);
    const final = RunDetail.parse(await service.call("runs.status", { runId: a.run.id }));
    for (const step of final.steps) {
      if (!step.usage?.reported) throw new Error("Step usage was not reported");
      const u = step.usage;
      lines.push(
        `usage ${step.stepId}: input ${u.input}, output ${u.output}, cache read ${u.cacheRead}, cache write ${u.cacheWrite}`,
      );
    }
    const exported = await service.call("runs.export", { runId: a.run.id });
    if (
      typeof exported !== "object" ||
      exported === null ||
      !("markdown" in exported) ||
      typeof exported.markdown !== "string"
    )
      throw new Error("Missing report");
    // The step table of the report also has a row for step a; the usage row is the one under "## Usage".
    const usageAt = exported.markdown.indexOf("\n## Usage\n");
    const row =
      usageAt < 0
        ? undefined
        : exported.markdown
            .slice(usageAt)
            .split("\n")
            .find((line) => line.startsWith("| a |"));
    if (!row) throw new Error("Missing usage row");
    lines.push(row);
    return lines;
  } finally {
    service.stop();
    store.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
}
