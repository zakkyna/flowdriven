import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { WAIT } from "../test-helpers/wait.ts";

const cases = [
  { name: "fallback chat uses Codex", main: "codex", person: false, expected: "codex", choice: "main" },
  {
    name: "person choice stays on Claude Code",
    main: "codex",
    person: true,
    expected: "claude-code",
    choice: "chat",
  },
  {
    name: "Claude Code main keeps chat choice",
    main: "claude-code",
    person: false,
    expected: "claude-code",
    choice: "chat",
  },
] as const;

test.each(cases)("B-22.T27 $name", async ({ main, person, expected, choice }) => {
  const data = mkdtempSync(join(tmpdir(), "fallback-chat-"));
  const brain = createFakeBrain([
    {
      answer: {
        intent: "make_flow",
        language: "en",
        reply: "Draft",
        draft: {
          name: "Make a note",
          summary: "Make a note",
          steps: ["Make a note"],
          inputs: [],
          result: { kind: "chat" },
          schedule: { type: "manual" },
          assumptions: [],
          touches: [],
        },
      },
    },
  ]);
  const h = await createServiceHarness(data, { dataDir: data, brain });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", {
      agent: main,
      model: main === "codex" ? "gpt-6.1-sol" : "claude-sonnet-5-5",
    });
    for (const id of ["codex", "claude-code"])
      h.store.putHarnessState({
        id,
        state: "ready",
        stateAt: h.clock.now().toISOString(),
        billing: "plan",
        consent: "given",
      });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    expect(h.store.getChat(chatId)).toMatchObject({ agent: "claude-code", agentSource: "main_default" });
    if (person) {
      const chat = h.store.getChat(chatId);
      if (!chat) throw new Error("Missing chat");
      h.store.putChat({ ...chat, agentSource: "person", model: "claude-opus-5-5" });
    }
    await h.call("chats.send", { chatId, text: "Make a note" });
    await vi.waitFor(() => expect(h.store.listDrafts(chatId)).toHaveLength(1), WAIT);
    const draft = h.store.listDrafts(chatId)[0];
    if (!draft) throw new Error("Missing draft");
    await h.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" });
    const offer = h.store.listMessages(chatId).find((m) => m.card?.type === "run_offer");
    if (!offer) throw new Error("Missing offer");
    await h.call("chats.act", { chatId, messageId: offer.id, action: "run_now" });
    expect(h.store.listRuns()[0]?.agent).toMatchObject({ agent: expected, choice });
    expect(h.store.listAudit().find((row) => row.kind === "start_requested")?.detail).toMatchObject({
      agent: expected,
      choice,
    });
  } finally {
    await h.close();
    rmSync(data, { recursive: true, force: true });
  }
});
