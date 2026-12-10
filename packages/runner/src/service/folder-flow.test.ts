import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createFakeBrain } from "../test-helpers/fake-brain.ts";
import {
  FAKE_CLAUDE_PATH,
  makeFakeHome,
  readFakeCalls,
  writeFakeScript,
} from "../test-helpers/fake-claude-script.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { WAIT } from "../test-helpers/wait.ts";

test("B-13.T11(d) a chat flow runs in its pinned folders through sign-off", { timeout: 30000 }, async () => {
  const home = makeFakeHome();
  const data = realpathSync(mkdtempSync(join(tmpdir(), "folder-flow-data-")));
  const input = join(home, "in");
  const output = join(home, "out");
  mkdirSync(input);
  mkdirSync(output);
  writeFileSync(join(input, "a.pdf"), "a");
  writeFileSync(join(input, "b.pdf"), "b");
  writeFakeScript(home, {
    plays: [
      {
        when: "List files",
        actions: [
          {
            do: "tool",
            id: "glob",
            name: "Glob",
            input: { path: input, pattern: "*.pdf" },
            result: "a.pdf\nb.pdf",
          },
          {
            do: "tool",
            id: "write",
            name: "Write",
            input: { file_path: join(output, "list.md"), content: "a.pdf\nb.pdf\n" },
            write: { path: join(output, "list.md"), text: "a.pdf\nb.pdf\n" },
          },
          { do: "result", result: "Listed files." },
        ],
      },
    ],
  });
  const brain = createFakeBrain([
    {
      answer: {
        intent: "make_flow",
        language: "en",
        reply: "Draft",
        draft: {
          name: "List files",
          summary: "List files in a note",
          steps: ["List files"],
          inputs: [],
          result: { kind: "chat" },
          schedule: { type: "manual" },
          assumptions: [],
          touches: [
            { id: "read-files", sentence: "Reads files", tool: "Glob", place: "folder:~/in" },
            { id: "write-note", sentence: "Writes a note", tool: "Write", place: "folder:~/out" },
          ],
        },
      },
    },
  ]);
  const h = await createServiceHarness(data, {
    dataDir: data,
    brain,
    mode: "live",
    claudePath: FAKE_CLAUDE_PATH,
    env: { HOME: home, PATH: process.env.PATH },
  });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      ...h.store.getHarnessState("claude-code"),
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      consent: "given",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", {
      chatId,
      text: "List the files in ~/in and write their names into a note in ~/out",
    });
    await vi.waitFor(() => expect(h.store.listDrafts(chatId)).toHaveLength(1), WAIT);
    const draft = h.store.listDrafts(chatId)[0];
    if (!draft) throw new Error("Missing draft");
    await h.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" });
    const saved = h.store.getDraft(draft.id)?.saved;
    if (!saved) throw new Error("Missing saved flow");
    expect(Object.values(h.store.getConfirmation(saved.flowId)?.pins.folders ?? {})).toEqual(
      expect.arrayContaining([
        { path: input, access: "read" },
        { path: output, access: "read_write" },
      ]),
    );
    const offer = h.store.listMessages(chatId).find((m) => m.card?.type === "run_offer");
    if (!offer) throw new Error("Missing offer");
    await h.call("chats.act", { chatId, messageId: offer.id, action: "run_now" });
    const approvals = async () =>
      (await h.call("approvals.list", { state: "pending" })) as { id: string; kind: string }[];
    await vi.waitFor(
      async () => expect((await approvals()).some((d) => d.kind === "result_sign_off")).toBe(true),
      { timeout: 5000 },
    );
    const sign = (await approvals()).find((d) => d.kind === "result_sign_off");
    if (!sign) throw new Error("Missing sign-off");
    await h.call("approvals.resolve", { approvalId: sign.id, decision: "approve" });
    await vi.waitFor(() => expect(h.store.listRuns()[0]?.state).toBe("done"), WAIT);
    expect(readFileSync(join(output, "list.md"), "utf8")).toBe("a.pdf\nb.pdf\n");
    expect(readFakeCalls(home).filter((c) => c.kind === "tool")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "glob", ran: true }),
        expect.objectContaining({ id: "write", ran: true }),
      ]),
    );
    expect(h.store.listRules().find((r) => r.touchId === "write-note")?.uses).toBe(1);
    expect((await approvals()).filter((d) => d.kind === "risky_action")).toEqual([]);
    expect(h.store.listAudit().filter((row) => row.kind === "call_held")).toEqual([]);
  } finally {
    await h.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
});

