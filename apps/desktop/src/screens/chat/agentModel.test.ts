import type { Agent, Model } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { agentModelLabel } from "./agentModel";

const agents: Agent[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    maker: "Anthropic",
    state: "ready",
    accountLine: { key: "agent.ready" },
    risk: "gray",
    riskNote: { key: "agent.risk" },
    canSetUp: true,
    billing: "plan",
    defaultModel: "claude-sonnet-5-5",
    models: [
      { id: "claude-opus-5-5", name: "Opus 5.5", note: "mostCapable", isDefault: false },
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5", note: "fastCapable", isDefault: true },
    ],
    capability: { tier: "enforced", accountTools: true },
  },
  {
    id: "codex",
    name: "Codex",
    maker: "OpenAI",
    state: "ready",
    accountLine: { key: "agent.ready" },
    risk: "official",
    riskNote: { key: "agent.risk" },
    canSetUp: true,
    billing: "plan",
    defaultModel: "gpt-6.1-sol",
    models: [{ id: "gpt-6.1-sol", name: "GPT-6.1 Sol", note: "allRound", isDefault: true }],
    capability: { tier: "folder_limited", accountTools: false },
  },
];

test("formats agent and model display names from agents list", () => {
  expect(agentModelLabel("claude-code", "claude-opus-5-5", agents)).toBe("Claude Code · Opus 5.5");
  expect(agentModelLabel("codex", "gpt-6.1-sol", agents)).toBe("Codex · GPT-6.1 Sol");
});

test("prefers loaded models list or record when provided", () => {
  const loadedList: Model[] = [
    { id: "claude-opus-5-5", name: "Claude Opus 5.5 Custom", note: "mostCapable", isDefault: false },
  ];
  expect(agentModelLabel("claude-code", "claude-opus-5-5", agents, loadedList)).toBe(
    "Claude Code · Claude Opus 5.5 Custom",
  );
  expect(agentModelLabel("claude-code", "claude-opus-5-5", agents, { "claude-code": loadedList })).toBe(
    "Claude Code · Claude Opus 5.5 Custom",
  );
});

test("falls back to raw ids when model or agent is missing", () => {
  expect(agentModelLabel("claude-code", "claude-future-9", agents, [])).toBe("Claude Code · claude-future-9");
  expect(agentModelLabel("custom-agent", "custom-model", agents)).toBe("custom-agent · custom-model");
  expect(agentModelLabel("claude-code", undefined, agents)).toBe("Claude Code");
});
