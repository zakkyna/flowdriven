import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Notice } from "@flowdriven/contracts";
import { CONTRACT_VERSION, operations, RunnerError, type RunnerTopic } from "@flowdriven/contracts";
import { FlowManifest } from "@flowdriven/sdk";
import { AGENT_CATALOG } from "../agents/catalog.ts";
import { type Billing, createAgentRegistry, type RegistryOptions, signInStatus } from "../agents/registry.ts";
import { createAgentSetup, type SetupOptions } from "../agents/setup.ts";
import { agentUsage } from "../agents/usage.ts";
import type { DraftCatalog } from "../assistant/cards.ts";
import type { Brain } from "../assistant/turn.ts";
import { createClaudeAdapter } from "../claude/adapter.ts";
import { STOP } from "../claude/browser-post.ts";
import { controlRoot } from "../claude/control.ts";
import { visible } from "../claude/text.ts";
import { createCodexAdapter } from "../codex/adapter.ts";
import { createGrantBook } from "../connectors/grants.ts";
import { demoFlow } from "../demo/demo-flow.ts";
import { createEngine, type Engine } from "../engine.ts";
import { EngineError } from "../errors.ts";
import { resolveExtraFolder } from "../folders/extra.ts";
import type { HarnessAdapter } from "../harness.ts";
import { defaultWeightMb } from "../keeper/gate.ts";
import { KeeperAbortError } from "../keeper/keeper.ts";
import { SpendingPausedError } from "../keeper/kept-harness.ts";
import type { Probes, Slot } from "../keeper/types.ts";
import { routeAll } from "../router/route.ts";
import { earlierNo } from "../rules/decisions.ts";
import { recordRuleUse } from "../rules/standing.ts";
import { createSkillLibrary, type SkillScanner } from "../skills/library.ts";
import { liveSkillHash } from "../skills/pins.ts";
import { bundledSkill, readSkillFolder, skillSource } from "../skills/skill-folder.ts";
import { createChainDriver } from "../starts/chain.ts";
import { createStartRule } from "../starts/start-rule.ts";
import type { Store } from "../storage.ts";
import type { TriggerDeps, TriggerService } from "../triggers/service.ts";
import { createActivityHandler } from "./activity.ts";
import { mapAgents } from "./agents.ts";
import { createAuditHandler } from "./audit.ts";
import { createCapabilities } from "./capabilities.ts";
import { createChatHandlers } from "./chats.ts";
import { createHarnessService, GATE } from "./claude-harness.ts";
import { prepareDataDir } from "./data-dir.ts";
import { createDemoHarness } from "./demo-harness.ts";
import { createFlowHandlers } from "./flows.ts";
import { createFlowDeleteHandler } from "./flows-delete.ts";
import { createFlowReadHandlers } from "./flows-import.ts";
import {
  type Caller,
  createDecisionHandlers,
  createDispatcher,
  createKeptHandlers,
  createRuleHandlers,
  createScheduleHandlers,
  createSearchHandler,
  createSettingsHandlers,
  type HandlerContext,
} from "./handlers.ts";
import { createKeepAwake } from "./keep-awake.ts";
import { type Every, readKeeperSettings, wireKeeper } from "./keeper-wiring.ts";
import { toRunSummary } from "./map-run.ts";
import { createNotifier, observeStore } from "./notify-wiring.ts";
import { commandReadiness } from "./readiness-commands.ts";
import { nativeHostPath } from "./readiness-web.ts";
import { createRunHandlers } from "./runs.ts";
import { createSkillHandlers } from "./skills.ts";
import { CostNotReportedError, createSpendingGate } from "./spending.ts";
import { wireTriggers } from "./trigger-wiring.ts";
import { createWeekly } from "./weekly-limit.ts";

