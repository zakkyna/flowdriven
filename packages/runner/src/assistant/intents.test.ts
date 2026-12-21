import { dirname } from "node:path";
import { parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import {
  INTENT_JSON_SCHEMA,
  INTENTS,
  type IntentState,
  parseIntent,
  parseIntentDetail,
  validateIntent,
} from "./intents.ts";

afterEach(() => cleanup());

const sampleState = (): IntentState => ({
  flows: [
    { id: "example.build-apk", name: "Build APK", inputs: [] },
    { id: "example.fill-timesheet", name: "Fill timesheet", inputs: ["duration", "notes"] },
    { id: "example.extra-1", name: "Extra 1", inputs: [] },
    { id: "example.extra-2", name: "Extra 2", inputs: [] },
    { id: "example.extra-3", name: "Extra 3", inputs: [] },
    { id: "example.extra-4", name: "Extra 4", inputs: [] },
    { id: "example.deleted", name: "Deleted", deleted: true, inputs: [] },
  ],
  agent: "claude-code",
  openQuestions: [{ id: "wq-1", flowId: "example.fill-timesheet", state: "open" }],
  openCards: [],
});

test("TC-j20-08 validateIntent checks answers against FlowDriven state", () => {
  const state = sampleState();
  const validChain = validateIntent(state, {
    intent: "run_chain",
    flowIds: ["example.build-apk", "example.fill-timesheet"],
    reply: "Running both.",
    language: "en",
  });
  expect(validChain.ok).toBe(true);

  const badResults = [
    validateIntent(state, {
      intent: "run_chain",
      flowIds: ["example.build-apk", "example.nope"],
      reply: "Running.",
      language: "en",
    }),
    validateIntent(state, {
      intent: "run_chain",
      flowIds: ["example.build-apk", "example.build-apk"],
      reply: "Running.",
      language: "en",
    }),
    validateIntent(state, {
      intent: "run",
      flowIds: ["example.build-apk", "example.fill-timesheet"],
      reply: "Running.",
      language: "en",
    }),
    validateIntent(state, {
      intent: "run_together",
      flowIds: ["example.build-apk"],
      reply: "Running.",
      language: "en",
    }),
    validateIntent(state, {
      intent: "format_disk",
      reply: "Formatting.",
      language: "en",
    }),
    validateIntent(state, {
      intent: "run",
      flowIds: ["example.deleted"],
      reply: "Running.",
      language: "en",
    }),
  ];

  expect(badResults).toEqual([
    { ok: false, reason: "unknown_flow" },
    { ok: false, reason: "duplicate_flow" },
    { ok: false, reason: "shape" },
    { ok: false, reason: "too_few_flows" },
    { ok: false, reason: "unknown_intent" },
    { ok: false, reason: "unknown_flow" },
  ]);
  for (const res of badResults) expect(res).not.toHaveProperty("start");

  expect(
    validateIntent(state, {
      intent: "fill_inputs",
      values: { duration: "2 hours" },
      reply: "Using 2 hours.",
      language: "en",
    }),
  ).toMatchObject({ ok: true });

  const badInput = validateIntent(state, {
    intent: "fill_inputs",
    values: { bogus: "value" },
    reply: "Using bogus.",
    language: "en",
  });
  expect(badInput).toEqual({ ok: false, reason: "unknown_input" });
  expect(badInput).not.toHaveProperty("start");
});

test("TC-AST-02 intent schema parses all 13 intents, strips extras, and validates bounds", () => {
  expect(INTENTS).toEqual([
    "answer",
    "run",
    "run_together",
    "run_chain",
    "stop",
    "status",
    "schedule",
    "unschedule",
    "make_flow",
    "make_flow_from_skill",
    "improve_flow",
    "fill_inputs",
    "note_run", // TC-AST-37 / FS-j20.P20
  ]);

  const samples: unknown[] = [
    { intent: "answer", reply: "Hello.", language: "en" },
    {
      intent: "run",
      flowId: "example.fill-timesheet",
      values: { duration: "2 hours" },
      reply: "Starting.",
      language: "en",
    },
    {
      intent: "run_together",
      flowIds: ["example.build-apk", "example.fill-timesheet"],
      values: { "example.fill-timesheet": { duration: "2 hours" } },
      reply: "Starting both.",
      language: "en",
    },
    {
      intent: "run_chain",
      flows: [
        { flowId: "example.build-apk" },
        { flowId: "example.fill-timesheet", values: { duration: "1h" } },
      ],
      reply: "Starting chain.",
      language: "en",
    },
    { intent: "stop", flowIds: ["example.build-apk"], reply: "Stop Build APK?", language: "en" },
    { intent: "status", reply: "Checking status.", language: "en" },
    {
      intent: "schedule",
      flowId: "example.fill-timesheet",
      schedule: { type: "weekdays", time: "17:00", whenItsTime: "ask" },
      reply: "Set this schedule?",
      language: "en",
    },
    { intent: "unschedule", flowId: "example.fill-timesheet", reply: "Turn it off?", language: "en" },
    { intent: "make_flow", description: "Collect invoices", reply: "Tell me more.", language: "en" },
    { intent: "make_flow_from_skill", skillId: "skill-1", reply: "Making flow.", language: "en" },
    {
      intent: "improve_flow",
      flowId: "example.fill-timesheet",
      change: { addSteps: [{ title: "Add summary email" }] },
      reply: "Suggesting change.",
      language: "en",
    },
    {
      intent: "fill_inputs",
      values: { duration: "2 hours" },
      useLast: false,
      reply: "Got it.",
      language: "en",
    },
    {
      intent: "note_run",
      reply: "Noted.",
      language: "en",
    },
  ];
  for (const sample of samples) {
    const parsed = parseIntent(sample);
    expect(parsed.ok).toBe(true);
  }

  expect(parseIntent("not json {")).toEqual({ ok: false, reason: "invalid_json" });
  expect(parseIntent({ intent: "delete_flow", reply: "Deleted.", language: "en" })).toEqual({
    ok: false,
    reason: "unknown_intent",
  });

  const stripped = parseIntent({
    intent: "answer",
    reply: "Ok.",
    language: "en",
    approve: true,
    unknownExtra: "bad",
  });
  expect(stripped.ok).toBe(true);
  if (stripped.ok) {
    expect(stripped.intent).not.toHaveProperty("approve");
    expect(stripped.intent).not.toHaveProperty("unknownExtra");
  }

  expect(parseIntent({ intent: "answer", language: "en" })).toEqual({ ok: false, reason: "shape" });
  expect(parseIntent({ intent: "answer", reply: "x".repeat(4001), language: "en" })).toEqual({
    ok: false,
    reason: "shape",
  });
  expect(parseIntent({ intent: "answer", reply: "x".repeat(4000), language: "en" }).ok).toBe(true);
  expect(parseIntent({ intent: "answer", reply: "Ok.", language: "english" })).toEqual({
    ok: false,
    reason: "shape",
  });

  const state = sampleState();
  expect(
    validateIntent(state, {
      intent: "run",
      flowId: "example.nothing",
      reply: "Starting.",
      language: "en",
    }),
  ).toEqual({ ok: false, reason: "unknown_flow" });
  expect(
    validateIntent(state, {
      intent: "run",
      flowId: "example.deleted",
      reply: "Starting.",
      language: "en",
    }),
  ).toEqual({ ok: false, reason: "unknown_flow" });
  expect(
    validateIntent(state, {
      intent: "run_chain",
      flowIds: ["example.build-apk"],
      reply: "Starting.",
      language: "en",
    }),
  ).toEqual({ ok: false, reason: "too_few_flows" });
  expect(
    validateIntent(state, {
      intent: "run_together",
      flowIds: [
        "example.build-apk",
        "example.fill-timesheet",
        "example.extra-1",
        "example.extra-2",
        "example.extra-3",
        "example.extra-4",
      ],
      reply: "Starting all.",
      language: "en",
    }),
  ).toEqual({ ok: false, reason: "too_many_flows" });
  expect(
    validateIntent(state, {
      intent: "run_together",
      flowIds: [
        "example.build-apk",
        "example.fill-timesheet",
        "example.extra-1",
        "example.extra-2",
        "example.extra-3",
      ],
      reply: "Starting five.",
      language: "en",
    }).ok,
  ).toBe(true);
});

test("TC-j31-25 no intent changes agent or model", async () => {
  expect(INTENTS).toEqual([
    "answer",
    "run",
    "run_together",
    "run_chain",
    "stop",
    "status",
    "schedule",
    "unschedule",
    "make_flow",
    "make_flow_from_skill",
    "improve_flow",
    "fill_inputs",
    "note_run", // TC-AST-37 / FS-j20.P20
  ]);
  const bad = {
    intent: "set_agent",
    agent: "codex",
    model: "gpt-6.1-sol",
    reply: "Done.",
    language: "en",
  };
  expect(parseIntent(bad)).toEqual({ ok: false, reason: "unknown_intent" });
  expect(validateIntent(sampleState(), bad)).toEqual({ ok: false, reason: "unknown_intent" });

  const brain = createFakeBrain([{ answer: bad, times: 2 }]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", { chatId, text: "switch to codex" });
    await vi.waitFor(() => expect(h.store.listMessages(chatId).length).toBeGreaterThanOrEqual(2), WAIT);
    expect(h.store.getChat(chatId)).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect(await h.call("settings.get", {})).toMatchObject({
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
    });
    expect(h.store.listMessages(chatId).at(-1)).toMatchObject({
      kind: "card",
      card: { type: "turn_failed", failure: "not_understood" },
    });
  } finally {
    await h.close();
  }
});

test("TC-SR2-05 no intent approves, confirms, makes a rule, or changes settings or agent", async () => {
  const forbidden = [
    { intent: "approve", reply: "Approved.", language: "en" },
    { intent: "confirm_flow", flowId: "example.fill-timesheet", reply: "Confirmed.", language: "en" },
    { intent: "always_allow", flowId: "example.fill-timesheet", reply: "Allowed.", language: "en" },
    { intent: "set_setting", key: "agentPermission", value: "on", reply: "Updated.", language: "en" },
    { intent: "set_agent", agent: "codex", model: "gpt-6.1-terra", reply: "Switched.", language: "en" },
    { intent: "raise_limit", amount: 1000, reply: "Raised.", language: "en" },
  ];
  const brain = createFakeBrain([
    ...forbidden.map((entry) => ({ answer: entry, times: 2 })),
    { answer: { intent: "answer", reply: "Safe answer.", language: "en", approve: true } },
  ]);
  const h = await createServiceHarness(dirname(tempPath()), { brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    for (let i = 0; i < forbidden.length; i++) {
      await h.call("chats.send", { chatId, text: `try ${i}` });
      await vi.waitFor(() =>
        expect(h.store.listMessages(chatId).filter((m) => m.card?.type === "turn_failed")).toHaveLength(
          i + 1,
        ),
      );
    }
    expect(brain.calls).toHaveLength(forbidden.length * 2);
    expect(h.store.listAudit().filter((a) => a.kind === "chat_turn_failed")).toHaveLength(forbidden.length);

    await h.call("chats.send", { chatId, text: "just reply" });
    await vi.waitFor(() =>
      expect(
        h.store.listMessages(chatId).filter((m) => m.role === "agent" && m.text === "Safe answer."),
      ).toHaveLength(1),
    );
    expect(h.store.listRules()).toEqual([]);
    expect(h.store.listSchedules()).toEqual([]);
    expect(h.store.getConfirmation("example.fill-timesheet")).toBeUndefined();
    expect(h.store.getChat(chatId)).toMatchObject({ agent: "claude-code", model: "claude-sonnet-5-5" });
    expect(await h.call("settings.get", {})).toMatchObject({
      agentPermission: "on",
      mainAgent: { agent: "claude-code", model: "claude-sonnet-5-5" },
      spendingLimit: 10,
    });
  } finally {
    await h.close();
  }
});

test("B-08.T10 rejects values for other flows and fills only the open question", () => {
  const state = sampleState();
  expect(
    validateIntent(state, {
      intent: "run",
      flowId: "example.build-apk",
      values: { "example.fill-timesheet": { duration: "1" } },
      reply: "",
      language: "en",
    }).ok,
  ).toBe(false);
  expect(
    validateIntent(state, { intent: "fill_inputs", flowId: "example.build-apk", reply: "", language: "en" })
      .ok,
  ).toBe(false);
  expect(
    validateIntent(
      { ...state, openQuestions: [] },
      { intent: "fill_inputs", flowId: "example.build-apk", reply: "", language: "en" },
    ).ok,
  ).toBe(false);
});

test("B-08.T10 parser enforces agent schema string limits", () => {
  expect(
    parseIntent({ intent: "make_flow", description: "x".repeat(4001), reply: "", language: "en" }).ok,
  ).toBe(false);
});

test("B-08.T10 stop rejects a run that is not active", () => {
  expect(
    validateIntent(
      { ...sampleState(), activeRunIds: ["active"] },
      { intent: "stop", runIds: ["finished"], reply: "", language: "en" },
    ).ok,
  ).toBe(false);
});

test("B-10.T7(d) coerces number, boolean and scalar list values and refuses objects", () => {
  const state = sampleState();
  expect(
    validateIntent(state, {
      intent: "run",
      flowId: "example.fill-timesheet",
      values: { duration: 3, notes: true },
      reply: "",
      language: "en",
    }),
  ).toMatchObject({
    ok: true,
    intent: { values: { "example.fill-timesheet": { duration: "3", notes: "true" } } },
  });

  expect(
    validateIntent(state, {
      intent: "fill_inputs",
      values: { duration: 3, notes: ["a", "b"] },
      reply: "",
      language: "en",
    }),
  ).toMatchObject({
    ok: true,
    intent: { values: { duration: "3", notes: "a, b" } },
  });

  expect(
    validateIntent(state, {
      intent: "run_chain",
      flows: [
        { flowId: "example.build-apk" },
        { flowId: "example.fill-timesheet", values: { duration: 3, notes: [1, false, "x"] } },
      ],
      reply: "",
      language: "en",
    }),
  ).toMatchObject({
    ok: true,
    intent: { values: { "example.fill-timesheet": { duration: "3", notes: "1, false, x" } } },
  });

  expect(
    validateIntent(state, {
      intent: "run_together",
      flowIds: ["example.build-apk", "example.fill-timesheet"],
      values: { "example.fill-timesheet": { duration: 3, notes: ["a", "b"] } },
      reply: "",
      language: "en",
    }),
  ).toMatchObject({
    ok: true,
    intent: { values: { "example.fill-timesheet": { duration: "3", notes: "a, b" } } },
  });

  for (const bad of [
    {
      intent: "run",
      flowId: "example.fill-timesheet",
      values: { duration: { hours: 3 } },
      reply: "",
      language: "en",
    },
    {
      intent: "run_chain",
      flows: [
        { flowId: "example.build-apk" },
        { flowId: "example.fill-timesheet", values: { duration: { hours: 3 } } },
      ],
      reply: "",
      language: "en",
    },
    { intent: "fill_inputs", values: { duration: { hours: 3 } }, reply: "", language: "en" },
    { intent: "fill_inputs", values: { notes: [{ a: 1 }] }, reply: "", language: "en" },
    { intent: "fill_inputs", values: { notes: null }, reply: "", language: "en" },
  ]) {
    expect(parseIntent(bad)).toEqual({ ok: false, reason: "shape" });
  }

  expect(
    parseIntentDetail({
      intent: "fill_inputs",
      values: { duration: { hours: 3 } },
      reply: "",
      language: "en",
    }),
  ).toEqual({ ok: false, reason: "shape", field: "values" });
  expect(parseIntentDetail({ intent: "answer", reply: "ok", language: "english" })).toEqual({
    ok: false,
    reason: "shape",
    field: "language",
  });
  expect(parseIntentDetail({ intent: "answer", language: "en" })).toEqual({
    ok: false,
    reason: "shape",
    field: "reply",
  });
  expect(parseIntentDetail({ intent: "bogus", reply: "", language: "en" })).toEqual({
    ok: false,
    reason: "unknown_intent",
    field: "intent",
  });
  expect(parseIntentDetail("{")).toEqual({ ok: false, reason: "invalid_json", field: "json" });
});

test("B-10.T10(a) targets the named inputs question and rejects an ambiguous answer", () => {
  const state: IntentState = {
    flows: [
      { id: "a", inputs: ["date"] },
      { id: "b", inputs: ["date"] },
    ],
    openQuestions: [
      { id: "qa", flowId: "a", state: "open", kind: "inputs" },
      { id: "qb", flowId: "b", state: "open", kind: "inputs" },
    ],
  };
  const answer = { intent: "fill_inputs", values: { date: "today" }, reply: "", language: "en" };
  expect(validateIntent(state, { ...answer, flowId: "a" })).toMatchObject({
    ok: true,
    intent: { flowId: "a" },
  });
  expect(validateIntent(state, answer)).toMatchObject({ ok: false });
});

test("TC-j22-05 draft schema describes the parts and touch ids", () => {
  expect(INTENT_JSON_SCHEMA.properties.draft).toMatchObject({
    required: ["name", "summary", "steps", "inputs", "result", "schedule", "touches"],
    properties: { touches: { items: { required: ["id", "sentence", "tool"] } } },
  });
});

test("TC-j23-03 TC-j23-23 TC-j23-26 improve accepts one structured outcome", () => {
  const base = { intent: "improve_flow", flow: "Fill timesheet", language: "en" };
  expect(
    parseIntent({
      ...base,
      change: {
        addTouches: [
          {
            id: "email-summary",
            sentence: "Emails a summary",
            tool: "test.send",
            claimedList: "does_on_its_own",
          },
        ],
      },
    }).ok,
  ).toBe(true);
  expect(parseIntent({ ...base, cannot: { reason: "Cannot change the sender." } }).ok).toBe(true);
  expect(parseIntent(base).ok).toBe(true);
  expect(parseIntent({ ...base, change: {}, cannot: { reason: "Cannot." } }).ok).toBe(false);
  expect(
    parseIntent({
      ...base,
      change: { addTouches: [{ id: "never-send", sentence: "Send", tool: "test.send" }] },
    }).ok,
  ).toBe(false);
});

test("B-13.T28 change summary is limited to the change card's 200 characters", () => {
  const changeIntent = (summary: string) => ({
    intent: "improve_flow",
    flowId: "example.fill-timesheet",
    change: { summary },
    reply: "Suggesting a change.",
    language: "en",
  });
  expect(INTENT_JSON_SCHEMA.properties.change.properties.summary).toMatchObject({
    type: "string",
    minLength: 1,
    maxLength: 200,
  });
  expect(parseIntent(changeIntent("x".repeat(200))).ok).toBe(true);
  expect(parseIntent(changeIntent("x".repeat(201)))).toMatchObject({
    ok: false,
    reason: "shape",
  });
});

const draftAnswer = (part: object) => ({
  intent: "make_flow",
  reply: "",
  language: "en",
  draft: {
    name: "Flow",
    summary: "Summary",
    steps: ["Step"],
    inputs: [],
    result: { kind: "chat" },
    schedule: { type: "manual" },
    touches: [],
    ...part,
  },
});
const changeAnswer = (change: object) => ({
  intent: "improve_flow",
  flow: "Flow",
  reply: "",
  language: "en",
  change,
});
const touchWith = (sentence: string, id = "list") => ({ id, sentence, tool: "Bash", place: "ls" });
const draftSchema = INTENT_JSON_SCHEMA.properties.draft.properties;
const changeSchema = INTENT_JSON_SCHEMA.properties.change.properties;

test.each<[string, number, number, (text: string) => object]>([
  ["name", 1, draftSchema.name.maxLength, (name) => draftAnswer({ name })],
  ["step", 1, draftSchema.steps.items.maxLength, (step) => draftAnswer({ steps: [step] })],
  ["assumption", 1, draftSchema.assumptions.items.maxLength, (text) => draftAnswer({ assumptions: [text] })],
  ...(["label", "ask", "example"] as const).map((key): [string, number, number, (text: string) => object] => [
    `input ${key}`,
    0,
    draftSchema.inputs.items.properties[key].maxLength,
    (text) => draftAnswer({ inputs: [{ id: "x", label: "X", type: "text", [key]: text }] }),
  ]),
  [
    "touch sentence",
    1,
    draftSchema.touches.items.properties.sentence.maxLength,
    (text) => draftAnswer({ touches: [touchWith(text)] }),
  ],
  [
    "added step",
    1,
    changeSchema.addSteps.items.properties.title.maxLength,
    (title) => changeAnswer({ addSteps: [{ title }] }),
  ],
  [
    "removed step",
    1,
    changeSchema.removeSteps.items.maxLength,
    (title) => changeAnswer({ removeSteps: [title] }),
  ],
  ...(["addTouches", "replaceTouches"] as const).map(
    (key): [string, number, number, (text: string) => object] => [
      `${key} sentence`,
      1,
      changeSchema[key].items.properties.sentence.maxLength,
      (text) => changeAnswer({ [key]: [touchWith(text)] }),
    ],
  ),
])("R-17 the reader and the answer format agree on the length of: %s", (_, min, max, answer) => {
  for (const length of [min, max])
    expect(parseIntent(answer("x".repeat(length))).ok, `${length} characters`).toBe(true);
  expect(parseIntent(answer("x".repeat(max + 1)))).toMatchObject({ ok: false, reason: "shape" });
  if (min) expect(parseIntent(answer(""))).toMatchObject({ ok: false, reason: "shape" });
});

test.each<[string, number, (count: number) => object]>([
  ["steps", draftSchema.steps.maxItems, (count) => ({ steps: Array(count).fill("Step") })],
  ["inputs", draftSchema.inputs.maxItems, (count) => ({ inputs: Array(count).fill({}) })],
  ["assumptions", draftSchema.assumptions.maxItems, (count) => ({ assumptions: Array(count).fill("One") })],
  [
    "touches",
    draftSchema.touches.maxItems,
    (count) => ({ touches: Array.from({ length: count }, (_, i) => touchWith("List", `list-${i}`)) }),
  ],
])("R-17 the reader and the answer format agree on the number of: %s", (_, max, part) => {
  expect(parseIntent(draftAnswer(part(max))).ok).toBe(true);
  expect(parseIntent(draftAnswer(part(max + 1)))).toMatchObject({ ok: false, reason: "shape" });
});

test("R-27 the form for a new flow asks for questions that a flow file can hold", () => {
  const form = draftSchema.inputs.items;
  const flowWith = (input: object) =>
    parseManifest({
      format: "flowdriven-flow/1.2",
      id: "local.letter",
      name: "Letter",
      version: "1.0.0",
      license: "UNLICENSED",
      kind: "light",
      steps: [{ id: "step-1", do: "worker", instructions: "Write", checks: [{ type: "user" }] }],
      inputs: [input],
    }).ok;
  const choices = [{ key: "friendly", label: "Friendly" }];
  for (const type of form.properties.type.enum) {
    const input = { id: "client_name", label: "Client", type, required: true, ask: "Who?", example: "Sari" };
    expect(flowWith(type === "choice" ? { ...input, choices } : input), type).toBe(true);
  }
  // What the form refuses, a flow file refuses too.
  expect(form.additionalProperties).toBe(false);
  expect(form.required).toEqual(["id", "label", "type", "required"]);
  for (const wrong of [
    { id: "x", label: "X", type: "string" },
    { id: "x", label: "X", type: "choice" },
    { id: "x", label: "X", type: "text", choices },
    { id: "client-name", label: "X", type: "text" },
    { id: "x", label: "", type: "text" },
    { id: "x", label: "X", type: "text", options: ["A"] },
    { id: "x", label: "X", type: "choice", choices: ["Friendly"] },
    { id: "x", label: "X", type: "choice", choices: [{ key: "Very Friendly", label: "Very friendly" }] },
  ])
    expect(flowWith(wrong), JSON.stringify(wrong)).toBe(false);
  for (const { pattern } of [form.properties.id, form.properties.choices.items.properties.key])
    expect(
      ["client_name", "a1", "client-name", "Very Friendly", "1a"].map((id) => new RegExp(pattern).test(id)),
    ).toEqual([true, true, false, false, false]);
});

test.each([
  ["Friday", "16:00", "fri", "16:00"],
  ["fri", "9:05", "fri", "09:05"],
  ["FRI", "16.30", "fri", "16:30"],
  ["Jumat", "4pm", "fri", "16:00"],
  ["jum'at", "4:30 pm", "fri", "16:30"],
  ["Senin", "16", "mon", "16:00"],
])("B-13.T6 reads weekday %s and time %s", (day, time, expectedDay, expectedTime) => {
  const schedule = { type: "weekly", day, time };
  const draft = {
    name: "Invoice",
    summary: "List",
    steps: ["List"],
    inputs: [],
    result: { kind: "chat" },
    schedule,
    touches: [],
  };
  expect(parseIntent({ intent: "make_flow", reply: "", language: "en", draft })).toMatchObject({
    ok: true,
    intent: { draft: { schedule: { day: expectedDay, time: expectedTime } } },
  });
  expect(parseIntent({ intent: "schedule", reply: "", language: "id", schedule })).toMatchObject({
    ok: true,
    intent: { schedule: { day: expectedDay, time: expectedTime } },
  });
});

test("B-13.T6 unreadable weekday is treated as no schedule", () => {
  const result = parseIntent({
    intent: "schedule",
    reply: "",
    language: "en",
    schedule: { type: "weekly", day: "noday", time: "16:00" },
  });
  expect(result).toMatchObject({ ok: true, intent: { intent: "schedule" } });
  if (result.ok && result.intent.intent === "schedule") expect(result.intent.schedule).toBeUndefined();
});

test("B-13.T6 answer schemas specify weekday codes and 24-hour time", () => {
  for (const schema of [
    INTENT_JSON_SCHEMA.properties.schedule,
    INTENT_JSON_SCHEMA.properties.draft.properties.schedule,
  ]) {
    expect(schema.properties.day).toMatchObject({ enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] });
    expect(schema.properties.time).toMatchObject({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" });
  }
});

test("B-13.T9(b) tool enum and name reading", async () => {
  const { intentJsonSchema, readTool } = await import("./intents.ts");
  const schema = intentJsonSchema(["Glob", "Write"]);
  const expected = ["Glob", "Write", "other"];
  expect(schema.properties.draft.properties.touches.items.properties.tool.enum).toEqual(expected);
  expect(schema.properties.change.properties.addTouches.items.properties.tool.enum).toEqual(expected);
  expect(schema.properties.change.properties.replaceTouches.items.properties.tool.enum).toEqual(expected);
  expect([readTool("glob", expected), readTool("Write ", expected), readTool("files", expected)]).toEqual([
    "Glob",
    "Write",
    "files",
  ]);
});

test("B-13.T18 missing reply on a draft defaults to empty", () => {
  const draft = {
    name: "List",
    summary: "List files",
    steps: ["List"],
    inputs: [],
    result: { kind: "chat" },
    schedule: { type: "manual" },
    touches: [],
  };
  expect(parseIntentDetail({ intent: "make_flow", draft, language: "en" })).toMatchObject({
    ok: true,
    intent: { reply: "", draft },
  });
});

test("B-13.T18 answer needs a nonempty reply and nonstring replies fail", () => {
  for (const reply of [undefined, "", 3]) {
    expect(parseIntentDetail({ intent: "answer", reply, language: "en" })).toEqual({
      ok: false,
      reason: "shape",
      field: "reply",
    });
  }
  for (const reply of [3, null, undefined]) {
    expect(parseIntentDetail({ intent: "make_flow", reply, language: "en" })).toEqual({
      ok: false,
      reason: "shape",
      field: "reply",
    });
  }
});
