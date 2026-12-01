import { describe, expect, test } from "vitest";
import { buildQuestion } from "./inputsAsk";

const card = {
  type: "inputs_ask" as const,
  state: "open" as const,
  flowId: "example.fill-timesheet",
  name: "Fill timesheet",
  questionId: "q1",
  canUseLast: true,
  missing: [
    {
      inputId: "duration",
      label: "Duration",
      type: "duration" as const,
      ask: "How long did you work?",
      example: "2 hours",
    },
    {
      inputId: "did",
      label: "What you did",
      type: "longtext" as const,
      ask: "What did you work on?",
      example: "built the login page",
    },
  ],
  known: [
    { label: "Project", text: "Project Example (Example Corp)" },
    { label: "Activity", text: "Feature work" },
  ],
  lastTime: {
    key: "inputs.lastTime" as const,
    params: { values: "Project Example (Example Corp), Feature work" },
  },
};

describe("TC-j27-03 One short question", () => {
  test("draws the question, example and chips, and skips empty missing", () => {
    expect(buildQuestion(card, "en")).toEqual({
      text: "Fill timesheet: How long did you work, and what did you work on? For example: 2 hours, built the login page. Like last time, I'll use Project Example (Example Corp), Feature work.",
      chips: [{ action: "suggestion", text: "2 hours, built the login page" }, { action: "use_form" }],
    });
    expect(buildQuestion({ ...card, missing: [] }, "en")).toBeUndefined();
  });
});

test("TC-j27-11 a missing choice has one chip per declared choice", () => {
  const choice = {
    inputId: "activity",
    label: "Activity",
    type: "choice" as const,
    choices: [
      { key: "meeting", label: "Meeting" },
      { key: "bug_fix", label: "Bug fix" },
      { key: "feature_work", label: "Feature work" },
    ],
  };
  expect(buildQuestion({ ...card, missing: [choice], lastTime: undefined }, "en")?.chips).toEqual([
    { action: "suggestion", text: "Meeting" },
    { action: "suggestion", text: "Bug fix" },
    { action: "suggestion", text: "Feature work" },
    { action: "use_form" },
  ]);
});

test("TC-j27-10 and TC-j27-13 render parser problems", () => {
  const cases = [
    [
      { inputId: "date", label: "Date", type: "date" as const, problem: "unreadable" as const },
      "Which date?",
    ],
    [
      { inputId: "duration", label: "Duration", type: "duration" as const, problem: "zero" as const },
      "How long? Zero hours can't be logged.",
    ],
    [
      { inputId: "duration", label: "Duration", type: "duration" as const, problem: "too_long" as const },
      "That's more than a working day. How long did you work?",
    ],
    [
      {
        inputId: "duration",
        label: "Duration",
        type: "duration" as const,
        problem: "unreadable" as const,
        example: "2 hours",
      },
      "Tell me how long you worked, for example 2 hours.",
    ],
    [
      {
        inputId: "did",
        label: "What you did",
        type: "longtext" as const,
        problem: "hidden_characters" as const,
      },
      "That text has characters FlowDriven cannot show. Please type it again.",
    ],
  ] as const;
  for (const [item, sentence] of cases)
    expect(buildQuestion({ ...card, missing: [item], lastTime: undefined }, "en")?.text).toContain(sentence);
});

test("TC-j27-12 one-sided number limits and missing duration examples", () => {
  const missing = {
    inputId: "count",
    label: "Count",
    type: "number" as const,
    problem: "out_of_range" as const,
  };
  expect(
    buildQuestion({ ...card, missing: [{ ...missing, params: { min: 1 } }], lastTime: undefined }, "en")
      ?.text,
  ).toContain("Enter a number of at least 1.");
  expect(
    buildQuestion({ ...card, missing: [{ ...missing, params: { max: 30 } }], lastTime: undefined }, "en")
      ?.text,
  ).toContain("Enter a number no more than 30.");
  const duration = {
    inputId: "duration",
    label: "Duration",
    type: "duration" as const,
    ask: "How long did it take?",
    problem: "unreadable" as const,
  };
  const question = buildQuestion({ ...card, missing: [duration], lastTime: undefined }, "en");
  expect(question?.text).toBe("Fill timesheet: How long did it take?");
  expect(question?.chips).toEqual([{ action: "use_form" }]);
});

test("TC-j27-03 long examples keep the sentence and omit the suggestion chip", () => {
  const examples = card.missing.map((item) => ({ ...item, example: "x".repeat(120) }));
  const question = buildQuestion({ ...card, missing: examples }, "en");
  expect(question?.text).toContain(`For example: ${"x".repeat(120)}, ${"x".repeat(120)}.`);
  expect(question?.chips).toEqual([{ action: "use_form" }]);
});
