import type { AuditRecord } from "@flowdriven/contracts";
import { buildStoryV2, STORY_V2_NOW } from "./story-v2";

export type Scenario = "story-v2" | "empty" | "first_launch";
export const FIXTURE_NOW = STORY_V2_NOW;
export function buildState(scenario: Scenario = "story-v2") {
  const story = buildStoryV2();
  if (scenario === "empty" || scenario === "first_launch") {
    story.flows = [];
    story.chats = [];
    story.runs = [];
    story.runSummaries = [];
    story.decisions = [];
    story.rules = [];
  }
  if (scenario === "first_launch") {
    story.settings.agentPermission = "unset";
    story.settings.mainAgent = null;
    story.settings.language = "en";
    story.agents = story.agents.map((agent) => ({
      ...agent,
      state: "not_installed",
      installCommand:
        agent.id === "claude-code"
          ? "npm install -g @anthropic-ai/claude-code"
          : "npm install -g @openai/codex",
    }));
  }
  return {
    ...story,
    readiness: {} as Record<string, import("@flowdriven/contracts").ReadinessReport>,
    decisions: structuredClone(story.decisions),
    rules: structuredClone(story.rules),
    audit: [] as AuditRecord[],
    decisionTouches: { "decision-1": { id: "log-hours", sentence: "Log hours" } } as Record<
      string,
      { id: string; sentence: string }
    >,
    counters: { chat: 0, message: 0, run: 0, start: 0, question: 0 },
    triggerSwitches: {} as Record<string, { hash: string }>,
    resumeBlockers: Object.fromEntries(
      story.runs
        .filter((run) => run.state === "blocked" || run.state === "needs_login")
        .map((run) => [run.id, true]),
    ) as Record<string, boolean>,
  };
}
export type { FixtureState, FlowRecord } from "./v1/state";
export type FixtureStateV2 = ReturnType<typeof buildState>;
