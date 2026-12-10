import { expect, test } from "vitest";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";
import { AGENT_CATALOG } from "./catalog.ts";

test("TC-j01-30 pins the real catalog install commands", () => {
  expect(AGENT_CATALOG.map(({ id }) => id)).toEqual(["claude-code", "codex"]);
  const expected = {
    "claude-code": { program: "npm", args: ["install", "-g", "@anthropic-ai/claude-code"] },
    codex: { program: "npm", args: ["install", "-g", "@openai/codex"] },
  };
  for (const agent of AGENT_CATALOG) {
    expect(agent.install).toEqual(expected[agent.id]);
    for (const arg of agent.install?.args ?? []) {
      expect(arg).not.toMatch(/[;&|`$<>\n\r\\'"(){}[\]*?!~]/);
      for (const refused of AGENT_PROFILES[agent.id].refusedValues) {
        expect(arg).not.toContain(refused);
      }
    }
  }
});

test("Claude Code's model ids are full names, the ones its --model flag takes", () => {
  const claude = AGENT_CATALOG.find(({ id }) => id === "claude-code");
  const ids = Object.values(claude?.models ?? {}).flatMap((list) => list.map(({ id }) => id));
  expect(ids).not.toEqual([]);
  for (const id of ids) expect(id).toMatch(/^claude-(opus|sonnet|haiku)-[0-9]+-[0-9]+$/);
});

test("B-24.T7 catalog identifies agents that report cost", () => {
  expect(AGENT_CATALOG.map(({ id, reportsCost }) => [id, reportsCost])).toEqual([
    ["claude-code", true],
    ["codex", false],
  ]);
});
