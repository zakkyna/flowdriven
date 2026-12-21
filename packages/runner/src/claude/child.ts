import { spawn } from "node:child_process";
import type { Writable } from "node:stream";
import { assertSafeArgs } from "./args.ts";
export type Child = {
  readonly pid: number | undefined;
  readonly stdout: NodeJS.ReadableStream;
  send(text: string): void;
  stderrTail(): string;
  approvals?: Writable;
  stop(): void;
  kill(): void;
  destroyPipes(): void;
  done: Promise<{ code: number | null; signal: string | null }>;
};
export function startChild(
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    approvalPipe?: boolean;
    finishGroupOnClose?: boolean;
    graceMs?: number;
    killGroup?: (pid: number, signal: NodeJS.Signals) => void;
  },
): Child {
  assertSafeArgs(args);
  if (process.platform === "win32") throw new Error("Windows is not supported.");
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: options.approvalPipe ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
  const approvalPipe = child.stdio[3];
  const approvals = approvalPipe && "write" in approvalPipe ? approvalPipe : undefined;
  approvals?.on("error", () => {});
  let tail: Buffer = Buffer.alloc(0);
  let spawnFailed = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let bound: ReturnType<typeof setTimeout> | undefined;
  let finish: ((value: { code: number | null; signal: string | null }) => void) | undefined;
  const append = (data: Buffer) => {
    tail = Buffer.concat([tail, data]).subarray(-65536);
  };
  child.stderr.on("data", (data: Buffer) => append(data));
  child.stdin.on("error", () => {});
  child.on("error", (error) => {
    spawnFailed = true;
    append(Buffer.from(error.message));
  });
  const done = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    finish = resolve;
    child.on("close", (code, signal) => {
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        // A descendant can survive after the group leader closes its pipes.
        if (options.finishGroupOnClose) signalGroup("SIGKILL");
      }
      if (bound !== undefined) clearTimeout(bound);
      resolve({ code: spawnFailed ? null : code, signal });
    });
  });
  function signalGroup(signal: NodeJS.Signals) {
    if (child.pid !== undefined) {
      try {
        (options.killGroup ?? ((pid, sig) => process.kill(-pid, sig)))(child.pid, signal);
      } catch {
        /* The process group could not be signalled. */
      }
    }
  }
  function boundWait() {
    if (closed || bound !== undefined) return;
    bound = setTimeout(
      () => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        approvals?.destroy();
        finish?.({ code: null, signal: null });
      },
      (options.graceMs ?? 1000) + 2000,
    );
  }
  return {
    get pid() {
      return child.pid;
    },
    stdout: child.stdout,
    approvals,
    send(text) {
      child.stdin.end(text);
    },
    stderrTail() {
      return tail.toString("utf8");
    },
    stop() {
      if (closed) return;
      boundWait();
      signalGroup("SIGTERM");
      if (timer === undefined)
        timer = setTimeout(() => {
          timer = undefined;
          signalGroup("SIGKILL");
        }, options.graceMs ?? 1000);
    },
    kill() {
      boundWait();
      signalGroup("SIGKILL");
    },
    destroyPipes() {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      approvals?.destroy();
    },
    done,
  };
}
