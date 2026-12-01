import { expect, test } from "vitest";
import { startChild } from "./child.ts";

test("B-08.T9(b) a stopped child cannot be held open by an escaped helper", async () => {
  const script = `const { spawn } = require('node:child_process');
    const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], {detached: true, stdio: ['ignore', process.stdout, 'ignore']});
    helper.unref();
    process.stdout.write('ready\\n');
    setInterval(() => {}, 1000);`;
  const child = startChild(process.execPath, ["-e", script], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "" },
    graceMs: 20,
  });
  await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
  child.stop();
  const result = await Promise.race([
    child.done.then(() => "closed"),
    new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 3500)),
  ]);
  child.destroyPipes();
  expect(result).toBe("closed");
}, 5000);

test("B-08.T9(e) adapter refusal before spawn reports noCall", async () => {
  const { createClaudeAdapter } = await import("./adapter.ts");
  const adapter = createClaudeAdapter({
    claudePath: () => undefined,
    env: () => ({}),
    controlRoot: "/unused",
    audit: () => {},
    newId: () => "id",
  });
  expect(
    await adapter.chat?.({
      chatId: "chat",
      messageId: "message",
      attempt: 1,
      model: "model",
      schema: {},
      prompt: "hi",
      signal: new AbortController().signal,
    }),
  ).toMatchObject({ exit: "failed", noCall: true });
});
