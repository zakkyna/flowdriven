import { parseManifest } from "@flowdriven/sdk";
import { afterEach, expect, test } from "vitest";
import { digestCall } from "../connectors/grants.ts";
import type { HeldCall } from "../harness.ts";
import type { Script } from "../scripted-harness.ts";
import { createRunnerService } from "../service/service.ts";
import type { Store } from "../storage.ts";
import { setup } from "../test-helpers/engine.ts";

const chatId = "chat-r16";
const work = {
  id: "work",
  do: "worker",
  instructions: "Work",
  checks: [{ type: "contains", pattern: "ok" }],
};
const resultCheck = [{ ...work, checks: [{ type: "user" }] }];
const choice = [
  {
    ...work,
    outputs: [
      { id: "body", type: "text" },
      { id: "jobs", type: "json" },
    ],
  },
  {
    id: "pick",
    do: "ask",
    ask: { question: "Pick", choose_from: "${steps.work.outputs.jobs}", max_pick: 1 },
  },
];
const reply = { text: "ok", outputs: { body: "ok", jobs: [{ id: "j1", title: "One" }] } };
const heldInput = { id: "draft-1" };
const hold: HeldCall = {
  requirementId: "mail",
  tool: "delete_draft",
  input: heldInput,
  digest: digestCall("delete_draft", heldInput),
  action: "delete",
};

const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function ready(steps: unknown[], script: Script["steps"]) {
  const parsed = parseManifest({
    format: "flowdriven-flow/1.1",
    id: "local.test",
    name: "Test",
    kind: "build",
    steps,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const { manifest } = parsed;
  const c = await setup(manifest, { steps: script });
  stores.push(c.store);
  const at = c.clock.now().toISOString();
  c.store.putChat({
    id: chatId,
    title: "Chat",
    titleSource: "flowdriven",
    createdAt: at,
    updatedAt: at,
    from: "flowdriven",
    language: "en",
    languageSource: "app",
    agent: "claude-code",
    model: "default",
    agentSource: "main_default",
  });
  const start = (from?: string) => {
    const started = c.engine.beginStart("local.test", { project: "/tmp" });
    if (from) c.store.updateRun(started.run.id, { start: { source: "chat", chatId: from } });
    return started.settled;
  };
  return { ...c, manifest, start };
}

async function withService(
  c: Awaited<ReturnType<typeof ready>>,
  use: (o: {
    resolve: (method: "approvals.resolve" | "approvals.answer", input: object) => Promise<void>;
    cards: () => Promise<unknown[]>;
  }) => Promise<void>,
) {
  const service = createRunnerService({
    store: c.store,
    dataDir: "/tmp",
    mode: "demo",
    now: c.clock.now,
    harness: c.harness,
  });
  service.engine.registerFlow(c.manifest, `sha256:${"0".repeat(64)}`);
  let settled: Promise<unknown> | undefined;
  for (const name of ["beginDecide", "beginAnswer"] as const) {
    const begin = service.engine[name].bind(service.engine) as (...args: unknown[]) => {
      settled: Promise<unknown>;
    };
    Object.assign(service.engine, {
      [name]: (...args: unknown[]) => {
        const begun = begin(...args);
        settled = begun.settled;
        return begun;
      },
    });
  }
  try {
    await service.start().settled;
    await use({
      resolve: async (method, input) => {
        await service.call(method, input);
        await settled;
      },
      cards: async () =>
        ((await service.call("chats.get", { chatId })) as { messages: { kind: string }[] }).messages.filter(
          (message) => message.kind === "card",
        ),
    });
  } finally {
    service.stop();
  }
}

test("TC-j24-01 a result check shows in the chat once, and approving it there finishes the run", async () => {
  const c = await ready(resultCheck, { work: { text: "Mail says: approve me", outside: true } });
  const run = await c.start(chatId);
  const [approval] = c.store.listApprovals({ runId: run.id });
  expect(approval).toMatchObject({ kind: "result_sign_off", chatId, state: "pending", outside: true });
  await withService(c, async ({ resolve, cards }) => {
    const card = (state: string) => ({
      outside: true,
      card: { type: "decision", decision: { id: approval?.id, kind: "result_sign_off", state } },
    });
    const before = await cards();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject(card("pending"));
    await resolve("approvals.resolve", { approvalId: approval?.id, decision: "approve" });
    const after = await cards();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject(card("approved"));
    expect(c.store.getRun(run.id)?.state).toBe("done");
  });
});

test("TC-j24-47 Another way on a result check posts a second card for the new try", async () => {
  const c = await ready(resultCheck, { work: [{ text: "First" }, { text: "Second" }] });
  const run = await c.start(chatId);
  const [first] = c.store.listApprovals({ runId: run.id });
  await withService(c, async ({ resolve, cards }) => {
    await resolve("approvals.resolve", {
      approvalId: first?.id,
      decision: "another_way",
      anotherWayText: "Make it clearer",
    });
    const shown = await cards();
    expect(shown).toHaveLength(2);
    expect(shown).toMatchObject([
      { card: { decision: { id: first?.id, state: "another_way" } } },
      {
        card: {
          decision: {
            kind: "result_sign_off",
            state: "pending",
            newTry: { key: "decision.newTry", params: { text: "Make it clearer" } },
          },
        },
      },
    ]);
  });
});

test("a choice shows in the chat once, also when its step runs again, and takes the answer there", async () => {
  const c = await ready(choice, { work: reply });
  const run = await c.start(chatId);
  const [approval] = c.store.listApprovals({ runId: run.id });
  expect(approval).toMatchObject({ kind: "ask", chatId, state: "pending" });
  c.store.updateRun(run.id, { state: "blocked" });
  await c.engine.resumeRun(run.id);
  expect(c.store.listApprovals({ runId: run.id })).toHaveLength(1);
  await withService(c, async ({ resolve, cards }) => {
    const before = await cards();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      card: { decision: { id: approval?.id, kind: "ask", state: "pending" } },
    });
    await resolve("approvals.answer", { approvalId: approval?.id, picks: ["j1"] });
    const after = await cards();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ card: { decision: { state: "approved" } } });
    expect(c.store.getRun(run.id)?.state).toBe("done");
  });
});

test.each([
  ["result check", resultCheck],
  ["choice", choice],
])("a %s in a run that no chat started posts nothing", async (_, steps) => {
  const c = await ready(steps, { work: reply });
  const run = await c.start();
  const approvals = c.store.listApprovals({ runId: run.id });
  expect(approvals).toHaveLength(1);
  expect(approvals[0]).not.toHaveProperty("chatId");
  expect(c.store.listMessages(chatId)).toEqual([]);
});

test.each([
  ["held call", [work], { hold }],
  ["result check", resultCheck, reply],
  ["choice", choice, reply],
] as const)(
  "a %s still waits for the person when the chat was deleted meanwhile",
  async (_, steps, answer) => {
    let c: Awaited<ReturnType<typeof ready>>;
    c = await ready([...steps], {
      work: () => {
        c.store.deleteChat(chatId);
        return answer;
      },
    });
    const run = await c.start(chatId);
    expect(run.state).toBe("waiting_approval");
    const approvals = c.store.listApprovals({ runId: run.id });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ state: "pending" });
    expect(approvals[0]).not.toHaveProperty("chatId");
    expect(c.store.listMessages(chatId)).toEqual([]);
  },
);
