import { FlowManifest } from "@flowdriven/sdk";
import { expect, test } from "vitest";
import { demoFlow } from "../demo/demo-flow.ts";
import { canRun } from "./capability.ts";

const limited = { tier: "folder_limited", accountTools: false } as const;
const enforced = { tier: "enforced", accountTools: true } as const;
const label = { tier: "label_only", accountTools: false } as const;
const write = {
  id: "write",
  sentence: "Write output",
  effect: "local_write",
  rule: "asks_first",
  covers: ["Write"],
  place: { kind: "folder", value: "out", label: "out" },
};
const flow = FlowManifest.parse({
  ...demoFlow().manifest,
  format: "flowdriven-flow/1.2",
  requirements: [{ id: "out", type: "path" }],
  touches: [write],
});

test("B-22.T9(a) requires active rules for writes and commands and rejects outside text", () => {
  expect(canRun(limited, flow, [], false).ok).toBe(false);
  expect(canRun(limited, flow, ["write"], false).ok).toBe(true);
  expect(canRun(limited, flow, [], true).ok).toBe(false);
  const command = FlowManifest.parse({
    ...flow,
    touches: [
      {
        ...write,
        effect: "run_command",
        place: { kind: "command", value: "ls", label: "ls" },
        covers: ["ls"],
      },
    ],
  });
  expect(canRun(limited, command, [], false).ok).toBe(false);
  const read = FlowManifest.parse({ ...flow, touches: [{ ...write, effect: "read", covers: ["Glob"] }] });
  expect(canRun(limited, read, [], true).ok).toBe(false);
  expect(canRun(enforced, flow, [], true).ok).toBe(true);
  expect(canRun(label, flow, ["write"], false).ok).toBe(false);
});

test("B-22.T9(a) active and revoked rules and draft choices determine standalone touches", async () => {
  const { activeTouches, draftTouches } = await import("./capability.ts");
  const { buildRules } = await import("../test-helpers/decision-rows.ts");
  const rules = buildRules();
  expect(activeTouches(rules, "example.build-apk")).toContain("write-build");
  expect(
    activeTouches(
      rules.map((rule) => ({ ...rule, state: "revoked" as const })),
      "example.build-apk",
    ),
  ).toEqual([]);
  expect(activeTouches(rules, "another.flow")).toEqual([]);
  expect(draftTouches(flow)).toEqual([]);
  const alone = FlowManifest.parse({ ...flow, touches: [{ ...write, rule: "runs_alone" }] });
  expect(draftTouches(alone)).toEqual(["write"]);
  expect(canRun(limited, alone, draftTouches(alone), false).ok).toBe(true);
});

test("B-22.T9(a) start checks outside input and trigger references in every leaf", async () => {
  const { outsideAtStart } = await import("./capability.ts");
  const input = FlowManifest.parse({
    ...flow,
    touches: [],
    steps: [{ id: "work", do: "worker", instructions: "Use ${inputs.note}", checks: [] }],
  });
  expect(outsideAtStart(input, ["note"])).toBe(true);
  expect(outsideAtStart(input, ["other"])).toBe(false);
  const triggered = FlowManifest.parse({
    ...input,
    steps: [{ id: "work", do: "worker", instructions: "Use ${trigger.payload}", checks: [] }],
  });
  expect(outsideAtStart(triggered, [], { kind: "webhook" })).toBe(true);
  expect(outsideAtStart(triggered, [], { kind: "manual" })).toBe(false);
});

test("R-29 outsideAtStart marks steps told all outside answers", async () => {
  const { outsideAtStart } = await import("./capability.ts");
  const manifest = FlowManifest.parse({
    ...flow,
    touches: [],
    inputs: [{ id: "client", label: "Client", type: "text", required: true }],
    steps: [{ id: "work", do: "worker", instructions: "Write a letter", checks: [] }],
  });
  expect(outsideAtStart(manifest, ["client"])).toBe(true);
});

test.each([
  ["a removed write", [], [], false],
  ["a moved write", [{ ...write, place: { ...write.place, value: "new" } }], ["write"], false],
  ["a ruled write", [write], ["write"], true],
])("B-22.T32(b) checks writable requirements for %s", (_name, touches, rules, expected) => {
  const manifest = FlowManifest.parse({
    ...flow,
    requirements: [
      { id: "out", type: "path", ref: "out", access: "read_write" },
      { id: "new", type: "path", ref: "out-new", access: "read" },
    ],
    touches,
  });
  expect(canRun(limited, manifest, rules).ok).toBe(expected);
});

test("B-22.T32(b) a ruled parent covers its writable descendant", () => {
  const manifest = FlowManifest.parse({
    ...flow,
    requirements: [
      { id: "out", type: "path", ref: "out", access: "read_write" },
      { id: "new", type: "path", ref: "out/nested", access: "read_write" },
    ],
  });
  expect(canRun(limited, manifest, ["write"]).ok).toBe(true);
});
