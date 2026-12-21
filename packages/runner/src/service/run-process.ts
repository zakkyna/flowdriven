import { join } from "node:path";
import { type Notice, RunnerTopic } from "@flowdriven/contracts";
import { RunnerTopic as LegacyRunnerTopic } from "@flowdriven/contracts/v1";
import { EngineError } from "../errors.ts";
import { retentionDue, retentionSweep } from "../retention.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import type { Store } from "../storage.ts";
import { prepareDataDir } from "./data-dir.ts";
import { createChangeEmitter, wrapStore } from "./events.ts";
import { type RpcServer, serveRpc } from "./server.ts";
import { createRunnerService, type RunnerService } from "./service.ts";

export const EXIT = {
  ok: 0,
  crash: 1,
  usage: 2,
  locked: 3,
  protocol: 4,
  storeNewer: 5,
  migrationFailed: 6,
  backupFailed: 7,
} as const;
export type RunProcessOptions = {
  dataDir: string;
  demo: boolean;
  languages?: readonly string[];
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  errors: (line: string) => void;
  now?: () => Date;
  newId?: (prefix: string) => string;
  sweepEveryMs?: number;
  env?: Record<string, string | undefined>;
  claudePath?: string;
};
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
export function guardProcess(proc: Pick<NodeJS.Process, "on">, errors: (line: string) => void): void {
  const report = (error: unknown) => {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "EPIPE") return;
    try {
      errors(`Internal error: ${message(error).slice(0, 200)}`);
    } catch {}
  };
  proc.on("uncaughtException", report);
  proc.on("unhandledRejection", report);
}
export function createNoticeSink(): {
  send(notice: Notice): void;
  clear(id: string): void;
  attach(server: Pick<RpcServer, "notice" | "clearNotice">): void;
} {
  const pending: Notice[] = [];
  let server: Pick<RpcServer, "notice" | "clearNotice"> | undefined;
  return {
    send(notice) {
      if (server) server.notice(notice);
      else if (pending.length < 20) pending.push(notice);
    },
    clear(id) {
      const index = pending.findIndex((notice) => notice.id === id);
      if (index >= 0) pending.splice(index, 1);
      server?.clearNotice(id);
    },
    attach(next) {
      server = next;
      for (const notice of pending.splice(0)) next.notice(notice);
    },
  };
}
export async function runProcess(options: RunProcessOptions): Promise<number> {
  let dir: string;
  try {
    dir = prepareDataDir(options.dataDir);
  } catch (error) {
    options.errors(message(error));
    return EXIT.usage;
  }
  let store: Store;
  try {
    store = await openSqliteStore(join(dir, "flowdriven.sqlite"), { now: options.now, exclusive: true });
  } catch (error) {
    const text = message(error);
    options.errors(text);
    const reason = error instanceof EngineError ? error.reason : undefined;
    if (reason === "store_newer") return EXIT.storeNewer;
    if (reason === "migration_failed") return EXIT.migrationFailed;
    if (reason === "backup_failed") return EXIT.backupFailed;
    return reason === "data_folder_locked" || text === "Another FlowDriven runner is using this data folder."
      ? EXIT.locked
      : EXIT.crash;
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let service: RunnerService | undefined;
  try {
    let server: RpcServer | undefined;
    const sink = createNoticeSink();
    const emitter = createChangeEmitter((event) => {
      const topics = event.topics.flatMap((topic) => {
        const result = RunnerTopic.safeParse(topic);
        if (result.success) return [result.data];
        const legacy = LegacyRunnerTopic.safeParse(topic);
        return legacy.success ? [legacy.data] : [];
      });
      if (topics.length) server?.notify({ type: "changed", topics });
    });
    service = createRunnerService({
      ...{ notify: sink.send, clearNotice: sink.clear },
      store: wrapStore(store, emitter.mark),
      markChanged: emitter.mark,
      dataDir: dir,
      languages: options.languages,
      mode: options.demo ? "demo" : "live",
      now: options.now,
      newId: options.newId,
      env: options.env,
      claudePath: options.claudePath,
    });
    retentionSweep(store, options.now);
    service.start();
    await new Promise<void>((resolve) => setImmediate(resolve));
    server = serveRpc({
      input: options.input,
      output: options.output,
      call: service.call,
      knows: service.knows,
    });
    sink.attach(server);
    const engine = service.engine;
    timer = setInterval(() => {
      try {
        if (retentionDue(store, options.now)) retentionSweep(store, options.now);
      } catch (error) {
        options.errors(`The retention sweep failed: ${message(error)}`);
      }
      void engine
        .sweepExpired()
        .catch((error: unknown) => options.errors(`The sweep failed: ${message(error)}`));
    }, options.sweepEveryMs ?? 60_000);
    timer.unref();
    const result = await server.done;
    clearInterval(timer);
    timer = undefined;
    service.stop();
    service = undefined;
    store.close();
    await new Promise<void>((resolve) => {
      options.output.write("", () => resolve());
    });
    return result === "end" ? EXIT.ok : EXIT.protocol;
  } catch (error) {
    if (timer) clearInterval(timer);
    try {
      service?.stop();
    } catch {}
    try {
      store.close();
    } catch {}
    options.errors(message(error));
    return EXIT.crash;
  }
}
