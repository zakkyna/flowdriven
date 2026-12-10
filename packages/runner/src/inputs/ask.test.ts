import { describe, expect, test } from "vitest";
import { fillTimesheetInputs } from "../test-helpers/fill-timesheet.ts";
import { buildAsk, buildForm } from "./ask.ts";
import { fillInputs } from "./fill.ts";
import { parseValue } from "./parse.ts";
import type { ParseInputDecl, RememberedInputRow, TypedValue } from "./types.ts";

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

test("B-10.T9(c) shown values round-trip through parseValue for every input type and durations use 45m, 2h, 3h 15m", () => {
  const decls: ParseInputDecl[] = [
    { id: "date", type: "date", label: "Date", required: true, remember: false },
    { id: "start", type: "time", label: "Start", required: false, remember: false },
    { id: "d45", type: "duration", label: "D45", required: true, remember: false },
    { id: "d120", type: "duration", label: "D120", required: true, remember: false },
    { id: "d195", type: "duration", label: "D195", required: true, remember: false },
    {
      id: "fractional_duration",
      type: "duration",
      label: "Fractional duration",
      required: true,
      remember: false,
    },
    { id: "num_int", type: "number", label: "Int", required: true, remember: false },
    { id: "num_frac", type: "number", label: "Frac", required: true, remember: false },
    { id: "num_neg", type: "number", label: "Neg", required: true, remember: false },
    { id: "num_tiny", type: "number", label: "Tiny", required: true, remember: false },
    { id: "num_neg_tiny", type: "number", label: "NegTiny", required: true, remember: false },
    { id: "bool_t", type: "bool", label: "BoolT", required: true, remember: false },
    { id: "bool_f", type: "bool", label: "BoolF", required: true, remember: false },
    {
      id: "choice",
      type: "choice",
      label: "Choice",
      required: true,
      remember: false,
      choices: [{ key: "feature_work", label: "Feature work" }],
    },
    { id: "text", type: "text", label: "Text", required: true, remember: false },
    { id: "longtext", type: "longtext", label: "Longtext", required: true, remember: false },
    { id: "url", type: "url", label: "URL", required: true, remember: false },
    { id: "file", type: "file", label: "File", required: true, remember: false },
    { id: "folder", type: "folder", label: "Folder", required: true, remember: false },
    { id: "list_plain", type: "list<text>", label: "ListPlain", required: true, remember: false },
    { id: "list_comma", type: "list<text>", label: "ListComma", required: true, remember: false },
    { id: "list_quote", type: "list<text>", label: "ListQuote", required: true, remember: false },
    { id: "secret", type: "secret_ref", label: "Secret", required: false, remember: false },
  ];
  const values: Record<string, TypedValue> = {
    date: { type: "date", value: "2026-11-19" },
    start: { type: "time", value: "09:30" },
    d45: { type: "duration", value: 45 },
    d120: { type: "duration", value: 120 },
    d195: { type: "duration", value: 195 },
    fractional_duration: { type: "duration", value: 90 },
    num_int: { type: "number", value: 42 },
    num_frac: { type: "number", value: 0.5 },
    num_neg: { type: "number", value: -3.25 },
    num_tiny: { type: "number", value: 1e-7 },
    num_neg_tiny: { type: "number", value: -1e-7 },
    bool_t: { type: "bool", value: true },
    bool_f: { type: "bool", value: false },
    choice: { type: "choice", value: "feature_work" },
    text: { type: "text", value: "Example Corp" },
    longtext: { type: "longtext", value: "line 1\nline 2" },
    url: { type: "url", value: "https://example.com/a?x=1" },
    file: { type: "file", value: "/home/example/report.pdf" },
    folder: { type: "folder", value: "/home/example/docs" },
    list_plain: { type: "list<text>", value: ["alpha", "beta"] },
    list_comma: { type: "list<text>", value: ["Acme, Inc.", "Beta"] },
    list_quote: { type: "list<text>", value: ['Say "hi", ok', "a, b"] },
    secret: { type: "secret_ref", value: "my-api-key" },
  };
  const ctx = { now: new Date("2026-11-19T10:00:00Z"), zone: "UTC" };
  const form = buildForm(
    { id: "example.all", name: "All", inputs: decls },
    { values, missing: [], invalid: [], dropped: [] },
    "q1",
  );
  const byId = Object.fromEntries(form.fields.map((f) => [f.inputId, f]));
  expect(byId.d45?.value).toBe("45m");
  expect(byId.d120?.value).toBe("2h");
  expect(byId.d195?.value).toBe("3h 15m");
  expect(byId.num_tiny?.value).toBe("0.0000001");
  expect(byId.num_neg_tiny?.value).toBe("-0.0000001");
  expect(byId.secret?.value).toBeUndefined();

  for (const decl of decls) {
    if (decl.type === "secret_ref") continue;
    const shown = byId[decl.id]?.value;
    expect(typeof shown).toBe("string");
    expect(parseValue(decl, shown, ctx)).toEqual({ ok: true, value: values[decl.id] });
  }

  const ask = buildAsk(
    {
      id: "example.all",
      name: "All",
      inputs: [...decls, { id: "missing", type: "text", label: "Missing", required: true, remember: false }],
    },
    { values, missing: ["missing"], invalid: [], dropped: [] },
    { questionId: "q1", canUseLast: false, remembered: [], given: values },
  );
  expect(ask.type).toBe("inputs_ask");
  if (ask.type !== "inputs_ask") throw new Error("Expected inputs_ask");
  expect(ask.known).toEqual(
    expect.arrayContaining([
      { label: "D45", text: "45m" },
      { label: "D120", text: "2h" },
      { label: "D195", text: "3h 15m" },
      { label: "Tiny", text: "0.0000001" },
    ]),
  );
});
