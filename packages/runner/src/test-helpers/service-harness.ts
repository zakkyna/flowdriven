import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { isRecoverableTurn } from "../assistant/turn.ts";
import { createRunnerService, type ServiceOptions } from "../service/service.ts";
import { openSqliteStore } from "../sqlite-store.ts";
import { createClock, createIdGenerator } from "./clock.ts";

export async function createServiceHarness(
  testFolder: string,
  options: {
    dataDir?: string;
    volumes?: ServiceOptions["volumes"];
    mode?: ServiceOptions["mode"];
    brain?: ServiceOptions["brain"];
    effectCatalog?: ServiceOptions["effectCatalog"];
    harness?: ServiceOptions["harness"];
    claudePath?: ServiceOptions["claudePath"];
    caller?: "window" | "tool" | "phone";
    instant?: string;
    zone?: string;
    languages?: readonly string[];
    agents?: ServiceOptions["agents"];
    env?: ServiceOptions["env"];
    markChanged?: ServiceOptions["markChanged"];
    notify?: ServiceOptions["notify"];
    clearNotice?: ServiceOptions["clearNotice"];
    turns?: ServiceOptions["turns"];
    readBilling?: ServiceOptions["readBilling"];
    afterWrite?: (table: string) => void;
  } = {},
) {
  const dataDir = options.dataDir ?? (await mkdtemp(join(testFolder, "runner-")));
  try {
    const baseClock = createClock(options.instant ?? "2026-11-19T10:00:00.000Z", options.zone);
    const store = await openSqliteStore(join(dataDir, "flowdriven.sqlite"), {
      now: baseClock.now,
      ...(options.afterWrite ? { afterWrite: options.afterWrite } : {}),
    });
    try {
      const turnTicks = new Set<() => void>();
      const clock = {
        ...baseClock,
        advance(milliseconds: number) {
          baseClock.advance(milliseconds);
          for (const fn of [...turnTicks]) fn();
        },
      };
      const newId = createIdGenerator();
      // Without its own env, a test would scan this machine and start its real agents.
      const bin = join(dataDir, ".test-bin");
      if (!options.env) {
        await mkdir(bin, { recursive: true });
        await symlink(process.execPath, join(bin, "node")).catch(() => {});
      }
      const service = createRunnerService({
        store,
        brain: options.brain,
        readBilling: options.readBilling ?? (async (id) => store.getHarnessState(id)?.billing ?? "unknown"),
        ...(options.effectCatalog ? { effectCatalog: options.effectCatalog } : {}),
        harness: options.harness,
        claudePath: options.claudePath,
        dataDir,
        volumes: options.volumes,
        mode: options.mode ?? "demo",
        languages: options.languages ?? ["en", "id"],
        now: clock.now,
        zone: clock.zone,
        agents: { extraDirs: [], ...options.agents },
        env: options.env ?? { PATH: `${bin}:/usr/bin:/bin`, HOME: dataDir },
        markChanged: options.markChanged,
        notify: options.notify,
        clearNotice: options.clearNotice,
        turns: options.turns ?? {
          every: (_ms, fn) => {
            turnTicks.add(fn);
            return () => turnTicks.delete(fn);
          },
        },
        newId,
      });
      try {
        await service.start().settled;
      } catch (error) {
        service.stop();
        throw error;
      }
      return {
        dataDir,
        store,
        service,
        clock,
        newId,
        call: (name: string, input: unknown) => service.call(name, input, options.caller),
        async close() {
          service.stop();
          store.close();
          if (!options.dataDir) await rm(dataDir, { recursive: true, force: true });
        },
      };
    } catch (error) {
      store.close();
      throw error;
    }
  } catch (error) {
    if (!options.dataDir) await rm(dataDir, { recursive: true, force: true });
    throw error;
  }
}

export function trackChatChanges() {
  const changes = new EventEmitter();
  return {
    markChanged(topic: string) {
      if (topic === "chats") changes.emit("change");
    },
    async waitForTurn(
      store: Awaited<ReturnType<typeof openSqliteStore>>,
      chatId: string,
      messageId?: string,
    ) {
      const finished = () => {
        const turn = (messageId ? store.getMessage(messageId) : store.listMessages(chatId)[0])?.turn;
        return turn !== undefined && !isRecoverableTurn(turn);
      };
      if (finished()) return;
      await new Promise<void>((resolve) => {
        const observe = () => {
          if (!finished()) return;
          changes.off("change", observe);
          resolve();
        };
        changes.on("change", observe);
      });
    },
  };
}