export type ServiceOptions = {
  store: Store;
  brain?: Brain;
  effectCatalog?: DraftCatalog;
  languages?: readonly string[];
  /** Keeps the Mac awake during a long step; tests pass their own so no real caffeinate runs. */
  keepAwake?: (pid: number) => void;
  dataDir: string;
  volumes?: string;
  mode: "demo" | "live";
  now?: () => Date;
  zone?: string;
  newId?: (prefix: string) => string;
  harness?: HarnessAdapter;
  env?: Record<string, string | undefined>;
  exists?: (path: string) => boolean;
  webCheck?: () => { chromeFlag: boolean; hostFile: boolean };
  claudePath?: string;
  agents?: Partial<
    Pick<
      RegistryOptions,
      "home" | "extraDirs" | "claudePath" | "codexPath" | "timeoutMs" | "catalog" | "fs" | "every"
    >
  > &
    Pick<SetupOptions, "spawnInstall" | "spawnSignIn">;
  skills?: { flowdrivenDir?: string; scan?: SkillScanner };
  scanTimeoutMs?: number;
  keeper?: { probes?: Probes; every?: Every };
  readBilling?: (id: string) => Promise<Billing | "signed_out">;
  markChanged?: (topic: RunnerTopic) => void;
  notify?: (notice: Notice) => void;
  clearNotice?: (id: string) => void;
  triggers?: { every?: Every; watch?: TriggerDeps["watch"]; dayOf?: (date: Date) => string };
  turns?: { every?: Every };
};
export type RunnerService = {
  engine: Engine;
  starts: ReturnType<typeof createStartRule>;
  chains: ReturnType<typeof createChainDriver>;
  call(name: string, input: unknown, caller?: Caller): Promise<unknown>;
  knows(name: string): boolean;
  start(): { settled: Promise<unknown> };
  stop(): void;
};
export const DEMO_HASH = `sha256:${"0".repeat(63)}1`;
export function createRunnerService(options: ServiceOptions): RunnerService {
  const { mode } = options;
  const now = options.now ?? (() => new Date());
  const dayOf =
    options.triggers?.dayOf ??
    ((date: Date) =>
      new Intl.DateTimeFormat("en-CA", {
        timeZone: options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(date));
  let triggers: TriggerService;
  let chainDriver: ReturnType<typeof createChainDriver> | undefined;
  let stopped = false;
  let startup: ReturnType<RunnerService["start"]> | undefined;
  let suppressInterrupted = false;
  const notifier = createNotifier({
    store: options.store,
    languages: options.languages,
    now,
    send: (notice) => options.notify?.(notice),
  });
  const store = observeStore(options.store, {
    onApproval: notifier.onApproval,
    onWeekly: notifier.onWeekly,
    onSpending: notifier.onSpending,
    onRunState: (id, state) => {
      if (stopped) return;
      const run = options.store.getRun(id);
      if (state === "blocked" && run?.start && run.blockedReason === GATE.notFound) {
        options.store.updateRun(id, {
          blockedReason: "Set up Claude Code in Settings.",
          cause: { code: "agent_not_set_up" },
        });
      }
      let paused = false;
      if (mode === "live" && state === "blocked") {
        try {
          if (options.store.getRun(id)?.blockedReason === STOP.challenge) paused = triggers.pauseByRun(id);
        } catch {
          /* pausing is best effort */
        }
      }
      // A challenge that paused its trigger is told once, by the trigger-paused notice.
      if (!paused) notifier.onRunState(id, state);
      if (!(suppressInterrupted && state === "interrupted")) chainDriver?.onRunState(id, state);
      if (mode === "live" && (state === "done" || state === "failed" || state === "blocked")) triggers.poke();
    },
  });
  const library = createSkillLibrary({
    store,
    home: (options.env ?? process.env).HOME,
    flowdrivenDir: options.skills?.flowdrivenDir,
    scan: options.skills?.scan,
    now,
  });
  const skillHash = (ref: string) =>
    liveSkillHash(ref, {
      home: (options.env ?? process.env).HOME ?? "",
      flowdrivenDir: options.skills?.flowdrivenDir,
    });
  const skillHandlers = createSkillHandlers(library);
  const projectDir = join(options.dataDir, mode === "demo" ? "demo-project" : "project");
  const newId =
    options.newId ?? ((prefix: string) => `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 12)}`);
  const hs =
    mode === "live" && !options.harness
      ? createHarnessService({
          store,
          dataDir: options.dataDir,
          projectDir,
          volumes: options.volumes,
          env: options.env ?? {},
          claudePath: options.claudePath ?? options.agents?.claudePath,
          now,
          dayOf,
          newId,
          scanTimeoutMs: options.scanTimeoutMs,
        })
      : undefined;
  const harness =
    options.harness ??
    hs?.adapter ??
    createDemoHarness({
      runIndex: (runId) =>
        store.listRuns({ flowId: store.getRun(runId)?.flowId }).findIndex((run) => run.id === runId),
    });
  const registry = createAgentRegistry({
    store,
    cwd: options.dataDir,
    env: options.env ?? process.env,
    now,
    claudePath: options.claudePath,
    ...options.agents,
    quotaOf: (id) => wired.keeper.quotaOf(id),
    quotaLines: () => readKeeperSettings(store).quotaLines,
    markChanged: () => options.markChanged?.("agents"),
  });
  const setup = createAgentSetup({
    store,
    cwd: options.dataDir,
    env: options.env ?? process.env,
    now,
    claudePath: options.claudePath,
    ...options.agents,
    markChanged: () => options.markChanged?.("agents"),
  });
  const catalog = options.agents?.catalog ?? AGENT_CATALOG;
  const codexEntry = catalog.find((entry) => entry.id === "codex");
  const rawCodex =
    codexEntry &&
    createCodexAdapter({
      catalog: codexEntry,
      codexPath: () => registry.pathFor("codex"),
      env: () => options.env ?? process.env,
      controlRoot: controlRoot(options.dataDir),
      nowMs: () => now().getTime(),
      allowed: () => (store.getSetting("agentPermission") === "on" ? undefined : "Permission is off."),
      audit: (kind, runId, detail) => store.appendAudit({ at: now().toISOString(), kind, runId, detail }),
      policyFor: (runId) => {
        const run = store.getRun(runId);
        const manifest = run && FlowManifest.safeParse(store.getFlow(run.flowId, run.flowHash)?.manifest);
        if (!run || !manifest?.success || manifest.data.format !== "flowdriven-flow/1.2") return {};
        const confirmation = store.getConfirmation(run.flowId);
        return {
          flowId: run.flowId,
          hash: run.flowHash,
          touches: manifest.data.touches ?? [],
          flowRequirements: run.requirements,
          onItsOwn: confirmation?.hash === run.flowHash ? confirmation.onItsOwn : [],
          grantedFolders: confirmation?.hash === run.flowHash ? (confirmation.pins?.folders ?? {}) : {},
          source: run.start?.source,
          earlierNo: earlierNo(store, runId),
          startedAt: run.startedAt,
        };
      },
      books: {
        grants: createGrantBook(store),
        rules: () => store.listRules(),
      },
      recordRule: (input) => recordRuleUse(store, input),
    });
  const codex = rawCodex && {
    ...rawCodex,
    async runStep(req: Parameters<typeof rawCodex.runStep>[0]) {
      if (req.signal.aborted) return { exit: "interrupted" as const, text: "", outputs: {} };
      if ((await registry.checkSignIn("codex")) !== "signed_in")
        return { exit: "auth" as const, text: "", outputs: {} };
      return rawCodex.runStep(req);
    },
  };
  const chatClaudeAdapter =
    !hs && options.harness?.id !== "claude-code"
      ? createClaudeAdapter({
          claudePath: () => options.claudePath ?? options.agents?.claudePath,
          env: () => options.env ?? {},
          controlRoot: controlRoot(options.dataDir),
          nowMs: () => now().getTime(),
          newId,
          audit: (kind, runId, detail) => {
            try {
              store.appendAudit({ at: now().toISOString(), kind, runId, detail });
            } catch {}
          },
          allowed: () => (store.getSetting("agentPermission") === "on" ? undefined : "Permission is off."),
        })
      : undefined;
  const adapterFor = (agentId: string): HarnessAdapter | undefined => {
    if (options.harness?.id === agentId) return options.harness;
    if (agentId === "claude-code") return hs?.adapter ?? chatClaudeAdapter;
    return agentId === "codex" && registry.pathFor("codex") ? codex : undefined;
  };
  const spending = createSpendingGate({
    store,
    now,
    zone: options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    readBilling:
      options.readBilling ??
      (async (id) => {
        const entry = AGENT_CATALOG.find((candidate) => candidate.id === id);
        const path = registry.pathFor(id);
        if (!entry || !path) return "unknown";
        const status = await signInStatus(entry, path, {
          env: options.env ?? process.env,
          cwd: options.dataDir,
          timeoutMs: options.agents?.timeoutMs,
        });
        return status.state === "needs_login" ? "signed_out" : status.billing;
      }),
  });
  const weekly = createWeekly({ store, now, recheck: () => wired?.keeper.recheck() });
  const allowSpending = (status: ReturnType<typeof spending.check>) => {
    if (status === "paused") throw new SpendingPausedError();
    return status !== "no_cost";
  };
  const checkBeforeCall = (id: string) => {
    // Calls already in progress can finish when the recorded spend reaches the limit.
    const status = spending.checkFresh(id);
    return typeof status === "string" ? allowSpending(status) : status.then(allowSpending);
  };
  const wired = wireKeeper({
    store,
    now,
    harness,
    extra: [codex, chatClaudeAdapter].filter((adapter) => adapter !== undefined),
    ...options.keeper,
    weekly,
    checkBeforeCall,
    markChanged: options.markChanged,
  });
  const engine = createEngine({
    store,
    spending,
    now,
    newId,
    dayOf,
    agentCheck: (agentId) => registry.checkSignIn(agentId),
    permissionCheck: () => store.getSetting("agentPermission") === "on",
    clearNotice: (id) => options.clearNotice?.(id),
    harness: mode === "live" ? wired.harness : harness,
    harnessForRun: (run) => {
      if (!run.agent) return mode === "live" ? wired.harness : harness;
      if (
        options.harness?.id === run.agent.agent ||
        (options.harness?.id === "scripted" && run.agent.agent === "claude-code")
      )
        return mode === "live" ? wired.harness : harness;
      if (mode === "demo" && run.agent.agent === "claude-code" && !options.harness) return harness;
      if (options.harness && run.agent.agent !== "codex") return undefined;
      const adapter = adapterFor(run.agent.agent);
      if (!adapter) return undefined;
      return mode === "live" || run.agent.agent === "codex" ? wired.keptFor(run.agent.agent) : adapter;
    },
    keepAwake:
      options.keepAwake ??
      createKeepAwake({
        platform: process.platform,
        spawn: (cmd, args) => {
          const child = spawn(cmd, args, { stdio: "ignore" });
          child.unref();
          return child;
        },
        onError: () => store.appendAudit({ at: now().toISOString(), kind: "keep_awake_failed", detail: {} }),
      }),
    queue: wired?.keeper,
    ...(hs ? { routeOf: (reqs) => routeAll(reqs, hs.facts()) } : {}),
    readiness: (manifest, context) => {
      if (context?.agent === "codex") {
        if (store.getSetting("agentPermission") !== "on")
          return { ready: false, reason: "Permission is off." };
        if (store.getConfirmation(context.flowId)?.hash !== context.hash)
          return { ready: false, reason: "Confirm this flow before it runs." };
        if (
          manifest.steps.some((step) =>
            ("steps" in step ? step.steps : [step]).some((leaf) =>
              leaf.checks.some((check) => check.type === "command"),
            ),
          )
        )
          return { ready: false, reason: "Codex cannot limit this flow's check commands." };
        return { ready: true };
      }
      return (
        hs?.readiness(manifest, context) ??
        (mode === "demo" ? { ready: true } : { ready: false, reason: "No harness is connected yet." })
      );
    },
  });
  const starts = createStartRule({
    store,
    skillHash,
    engine,
    projectDir,
    now,
    dayOf,
    newId,
    agentAtLimit: (agent) =>
      agentUsage(wired.keeper.quotaOf(agent), now(), readKeeperSettings(store).quotaLines).status ===
      "limited",
    languages: options.languages ?? ["en"],
    zone: options.zone,
    onQuestion: notifier.onQuestion,
    onFlood: notifier.onFlood,
    markChanged: options.markChanged,
  });
  triggers = wireTriggers({
    store,
    skillHash,
    engine,
    starts,
    now,
    projectDir,
    home: homedir(),
    dataDir: options.dataDir,
    dayOf,
    zone: () => options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    every: options.triggers?.every,
    watch: options.triggers?.watch,
    onFlood: notifier.onFlood,
    onPaused: notifier.onPaused,
  });
  const handlerContext: HandlerContext = {
    engine,
    triggers,
    store,
    mode,
    projectDir,
    now,
    harnesses: hs,
    local: (row) => ({
      skill: (req) => {
        const source = skillSource(req.ref, { home: homedir() });
        if (!source) return { state: "missing", detail: "This skill's name is invalid." };
        if (source.kind === "installed") {
          try {
            lstatSync(source.dir);
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT")
              return { state: "missing", detail: `Your Claude Code has no skill ${source.name}.` };
          }
        }
        const result =
          source.kind === "installed"
            ? readSkillFolder(source.dir, source.name)
            : bundledSkill(row.files, source.name);
        return result.ok
          ? {
              state: "ok",
              detail: `Found your skill ${source.name}; its text has ${result.skill.copyText.length.toLocaleString("en-US")} characters.`,
            }
          : { state: "missing", detail: result.reason };
      },
      command: (req) => commandReadiness(req, { path: options.env?.PATH ?? "" }),
      folder: (req) => {
        const result = resolveExtraFolder(req.ref ?? "", { home: homedir(), dataDir: options.dataDir });
        if (!result.ok) return { state: "missing", detail: result.reason };
        const path = visible(result.path, 300);
        if (!result.exists) return { state: "ok", detail: `FlowDriven creates ${path} at the first run.` };
        try {
          if (!statSync(result.path).isDirectory()) throw new Error("not a folder");
        } catch {
          return { state: "missing", detail: "This path is not a folder." };
        }
        if (req.type === "path" && req.access === "read_write") {
          try {
            rmdirSync(mkdtempSync(join(result.path, ".flowdriven-check-")));
          } catch {
            return { state: "missing", detail: "This folder cannot be written." };
          }
        }
        return { state: "ok", detail: `Ready: ${path}.` };
      },
    }),
    ...(hs ? { connectors: () => hs.facts().connectors ?? [] } : {}),
    webCheck:
      options.webCheck ??
      (hs
        ? () => ({
            chromeFlag: hs.facts().chrome === true,
            hostFile: options.env?.HOME
              ? (options.exists ?? existsSync)(nativeHostPath(options.env.HOME))
              : false,
          })
        : undefined),
    capabilities: createCapabilities({
      home: homedir(),
      dataDir: options.dataDir,
      store,
      now,
      facts: () => hs?.facts() ?? { hooks: false, chrome: false },
    }),
    keeper: wired?.keeper,
    weekly,
    harnessIdOf: (name) =>
      name === "Scripted harness" ? "scripted" : name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
  };
  const keptHandlers = createKeptHandlers(handlerContext);
  const decisions = createDecisionHandlers(store, engine, weekly, (id) => options.clearNotice?.(id));
  let chatHandlers: ReturnType<typeof createChatHandlers> | undefined;
  const settings = createSettingsHandlers(
    store,
    now,
    (id) => options.clearNotice?.(id),
    options.languages,
    engine,
    () => chatHandlers?.abortTurns(),
    options.zone,
    {
      raised() {
        spending.raised();
        // A failed check leaves the run paused; the next raise or restart tries again.
        if (startup) engine.recoverSpendingPaused().catch(() => undefined);
      },
    },
  );
  const rules = createRuleHandlers(store, now);
  const runs = createRunHandlers(store, engine, (name) =>
    name === "Scripted harness" ? "scripted" : name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-"),
  );
  const zone = () => options.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const flowReads = createFlowReadHandlers(store, engine, now, zone, skillHash);
  const defaultBrain: Brain = {
    async chat(call) {
      const adapter = catalog.find((entry) => entry.id === call.agent)?.toolFreeChat
        ? adapterFor(call.agent)
        : undefined;
      if (!adapter?.chat) {
        return { exit: "failed", text: "No chat adapter for this agent.", noCall: true };
      }
      const kept = wired.keptFor(adapter.id) ?? adapter;
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      call.signal?.addEventListener("abort", onAbort, { once: true });
      if (call.signal?.aborted) controller.abort();
      try {
        return await (kept.chat ?? adapter.chat)({
          chatId: call.chatId,
          messageId: call.messageId ?? "",
          attempt: call.attempt ?? 1,
          model: call.model,
          schema: call.schema,
          prompt: call.text,
          signal: controller.signal,
          onWait: call.onWait,
          onAdmitted: call.onAdmitted,
          deferSlotRelease: call.deferSlotRelease,
          canCall: call.canCall,
        });
      } finally {
        call.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
  const suppliedBrain = options.brain;
  const brain: Brain = suppliedBrain
    ? {
        async chat(call) {
          const signal = call.signal ?? new AbortController().signal;
          let slot: Slot;
          try {
            slot = await wired.keeper.acquire(
              {
                runId: `chat:${call.chatId}:${call.messageId ?? ""}`,
                stepId: "chat",
                itemKey: "",
                kind: "worker",
                harnessId: call.agent,
                cls: 0,
                underWay: false,
                runStartedAt: now().toISOString(),
                weightMb: defaultWeightMb({ harnessId: call.agent, connectors: 0 }),
              },
              signal,
              call.onWait,
            );
          } catch (error) {
            if (error instanceof KeeperAbortError) return { exit: "interrupted", text: "", noCall: true };
            throw error;
          }
          let releaseAfterUsage = false;
          try {
            if (signal.aborted || call.canCall?.() === false)
              return { exit: "interrupted", text: "", noCall: true };
            const allowed = checkBeforeCall(call.agent);
            if (!(typeof allowed === "boolean" ? allowed : await allowed)) throw new CostNotReportedError();
            if (signal.aborted || call.canCall?.() === false)
              return { exit: "interrupted", text: "", noCall: true };
            if (call.deferSlotRelease) {
              call.deferSlotRelease(() => slot.release());
              releaseAfterUsage = true;
            }
            call.onAdmitted?.();
            return await (typeof suppliedBrain === "function"
              ? suppliedBrain(call)
              : suppliedBrain.chat(call));
          } finally {
            if (!releaseAfterUsage) slot.release();
          }
        },
      }
    : defaultBrain;
  chainDriver = createChainDriver({
    store,
    starts,
    now,
    newId,
    waitingOf: engine.waitingOf,
    getRunView: engine.getRun,
    markChanged: options.markChanged,
  });
  const stopRun = (runId: string) => {
    const result = runs.stop({ runId });
    if (result.changed)
      for (const topic of ["runs", "approvals", "chats", "activity"] as const) options.markChanged?.(topic);
    return result;
  };
  const chats = createChatHandlers({
    store,
    checkSpending: (agent) => spending.checkFresh(agent),
    registry,
    brain,
    skillLibrary: library,
    home: (options.env ?? process.env).HOME ?? homedir(),
    dataDir: options.dataDir,
    volumes: options.volumes,
    skillHome: (options.env ?? process.env).HOME ?? "",
    skillFlowdrivenDir: options.skills?.flowdrivenDir,
    catalog,
    ...(options.effectCatalog ? { effectCatalog: options.effectCatalog } : {}),
    languages: options.languages ?? ["en"],
    now,
    zone,
    every: options.turns?.every,
    newId,
    markChanged: options.markChanged,
    clearNotice: (id) => options.clearNotice?.(id),
    startRequest: starts.request,
    stopRun,
    confirmFlow: createFlowHandlers(store, now, options.dataDir, undefined, skillHash).confirm,
    waitingOf: engine.waitingOf,
    getRunView: engine.getRun,
  });
  chatHandlers = chats;
  const appVersion = (
    JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
  ).version;
  return {
    engine,
    starts,
    chains: chainDriver,
    call: createDispatcher({
      v2: {
        ...keptHandlers,
        "chats.create": (input) => {
          const result = chats.create(input);
          options.markChanged?.("chats");
          return result;
        },
        "chats.list": () => chats.list(),
        "chats.send": (input) => chats.send(input),
        "chats.act": (input) => chats.act(input),
        "chats.setComposer": (input) => chats.setComposer(input),
        "chats.get": (input) => chats.get(input),
        "chats.setAgent": async (input) => {
          const result = await chats.setAgent(input);
          options.markChanged?.("chats");
          return result;
        },
        "chats.delete": (input) => {
          const result = chats.delete(input);
          options.markChanged?.("chats");
          options.markChanged?.("activity");
          return result;
        },
        "agents.list": async () => mapAgents(await registry.list()),
        "agents.setUp": async ({ agentId }) => {
          await registry.list();
          const result = await setup.setUp(agentId);
          if (result.error) {
            if (result.error === "agent_not_ready")
              throw new RunnerError("not_allowed", "Agent is not ready.");
            const code =
              result.error === "agent_unknown"
                ? "not_found"
                : result.error === "setup_running"
                  ? "conflict"
                  : "unavailable";
            throw new RunnerError(code, "Agent setup unavailable.", { reason: result.error });
          }
          options.markChanged?.("settings");
          const agent = mapAgents(await registry.list()).find((item) => item.id === agentId);
          if (!agent) throw new RunnerError("not_found", "Agent not found.", { reason: "agent_unknown" });
          return agent;
        },
        "agents.signIn": async ({ agentId }) => {
          await registry.list();
          const result = await setup.signIn(agentId);
          if (result.error)
            throw new RunnerError(
              result.error === "agent_unknown"
                ? "not_found"
                : result.error === "setup_running"
                  ? "conflict"
                  : "not_allowed",
              "Agent sign-in unavailable.",
              { reason: result.error },
            );
          const agent = mapAgents(await registry.list()).find((item) => item.id === agentId);
          if (!agent) throw new RunnerError("not_found", "Agent not found.", { reason: "agent_unknown" });
          return agent;
        },
        "agents.models": async ({ agentId }) => {
          const result = await registry.models(agentId);
          if (result.error)
            throw new RunnerError(
              result.error === "agent_unknown" ? "not_found" : "not_allowed",
              "Agent models unavailable.",
              { reason: result.error },
            );
          return result.list;
        },
        "skills.list": () => skillHandlers.list(),
        "skills.makeFlow": (input) => chats.makeFromSkill(input),
        "agents.rescan": async () => {
          library.rescan();
          options.markChanged?.("skills");
          const result = await registry.rescan();
          if (result.agents.some((agent) => agent.id === "claude-code" && agent.state === "ready"))
            await hs?.rescan();
          return { ...result, agents: mapAgents(result.agents) };
        },
        "flows.list": flowReads.list,
        "flows.get": flowReads.get,
        "flows.import": flowReads.import,
        "flows.setSchedule": (input) => {
          const result = createScheduleHandlers(store, now, zone, starts, skillHash).set(input);
          options.markChanged?.("flows");
          return result;
        },
        "flows.tryNextRun": (input) =>
          createScheduleHandlers(store, now, zone, starts, skillHash).tryNext(input),
        "flows.start": (input, { caller }) => {
          const source = caller === "tool" ? "tool" : caller === "phone" ? "phone" : input.source;
          const context =
            input.source === "again" && caller === "window" ? { fromRunId: input.fromRunId } : {};
          return starts.request(input.flowId, source, context);
        },
        "flows.confirm": (input) =>
          createFlowHandlers(
            store,
            now,
            options.dataDir,
            (flowId, _hash, pending, given) => {
              chainDriver?.continueConfirmed(flowId, pending, given);
            },
            skillHash,
          ).confirm(input),
        "flows.delete": (input) => {
          const result = createFlowDeleteHandler(store, engine, now, (id) => options.clearNotice?.(id))(
            input,
          );
          for (const topic of ["flows", "rules", "runs", "approvals", "chats", "activity", "skills"] as const)
            options.markChanged?.(topic);
          return result;
        },
        "rules.list": rules.list,
        "rules.revoke": rules.revoke,
        "approvals.list": decisions.list,
        "approvals.resolve": decisions.resolve,
        "approvals.resolveSimilar": decisions.resolveSimilar,
        "approvals.answer": decisions.answer,
        "audit.list": createAuditHandler(store),
        "activity.summary": createActivityHandler(store, engine),
        "runs.list": runs.list,
        "runs.status": runs.status,
        "runs.export": runs.export,
        "runs.resume": async ({ runId }) => {
          const original = store.getRun(runId);
          if (!original) throw new RunnerError("not_found", "Run not found.");
          if (store.getSetting("agentPermission") !== "on")
            throw new RunnerError("not_allowed", "Permission is off.", { reason: "permission_off" });
          if (store.getFlowHead(original.flowId)?.deletedAt)
            throw new RunnerError("not_allowed", "Flow was deleted.", { reason: "flow_deleted" });
          try {
            const begun = engine.beginResume(runId);
            const result = await (begun.ready ??
              Promise.resolve({ outcome: "resumed" as const, run: begun.run }));
            const row = result.run;
            const hash = store.getFlowHead(row.flowId)?.headHash ?? store.getFlow(row.flowId)?.hash;
            return {
              outcome: result.outcome,
              run: toRunSummary(row, row.flowName ?? row.flowId, undefined, undefined, undefined, hash),
            };
          } catch (error) {
            if (error instanceof EngineError && error.reason === "flow_deleted")
              throw new RunnerError("not_allowed", "Flow was deleted.", { reason: "flow_deleted" });
            throw error;
          }
        },
        "runs.report": runs.report,
        "runs.stop": (input) => stopRun(input.runId),
        "settings.get": settings.get,
        "settings.update": async (input) => {
          if (input.patch.mainAgent) {
            const models = await registry.models(input.patch.mainAgent.agent);
            if (models.error)
              throw new RunnerError("not_allowed", "Agent is not ready.", { reason: "agent_not_ready" });
            if (!models.list.some((model) => model.id === input.patch.mainAgent?.model))
              throw new RunnerError("invalid_input", "Unknown model.", { reason: "model_unknown" });
          }
          return settings.update(input);
        },
        "search.query": createSearchHandler(store),
        "runner.info": () => ({
          contractVersion: CONTRACT_VERSION,
          appVersion,
          storeVersion: store.schemaVersion(),
          mode,
        }),
      },
      audit: (kind, detail) => {
        try {
          store.appendAudit({ at: now().toISOString(), kind, detail });
        } catch {}
      },
    }),
    knows: (name) => Object.hasOwn(operations, name),
    start() {
      if (startup) return startup;
      prepareDataDir(projectDir);
      chats.recoverTurns();
      const runRecovery = () => {
        suppressInterrupted = true;
        let recovery: ReturnType<Engine["beginRecover"]>;
        try {
          recovery = engine.beginRecover();
        } finally {
          queueMicrotask(() => {
            suppressInterrupted = false;
          });
        }
        if (!stopped) {
          const reported = new Set<string>();
          for (const run of recovery.interrupted) {
            reported.add(run.id);
            chainDriver?.onInterrupted(run.id);
          }
          for (const run of store.listRuns({ state: "interrupted" })) {
            if (!reported.has(run.id)) chainDriver?.onInterrupted(run.id);
          }
          for (const run of store.listRuns({ state: "done" })) {
            chainDriver?.onStartupDone(run.id);
          }
        }
        return recovery;
      };
      const settled = hs
        ? hs.start().settled.then(async () => {
            try {
              const recovery = runRecovery();
              triggers.start();
              await recovery.settled;
            } catch {}
          })
        : (() => {
            const recovery = runRecovery();
            if (mode === "live") triggers.start();
            return recovery.settled;
          })();
      if (mode === "demo") {
        const demo = demoFlow();
        engine.registerFlow(demo.manifest, DEMO_HASH, demo.files);
      }
      startup = { settled: Promise.all([settled, registry.list()]) };
      return startup;
    },
    stop: () => {
      stopped = true;
      chats.stop();
      wired.keeper.stop();
      chatClaudeAdapter?.stop?.();
      triggers.stop();
      setup.stop();
      registry.stop();
      codex?.stop?.();
      chatClaudeAdapter?.stop?.();
      engine.shutdown();
      hs?.stop();
    },
  };
}