test("B-13.T14(d) a chat flow runs in pinned drive folders through sign-off", {
  timeout: 30000,
}, async () => {
  const home = makeFakeHome();
  const data = realpathSync(mkdtempSync(join(tmpdir(), "folder-flow-data-")));
  const volumes = realpathSync(mkdtempSync(join(tmpdir(), "folder-flow-volumes-")));
  mkdirSync(join(volumes, "Disk"));
  const input = join(volumes, "Disk", "in");
  const output = join(volumes, "Disk", "out");
  mkdirSync(input);
  mkdirSync(output);
  writeFileSync(join(input, "a.pdf"), "a");
  writeFileSync(join(input, "b.pdf"), "b");
  writeFakeScript(home, {
    plays: [
      {
        when: "List files",
        actions: [
          {
            do: "tool",
            id: "glob",
            name: "Glob",
            input: { path: input, pattern: "*.pdf" },
            result: "a.pdf\nb.pdf",
          },
          {
            do: "tool",
            id: "write",
            name: "Write",
            input: { file_path: join(output, "list.md"), content: "a.pdf\nb.pdf\n" },
            write: { path: join(output, "list.md"), text: "a.pdf\nb.pdf\n" },
          },
          { do: "result", result: "Listed files." },
        ],
      },
    ],
  });
  const brain = createFakeBrain([
    {
      answer: {
        intent: "make_flow",
        language: "en",
        reply: "Draft",
        draft: {
          name: "List files",
          summary: "List files in a note",
          steps: ["List files"],
          inputs: [],
          result: { kind: "chat" },
          schedule: { type: "manual" },
          assumptions: [],
          touches: [
            { id: "read-files", sentence: "Reads files", tool: "Glob", place: "folder:/Volumes/Disk/in" },
            { id: "write-note", sentence: "Writes a note", tool: "Write", place: "folder:/Volumes/Disk/out" },
          ],
        },
      },
    },
  ]);
  const h = await createServiceHarness(data, {
    dataDir: data,
    volumes,
    brain,
    mode: "live",
    claudePath: FAKE_CLAUDE_PATH,
    env: { HOME: home, PATH: process.env.PATH },
  });
  try {
    h.store.putSetting("agentPermission", "on");
    h.store.putSetting("mainAgent", { agent: "claude-code", model: "claude-sonnet-5-5" });
    h.store.putHarnessState({
      ...h.store.getHarnessState("claude-code"),
      id: "claude-code",
      state: "ready",
      stateAt: h.clock.now().toISOString(),
      billing: "plan",
      consent: "given",
    });
    const { chatId } = (await h.call("chats.create", {})) as { chatId: string };
    await h.call("chats.send", {
      chatId,
      text: "List the files in /Volumes/Disk/in and write their names into a note in /Volumes/Disk/out",
    });
    await vi.waitFor(() => expect(h.store.listDrafts(chatId)).toHaveLength(1), WAIT);
    const draft = h.store.listDrafts(chatId)[0];
    if (!draft) throw new Error("Missing draft");
    await h.call("chats.act", { chatId, messageId: draft.messageId, action: "save_flow" });
    const saved = h.store.getDraft(draft.id)?.saved;
    if (!saved) throw new Error("Missing saved flow");
    expect(Object.values(h.store.getConfirmation(saved.flowId)?.pins.folders ?? {})).toEqual(
      expect.arrayContaining([
        { path: input, access: "read" },
        { path: output, access: "read_write" },
      ]),
    );
    const offer = h.store.listMessages(chatId).find((m) => m.card?.type === "run_offer");
    if (!offer) throw new Error("Missing offer");
    await h.call("chats.act", { chatId, messageId: offer.id, action: "run_now" });
    const approvals = async () =>
      (await h.call("approvals.list", { state: "pending" })) as { id: string; kind: string }[];
    await vi.waitFor(
      async () => expect((await approvals()).some((d) => d.kind === "result_sign_off")).toBe(true),
      { timeout: 5000 },
    );
    const sign = (await approvals()).find((d) => d.kind === "result_sign_off");
    if (!sign) throw new Error("Missing sign-off");
    await h.call("approvals.resolve", { approvalId: sign.id, decision: "approve" });
    await vi.waitFor(() => expect(h.store.listRuns()[0]?.state).toBe("done"), WAIT);
    expect(readFileSync(join(output, "list.md"), "utf8")).toBe("a.pdf\nb.pdf\n");
    expect(readFakeCalls(home).filter((c) => c.kind === "tool")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "glob", ran: true }),
        expect.objectContaining({ id: "write", ran: true }),
      ]),
    );
    expect(h.store.listRules().find((r) => r.touchId === "write-note")?.uses).toBe(1);
    expect((await approvals()).filter((d) => d.kind === "risky_action")).toEqual([]);
    expect(h.store.listAudit().filter((row) => row.kind === "call_held")).toEqual([]);
  } finally {
    await h.close();
    rmSync(volumes, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
});
