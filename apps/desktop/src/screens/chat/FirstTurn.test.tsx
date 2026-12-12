import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { URL as NodeURL } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { runProcess } from "../../../../../packages/runner/src/service/run-process";
import { App } from "../../App";
import { IpcRunnerClient } from "../../runner/ipc-client";
import { RunnerProvider } from "../../runner/runner-context";

vi.mock("../../../../../packages/runner/src/service/service.ts", async () => {
  const { createFixtureRunnerClient } = await import("@flowdriven/fixtures");
  return {
    createRunnerService: (options: { markChanged: (topic: "chats") => void }) => {
      const fixture = createFixtureRunnerClient({ scenario: "story-v2", permission: "on" });
      const brain = () => ({ failure: "agent_failed" as const });
      return {
        start: () => ({}),
        stop: () => {},
        engine: { sweepExpired: async () => {} },
        knows: () => true,
        call: async (method: string, input: { chatId?: string }) => {
          const result = await fixture.call(method as never, input as never);
          if (method === "chats.send") {
            const chat = fixture.state.chats.find((item) => item.chat.id === input.chatId);
            if (!chat) throw new Error("Missing chat");
            const failure = brain();
            chat.messages.push({
              id: `failed-${chat.messages.length}`,
              seq: chat.messages.length + 1,
              at: "2026-12-01T00:00:00Z",
              role: "flowdriven",
              kind: "card",
              outside: false,
              card: {
                type: "turn_failed",
                state: "open",
                failure: failure.failure,
                forMessageId: "first",
                agentName: "Claude Code",
              },
            });
            options.markChanged("chats");
          }
          return result;
        },
      };
    },
  };
});

test("B-22.T24 failed first turn stays visible and later sends use the same chat", async () => {
  vi.stubGlobal("URL", NodeURL);
  const dir = mkdtempSync(join(tmpdir(), "flowdriven-first-turn-"));
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map<number, (frame: Record<string, unknown>) => void>();
  const listeners = new Set<(event: unknown) => void>();
  const calls: { method: string; input: unknown }[] = [];
  let nextId = 0;
  let buffer = "";
  output.on("data", (chunk: Buffer) => {
    buffer += chunk.toString();
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const frame = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>;
      buffer = buffer.slice(end + 1);
      if (frame.method === "event") for (const listener of listeners) listener(frame.params);
      if (typeof frame.id === "number") {
        pending.get(frame.id)?.(frame);
        pending.delete(frame.id);
      }
      end = buffer.indexOf("\n");
    }
  });
  const client = new IpcRunnerClient({
    call(method, params) {
      if (input.writableEnded) return Promise.reject(new Error("Runner stopped"));
      calls.push({ method, input: params });
      const id = ++nextId;
      return new Promise((resolve) => {
        pending.set(id, (frame) =>
          resolve("result" in frame ? { ok: true, result: frame.result } : { ok: false, error: frame.error }),
        );
        input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const done = runProcess({
    dataDir: dir,
    demo: true,
    input,
    output,
    env: { PATH: "/usr/bin:/bin", HOME: dir },
    errors: (message) => {
      throw new Error(message);
    },
  });
  try {
    window.location.hash = "#/chat/c1";
    render(
      <RunnerProvider client={client}>
        <App />
      </RunnerProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    const box = await screen.findByRole("textbox", { name: "Message FlowDriven" });
    expect(screen.getByText("What should I do?")).toBeTruthy();
    fireEvent.change(box, { target: { value: "My first request" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText("Claude Code could not complete this request.")).toBeTruthy();
    expect(within(screen.getByRole("log")).getByText("My first request")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    const firstSend = calls.find((call) => call.method === "chats.send");
    if (!firstSend) throw new Error("Missing first send");
    const chatId = (firstSend.input as { chatId: string }).chatId;
    const second = screen.getByRole("textbox", { name: "Message FlowDriven" });
    fireEvent.change(second, { target: { value: "My second request" } });
    fireEvent.keyDown(second, { key: "Enter" });
    await waitFor(() => expect(calls.filter((call) => call.method === "chats.send")).toHaveLength(2));
    expect(calls.filter((call) => call.method === "chats.send")[1]?.input).toMatchObject({ chatId });
    expect(calls.filter((call) => call.method === "chats.create")).toHaveLength(1);
  } finally {
    cleanup();
    input.end();
    await done;
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  }
}, 60000);
