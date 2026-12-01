import { describe, expect, test } from "vitest";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { buildAsk, buildForm } from "./ask.ts";
import { fillInputs } from "./fill.ts";
import type { RememberedInputRow } from "./types.ts";

const remembered: RememberedInputRow[] = [
  { inputId: "customer", value: { type: "text", value: "Example Corp" }, outside: false },
  { inputId: "project", value: { type: "text", value: "Project Example" }, outside: false },
  { inputId: "activity", value: { type: "choice", value: "feature_work" }, outside: false },
];

describe("TC-INP-18 One short question", () => {
  test("builds the complete card in declaration order", () => {
    const result = fillInputs(fillTimesheetInputs, {
      remembered,
      ctx: { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" },
    });
    expect(
      buildAsk(
        { id: "example.fill-timesheet", name: "Fill timesheet", inputs: fillTimesheetInputs },
        result,
        { questionId: "q1", canUseLast: true, remembered },
      ),
    ).toEqual({
      type: "inputs_ask",
      state: "open",
      flowId: "example.fill-timesheet",
      name: "Fill timesheet",
      questionId: "q1",
      missing: [
        {
          inputId: "duration",
          label: "Duration",
          type: "duration",
          ask: "How long did you work?",
          example: "2 hours",
        },
        {
          inputId: "did",
          label: "What you did",
          type: "longtext",
          ask: "What did you work on?",
          example: "built the login page",
        },
      ],
      known: [
        { label: "Customer", text: "Example Corp" },
        { label: "Project", text: "Project Example" },
        { label: "Activity", text: "Feature work" },
      ],
      lastTime: { key: "inputs.lastTime", params: { values: "Example Corp, Project Example, Feature work" } },
      canUseLast: true,
    });
  });
});

test("TC-INP-20 a file input opens a form", () => {
  const file = [
    { id: "report", type: "file", label: "Invoice file", required: true, remember: false },
  ] as const;
  const result = fillInputs(file, { ctx: { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" } });
  expect(
    buildAsk({ id: "example.file-report", name: "File report", inputs: file }, result, {
      questionId: "q2",
      canUseLast: false,
      remembered: [],
    }),
  ).toMatchObject({ type: "form", fields: [expect.objectContaining({ inputId: "report", type: "file" })] });
});

test("TC-INP-18 defaults are not described as remembered answers", () => {
  const input = [
    { id: "customer", type: "text", label: "Customer", required: false, remember: true, default: "Default" },
    { id: "did", type: "text", label: "What you did", required: true, remember: false },
  ] as const;
  const rows = [{ inputId: "customer", value: { type: "text" as const, value: " " }, outside: false }];
  const result = fillInputs(input, {
    remembered: rows,
    ctx: { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" },
  });
  expect(
    buildAsk({ id: "flow", name: "Flow", inputs: input }, result, {
      questionId: "q1",
      canUseLast: false,
      remembered: rows,
    }),
  ).toMatchObject({ known: [] });
  expect(
    buildAsk({ id: "flow", name: "Flow", inputs: input }, result, {
      questionId: "q1",
      canUseLast: false,
      remembered: rows,
    }),
  ).not.toHaveProperty("lastTime");
});

test("TC-INP-18 remembered text over 400 characters remains a valid question card", async () => {
  const { CardView } = await import("@flowdriven/contracts");
  const inputs = [
    { id: "customer", type: "text", label: "Customer", required: false, remember: true },
    { id: "did", type: "text", label: "What you did", required: true, remember: false },
  ] as const;
  const remembered = [
    { inputId: "customer", value: { type: "text" as const, value: "x".repeat(401) }, outside: false },
  ];
  const result = fillInputs(inputs, {
    remembered,
    ctx: { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" },
  });
  const card = buildAsk({ id: "flow", name: "Flow", inputs }, result, {
    questionId: "q1",
    canUseLast: false,
    remembered,
  });
  expect(CardView.safeParse({ ...card, lastTime: undefined }).success).toBe(true);
  expect(CardView.safeParse(card).success).toBe(true);
  if (card.type !== "inputs_ask") throw new Error("Expected an inputs question");
  expect(card.known).toEqual([{ label: "Customer", text: "x".repeat(401) }]);
  expect(card.lastTime?.params.values).toBe(`${"x".repeat(79)}…`);
});

test("TC-INP-21 form fields retain declarations and known values", () => {
  const result = fillInputs(fillTimesheetInputs, {
    remembered,
    ctx: { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" },
  });
  const form = buildForm(
    { id: "example.fill-timesheet", name: "Fill timesheet", inputs: fillTimesheetInputs },
    result,
    "q1",
  );
  expect(form.fields.map((field) => field.type)).toEqual([
    "date",
    "time",
    "duration",
    "text",
    "text",
    "choice",
    "longtext",
  ]);
  expect(form.fields).toHaveLength(7);
  expect(form.fields[1]).toMatchObject({ inputId: "start", required: false });
  expect(form.fields[2]).toMatchObject({ inputId: "duration", required: true, example: "2 hours" });
  expect(form.fields[3]).toMatchObject({ value: "Example Corp" });
  expect(form.fields[5]?.choices).toHaveLength(3);
  expect(form.fields[6]).toMatchObject({ inputId: "did", required: true });
});
