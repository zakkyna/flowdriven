import {
  ActivitySummary,
  Agent,
  Approval,
  CardView,
  ChatSummary,
  ChatView,
  FlowDetail,
  FlowManifest,
  FlowSummary,
  MessageView,
  RunDetail,
  RunSummary,
  SearchResult,
  Settings,
  Skill,
  StandingRuleView,
} from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { buildStoryV2, STORY_V2_NOW } from "./index.ts";

test("B-01.T26 sample draft and change cards mark the checked step", () => {
  const cards = buildStoryV2().chats.flatMap((chat) =>
    chat.messages.flatMap((message) =>
      message.card && (message.card.type === "draft" || message.card.type === "change") ? [message.card] : [],
    ),
  );
  expect(cards.map((card) => card.type).sort()).toEqual(["change", "draft"]);
  for (const card of cards) {
    expect(CardView.parse(card)).toEqual(card);
    expect(card.draft.steps.at(-1)).toMatchObject({ checkedByYou: true });
    expect(card.draft.steps.slice(0, -1).every((step) => !("checkedByYou" in step))).toBe(true);
  }
});

test("TC-CON-33: every chat-first sample record validates against contract 2", () => {
  const story = buildStoryV2();
  expect(STORY_V2_NOW).toBe("2026-11-20T03:00:00.000Z");
  expect(story.flows.map((flow) => flow.summary.id)).toEqual([
    "example.build-apk",
    "example.fill-timesheet",
    "example.weekly-supplier-report",
    "example.email-triage",
    "example.job-review",
  ]);
  for (const flow of story.flows) {
    FlowDetail.parse(flow);
    FlowSummary.parse(flow.summary);
    FlowManifest.parse(flow.manifest);
  }
  for (const chat of story.chats) {
    ChatView.parse(chat);
    ChatSummary.parse(chat.chat);
    for (const message of chat.messages) {
      MessageView.parse(message);
      if (message.card) CardView.parse(message.card);
    }
  }
  for (const run of story.runs) RunDetail.parse(run);
  for (const run of story.runSummaries) RunSummary.parse(run);
  for (const decision of story.decisions) Approval.parse(decision);
  for (const rule of story.rules) StandingRuleView.parse(rule);
  ActivitySummary.parse(story.activity);
  for (const agent of story.agents) Agent.parse(agent);
  Settings.parse(story.settings);
  for (const skill of story.skills) Skill.parse(skill);
  for (const result of story.searchResults) SearchResult.parse(result);
  expect(story.chats.map((chat) => chat.chat.id)).toContain("c1");
  expect(story.decisions.some((decision) => decision.state === "pending")).toBe(true);
  expect(story.runs.map((run) => run.state)).toEqual([
    "waiting_approval",
    "running",
    "done",
    "needs_login",
    "failed",
    "blocked",
    "interrupted",
    "stopped",
  ]);
  expect(buildStoryV2()).toEqual(story);
  const first = story.flows[0];
  if (!first) throw new Error("Missing sample flow");
  first.summary.name = "Changed";
  expect(buildStoryV2().flows[0]?.summary.name).not.toBe("Changed");
});

test("B-01.T23 timesheet questions are in the sample data", () => {
  const flow = buildStoryV2().flows.find((item) => item.summary.id === "example.fill-timesheet");
  expect(flow?.inputs.filter((input) => input.ask).map(({ id, ask }) => ({ id, ask }))).toEqual([
    { id: "duration", ask: "How long did you work?" },
    { id: "did", ask: "What did you work on?" },
  ]);
});

test("B-15.T4 story skills cover origins and usage", () => {
  const skills = buildStoryV2().skills;
  expect(skills.map(({ id, origin, usedBy, lastUsedAt }) => ({ id, origin, usedBy, lastUsedAt }))).toEqual([
    {
      id: "timesheet-skill",
      origin: "agent",
      usedBy: [{ flowId: "example.fill-timesheet", name: "Fill timesheet" }],
      lastUsedAt: "2026-11-18T12:00:00.000Z",
    },
    {
      id: "weekly-report-writer",
      origin: "flowdriven",
      usedBy: [{ flowId: "example.weekly-supplier-report", name: "Weekly supplier report" }],
      lastUsedAt: "2026-11-17T12:00:00.000Z",
    },
    {
      id: "spreadsheet-helper",
      origin: "library",
      usedBy: [{ flowId: "example.email-triage", name: "Email triage" }],
      lastUsedAt: "2026-11-01T12:00:00.000Z",
    },
  ]);
});
