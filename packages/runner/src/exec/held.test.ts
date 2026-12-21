import { expect, test } from "vitest";
import { callGrant, digestCall } from "../connectors/grants.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { ApprovalRow } from "../storage.ts";
import { approvedCallsOf, heldPayload, madeCallsOf, ranBefore } from "./held.ts";

const write = (id: string, value: string, changes: Partial<ApprovalRow> = {}): ApprovalRow => ({
  id,
  kind: "risky_action",
  runId: "r",
  stepId: "s",
  itemKey: "i",
  summary: "Write",
  payload: "Write",
  approves: [callGrant("Write", "Write", digestCall("Write", { value }))],
  onExpiry: "fail",
  createdAt: "now",
  expiresAt: "later",
  state: "approved",
  grantTool: "Write",
  call: { tool: "Write", input: { value } },
  ...changes,
});
async function approvals(rows: { row: ApprovalRow; used?: boolean }[]) {
  const store = await openSqliteStore(":memory:");
  for (const { row, used } of rows) {
    const key = {
      runId: row.runId,
      stepId: row.stepId ?? "",
      itemKey: row.itemKey,
      tool: "Write",
      digest: digestCall("Write", row.call?.input ?? null),
      kind: "approve" as const,
      createdAt: "now",
      approvalId: row.id,
    };
    store.createApproval(row);
    store.putCallGrant(key);
    if (used) store.useGrant(key, "later");
  }
  return store;
}
const first = { tool: "Write", input: { value: "first" } };
const second = { tool: "Write", input: { value: "second" } };

test("R-9 an approval that waits is approved, one that was used is made", async () => {
  const store = await approvals([{ row: write("1", "first"), used: true }, { row: write("2", "second") }]);
  expect(madeCallsOf(store, "r", "s", "i")).toEqual([first]);
  expect(approvedCallsOf(store, "r", "s", "i")).toEqual([second]);
  store.close();
});

test("R-9 a call approved again after it ran is listed once, as approved only", async () => {
  const store = await approvals([{ row: write("1", "first"), used: true }, { row: write("2", "first") }]);
  expect(approvedCallsOf(store, "r", "s", "i")).toEqual([first]);
  expect(madeCallsOf(store, "r", "s", "i")).toEqual([]);
  store.useGrant(
    {
      runId: "r",
      stepId: "s",
      itemKey: "i",
      tool: "Write",
      digest: digestCall("Write", first.input),
      kind: "approve",
      createdAt: "",
    },
    "later",
  );
  expect(approvedCallsOf(store, "r", "s", "i")).toEqual([]);
  expect(madeCallsOf(store, "r", "s", "i")).toEqual([first]);
  store.close();
});

test("R-9 another run, step or item, and an older row with another grant key, are not listed", async () => {
  const store = await approvals([
    { row: write("1", "first", { runId: "other" }), used: true },
    { row: write("2", "first", { stepId: "other" }), used: true },
    { row: write("3", "first", { itemKey: "other" }), used: true },
    { row: write("4", "second", { grantTool: undefined }), used: true },
  ]);
  expect(madeCallsOf(store, "r", "s", "i")).toEqual([]);
  expect(approvedCallsOf(store, "r", "s", "i")).toEqual([]);
  expect(madeCallsOf(store, "r", "s", "other")).toEqual([first]);
  store.close();
});
const asks = (value: string, changes: Partial<ApprovalRow> = {}) => {
  const row = write("next", value, changes);
  return { runId: "r", stepId: row.stepId, itemKey: row.itemKey, grant: row.approves[0] ?? "" };
};
const edited = {
  state: "approved_edited",
  editedDigest: digestCall("Write", { value: "my words" }),
} as const;
test.each([
  ["the same call", write("1", "first"), "first", asks("first"), true],
  ["the same call that still waits", write("1", "first"), undefined, asks("first"), false],
  ["another text", write("1", "first"), "first", asks("second"), false],
  ["another item", write("1", "first"), "first", asks("first", { itemKey: "other" }), false],
  ["another step", write("1", "first"), "first", asks("first", { stepId: "other" }), false],
  ["the text the person changed then", write("1", "first", edited), "my words", asks("first"), true],
  ["the person's own text", write("1", "first", edited), "my words", asks("my words"), true],
  ["a later try that failed", write("1", "first", { alreadyRan: true }), undefined, asks("first"), true],
  [
    "a later try of another item",
    write("1", "first", { alreadyRan: true }),
    undefined,
    asks("first", { itemKey: "other" }),
    false,
  ],
])("R-24 %s", async (_label, row, ran, next, expected) => {
  const store = await openSqliteStore(":memory:");
  store.createApproval(row);
  if (ran) {
    const key = {
      runId: "r",
      stepId: "s",
      itemKey: "i",
      tool: "Write",
      digest: digestCall("Write", { value: ran }),
      kind: "approve" as const,
      createdAt: "now",
      approvalId: row.id,
    };
    store.putCallGrant(key);
    store.useGrant(key, "later");
    expect(ranBefore(store, next)).toBe(expected);
    store.noteGrantResult(key, "ok");
    expect(ranBefore(store, next)).toBe(expected);
  } else expect(ranBefore(store, next)).toBe(expected);
  store.close();
});
test("R-24 a call that is known to have failed did not run", async () => {
  const store = await approvals([{ row: write("1", "first"), used: true }]);
  const key = {
    runId: "r",
    stepId: "s",
    itemKey: "i",
    tool: "Write",
    kind: "approve" as const,
    createdAt: "",
  };
  store.noteGrantResult({ ...key, digest: digestCall("Write", first.input) }, "failed");
  expect(ranBefore(store, asks("first"))).toBe(false);
  store.close();
});

