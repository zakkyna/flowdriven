import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contentHash } from "@flowdriven/sdk/node";
import { afterEach, expect, test } from "vitest";
import { savedSkillFlow } from "../test-helpers/builders.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";

afterEach(() => cleanup());

test("TC-SKL-06 skill changes, returns, disappears and becomes unreadable", async () => {
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    h.store.putSetting("agentPermission", "on");
    const dir = join(h.dataDir, ".claude/skills/timesheet-skill");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    const original = "---\nname: timesheet-skill\ndescription: Timesheet\n---\nOriginal";
    writeFileSync(file, original);
    const skillHash = contentHash(new Map([["SKILL.md", Buffer.from(original)]]));
    const flow = savedSkillFlow(h.store, skillHash);
    const state = async () =>
      ((await h.call("flows.get", { flowId: flow.manifest.id })) as { summary: { state: string } }).summary
        .state;
    expect(await state()).toBe("confirmed");
    writeFileSync(file, `${original} changed`);
    expect(await state()).toBe("changed");
    expect(
      ((await h.call("flows.start", { flowId: flow.manifest.id, source: "flows" })) as { outcome: string })
        .outcome,
    ).toBe("needs_confirmation");
    expect(h.store.listRuns()).toEqual([]);
    writeFileSync(file, original);
    expect(await state()).toBe("confirmed");
    rmSync(file);
    expect(await state()).toBe("changed");
    symlinkSync("missing", file);
    expect(await state()).toBe("changed");
  } finally {
    await h.close();
  }
});

test("TC-SKL-06 a skill step pins its declared skill even with an empty uses list", async () => {
  const { pinsFor, changedPins } = await import("./pins.ts");
  const { FlowManifest } = await import("@flowdriven/sdk");
  const h = await createServiceHarness(dirname(tempPath()));
  try {
    const saved = savedSkillFlow(h.store, "sha256:first");
    const manifest = FlowManifest.parse({
      ...saved.manifest,
      steps: [
        {
          id: "work",
          do: "skill",
          skill: "timesheet-skill",
          instructions: "Work.",
          checks: [{ type: "contains", pattern: "done" }],
          uses: [],
        },
      ],
    });
    expect(pinsFor(manifest, () => "sha256:second")).toEqual({ "timesheet-skill": "sha256:second" });
    const confirmation = h.store.getConfirmation(saved.manifest.id);
    if (!confirmation) throw new Error("Missing confirmation");
    expect(changedPins(confirmation, manifest, () => "sha256:second")).toHaveLength(1);
  } finally {
    await h.close();
  }
});