test("TC-SR1-12 shows a non-ASCII domain in ASCII", () => {
  const address = `sam@b${String.fromCodePoint(0xfc)}cher.example.test`;
  expect(heldPayload({ to: [address] })).toContain("sam@xn--bcher-kva.example.test");
});

test("TC-SR1-12 the held place uses sorted lower-case ASCII recipients", async () => {
  const { decide } = await import("../claude/decide.ts");
  const name = "mcp__claude_ai_Gmail__send_message";
  const address = `Sam@B${String.fromCodePoint(0xfc)}cher.example.test`;
  const policy = {
    tools: [name],
    folders: [],
    cwd: "/tmp",
    addDirs: [],
    schema: false,
    sessionId: "s",
    declaredTools: [{ tool: name, cover: "gmail.send_message" }],
    touches: [
      {
        touchId: "send",
        effect: "send" as const,
        matcher: "exact" as const,
        fixedPlace: false,
        list: "asks_first" as const,
        covers: ["gmail.send_message"],
      },
    ],
  };
  const call = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    tool_use_id: "id",
    tool_name: name,
    tool_input: { to: [address], cc: "z@example.test", bcc: ["a@example.test"] },
  };
  expect(decide(policy, call)).toMatchObject({
    outcome: "hold",
    held: {
      place: { kind: "address", value: "a@example.test, sam@xn--bcher-kva.example.test, z@example.test" },
    },
  });
  expect(decide(policy, { ...call, tool_input: {} })).toMatchObject({
    outcome: "hold",
    held: { fixedPlace: false },
  });
});

for (const tool of ["mcp__claude_ai_Gmail__send_message", "mcp__gmail__reply"]) {
  for (const field of ["to", "cc", "bcc"] as const) {
    test(`TC-SR1-12 ${tool} displays ASCII for ${field}`, () => {
      const address = `sam@b${String.fromCodePoint(0xfc)}cher.example.test`;
      const homograph = `sam@${String.fromCodePoint(0x430)}pple.example.test`;
      const input = {
        to: ["sam@example.test"],
        subject: "Hello",
        body: "Hello",
        [field]: [address, homograph, "sam@example.test"],
      };
      expect(heldPayload(input, tool)).toMatchObject({
        [field]: [
          `${address} (sam@xn--bcher-kva.example.test)`,
          `${homograph} (sam@xn--pple-43d.example.test)`,
          "sam@example.test",
        ],
      });
    });
  }
}

test("TC-SR1-12 shows ASCII for a named recipient", () => {
  const address = `sam@b${String.fromCodePoint(0xfc)}cher.example.test`;
  expect(
    heldPayload({ to: [`Sam <${address}>`], subject: "Hi", body: "Hi" }, "mcp__gmail__reply"),
  ).toMatchObject({ to: [`Sam <${address}> (sam@xn--bcher-kva.example.test)`] });
});

test("TC-SR1-12 splits recipients and shows each ASCII form", () => {
  const address = `b@b${String.fromCodePoint(0xfc)}cher.example.test`;
  expect(
    heldPayload({ to: [`a@x.test, ${address}`], subject: "Hi", body: "Hi" }, "mcp__gmail__reply"),
  ).toMatchObject({ to: ["a@x.test", `${address} (b@xn--bcher-kva.example.test)`] });
});

test("TC-SR1-12 trims a recipient before domain conversion", () => {
  const address = `sam@b${String.fromCodePoint(0xfc)}cher.example.test`;
  expect(heldPayload({ to: [` ${address} `], subject: "Hi", body: "Hi" }, "mcp__gmail__reply")).toMatchObject(
    { to: [`${address} (sam@xn--bcher-kva.example.test)`] },
  );
});

test("TC-SR1-12 blocks a domain that cannot be converted", () => {
  expect(
    heldPayload({ to: ["sam@bad domain.test"], subject: "Hi", body: "Hi" }, "mcp__gmail__reply"),
  ).toBeUndefined();
});

test.each(["mcp__gmail__forward", "mcp__gmail__reply"])(
  "TC-SR1-12 generic %s shows named recipient ASCII",
  (tool) => {
    const address = `Sam <sam@b${String.fromCodePoint(0xfc)}cher.example.test>`;
    expect(heldPayload({ to: address, subject: "Hi", body: "Hi", threadId: "t" }, tool)).toContain(
      "sam@xn--bcher-kva.example.test",
    );
  },
);
test("TC-SR1-12 generic recipient with invalid domain is blocked", () => {
  expect(
    heldPayload({ to: "Sam <sam@bad domain.test>", threadId: "t" }, "mcp__gmail__forward"),
  ).toBeUndefined();
});

test("hidden recipients on send_message (draftId) and reply (no to or replyAll) return undefined and record no place", async () => {
  expect(
    heldPayload(
      { draftId: "draft-1", to: ["sam@example.test"], subject: "Hi", body: "Hi" },
      "mcp__claude_ai_Gmail__send_message",
    ),
  ).toBeUndefined();
  expect(heldPayload({ draftId: "draft-1" }, "mcp__claude_ai_Gmail__send_message")).toBeUndefined();
  expect(heldPayload({ threadId: "t-1", body: "Thanks." }, "mcp__claude_ai_Gmail__reply")).toBeUndefined();
  expect(
    heldPayload(
      { threadId: "t-1", cc: ["lee@example.test"], body: "Thanks." },
      "mcp__claude_ai_Gmail__reply",
    ),
  ).toBeUndefined();
  expect(
    heldPayload(
      { to: ["sam@example.test"], subject: "Re: Hi", body: "Thanks.", replyAll: true },
      "mcp__claude_ai_Gmail__reply",
    ),
  ).toBeUndefined();
  expect(
    heldPayload(
      { to: ["sam@example.test"], subject: "Re: Hi", body: "Thanks." },
      "mcp__claude_ai_Gmail__reply",
    ),
  ).toEqual({
    kind: "email",
    to: ["sam@example.test"],
    subject: "Re: Hi",
    body: "Thanks.",
  });
  expect(
    heldPayload({ to: "sam@example.test", threadId: "t-1", body: "Thanks." }, "mcp__claude_ai_Gmail__reply"),
  ).toContain("sam@example.test");

  const { decide } = await import("../claude/decide.ts");
  const sendName = "mcp__claude_ai_Gmail__send_message";
  const replyName = "mcp__claude_ai_Gmail__reply";
  const policy = {
    tools: [sendName, replyName],
    folders: [],
    cwd: "/tmp",
    addDirs: [],
    schema: false,
    sessionId: "s",
    declaredTools: [
      { tool: sendName, cover: "gmail.send_message" },
      { tool: replyName, cover: "gmail.reply" },
    ],
    touches: [
      {
        touchId: "send",
        effect: "send" as const,
        matcher: "exact" as const,
        fixedPlace: true,
        place: { kind: "address" as const, value: "sam@example.test", label: "Sam" },
        list: "asks_first" as const,
        covers: ["gmail.send_message", "gmail.reply"],
      },
    ],
  };
  const call = (tool: string, input: Record<string, unknown>) => ({
    hook_event_name: "PreToolUse",
    session_id: "s",
    tool_use_id: "id",
    tool_name: tool,
    tool_input: input,
  });

  for (const [tool, input] of [
    [sendName, { draftId: "draft-1", to: ["sam@example.test"], subject: "Hi", body: "Hi" }],
    [replyName, { threadId: "t-1", cc: ["sam@example.test"], body: "Thanks." }],
    [replyName, { to: ["sam@example.test"], replyAll: true, body: "Thanks." }],
  ] as const) {
    const res = decide(policy, call(tool, input));
    expect(res).toMatchObject({ outcome: "hold", held: { fixedPlace: false } });
    if ("held" in res && res.held) expect("place" in res.held).toBe(false);
  }

  // B-07.T11 / FS-j24.S2: only exact recipient keys can be shown as the call's place.
  const misspelled = decide(policy, call(replyName, { To: ["sam@example.test"], body: "Thanks." }));
  expect(misspelled).toMatchObject({
    outcome: "hold",
    held: { fixedPlace: false },
  });
  if ("held" in misspelled && misspelled.held) expect(misspelled.held).not.toHaveProperty("place");
  expect(decide(policy, call(replyName, { to: ["sam@example.test"], body: "Thanks." }))).toMatchObject({
    outcome: "hold",
    held: { place: { kind: "address", value: "sam@example.test" } },
  });
});

test.each([
  ["send draft_id", "mcp__gmail__send_message", { draft_id: "draft", to: "sam@example.test" }],
  ["send DraftId", "mcp__gmail__send_message", { DraftId: "draft", to: "sam@example.test" }],
  ["reply reply_all", "mcp__gmail__reply", { reply_all: true, to: "sam@example.test" }],
  ["reply string", "mcp__gmail__reply", { replyAll: "true", to: "sam@example.test" }],
  ["reply false string", "mcp__gmail__reply", { replyAll: "false", to: "sam@example.test" }],
])("TC-SR1-12 hidden recipients: %s", (_name, tool, input) => {
  expect(heldPayload(input, tool)).toBeUndefined();
});
test("TC-SR1-12 false replyAll retains the visible recipient", () => {
  expect(heldPayload({ to: "sam@example.test", replyAll: false }, "mcp__gmail__reply")).toContain(
    "sam@example.test",
  );
});

for (const tool of ["mcp__gmail__reply", "mcp__gmail__send_message"]) {
  test.each(["To", "t_o", "2to", "Cc", "c_c", "2cc", "Bcc", "b_cc", "2bcc"])(
    `TC-SR1-12 T11 ${tool} hides recipient key %s`,
    async (key) => {
      const { decide } = await import("../claude/decide.ts");
      // Include exact to as well: an extra misspelled recipient field is still hidden.
      const input = { to: "sam@example.test", [key]: "lee@example.test", subject: "Hi", body: "Hi" };
      expect(heldPayload(input, tool)).toBeUndefined();
      const result = decide(
        {
          tools: [tool],
          folders: [],
          cwd: "/tmp",
          addDirs: [],
          schema: false,
          sessionId: "s",
          declaredTools: [{ tool, cover: `gmail.${tool.split("__").at(-1)}` }],
          touches: [
            {
              touchId: "send",
              effect: "send",
              matcher: "exact",
              fixedPlace: true,
              place: { kind: "address", value: "sam@example.test", label: "Sam" },
              list: "asks_first",
              covers: [`gmail.${tool.split("__").at(-1)}`],
            },
          ],
        },
        {
          hook_event_name: "PreToolUse",
          session_id: "s",
          tool_use_id: "id",
          tool_name: tool,
          tool_input: input,
        },
      );
      expect(result).toMatchObject({ outcome: "hold", held: { fixedPlace: false } });
      if ("held" in result) expect(result.held).not.toHaveProperty("place");
      expect(heldPayload({ [key]: "lee@example.test", body: "Hi" }, tool)).toBeUndefined();
    },
  );
  test(`TC-SR1-12 T11 ${tool} exact to remains visible`, () => {
    expect(heldPayload({ to: "sam@example.test", subject: "Hi", body: "Hi" }, tool)).toEqual({
      kind: "email",
      to: ["sam@example.test"],
      subject: "Hi",
      body: "Hi",
    });
  });
}

test.each(["Cc", "b_cc"])("TC-SR1-12 T12 forward hides misspelled %s", (key) => {
  expect(
    heldPayload({ to: "sam@example.test", [key]: "other@example.test" }, "mcp__gmail__forward"),
  ).toBeUndefined();
});

test("TC-SR1-12 T12 forward retains exact recipients", () => {
  expect(heldPayload({ to: "sam@example.test", cc: "other@example.test" }, "mcp__gmail__forward")).toContain(
    "other@example.test",
  );
});
