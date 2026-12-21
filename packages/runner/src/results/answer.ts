import type { FlowManifest, InputDeclV12, Result, Value } from "@flowdriven/sdk";
import { normalizeDecl } from "../inputs/parse.ts";
import { hasSkippedDecision } from "../rules/decisions.ts";
import type { ChatRow, RunRow, StepRow, Store } from "../storage.ts";
import { decisionLines } from "./report-lines.ts";

export type LineLike = {
  key: string;
  params?: Record<string, string | number>;
  outside?: true;
};

export type TypedValueType =
  | "text"
  | "longtext"
  | "number"
  | "bool"
  | "date"
  | "time"
  | "duration"
  | "choice"
  | "url"
  | "file"
  | "folder"
  | "secret_ref"
  | "list<text>";

export type TypedValueLike = {
  type: TypedValueType;
  value: string | number | boolean | string[];
};

function isTypedValue(raw: unknown): raw is TypedValueLike {
  return (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "type" in raw &&
    "value" in raw &&
    typeof (raw as { type: unknown }).type === "string"
  );
}

function toTypedInputValue(decl: InputDeclV12, raw: Value): TypedValueLike | undefined {
  if (decl.type === "secret_ref") return undefined;
  if (isTypedValue(raw)) {
    return raw.type === decl.type ? raw : undefined;
  }
  switch (decl.type) {
    case "number":
    case "duration":
      return typeof raw === "number" && Number.isFinite(raw) ? { type: decl.type, value: raw } : undefined;
    case "bool":
      return typeof raw === "boolean" ? { type: "bool", value: raw } : undefined;
    case "list<text>":
      return Array.isArray(raw) && raw.every((item) => typeof item === "string")
        ? { type: "list<text>", value: [...raw] }
        : undefined;
    case "text":
    case "longtext":
    case "date":
    case "time":
    case "choice":
    case "url":
    case "file":
    case "folder":
      return typeof raw === "string" ? { type: decl.type, value: raw } : undefined;
  }
}

/** Picks the answer template lines in the run's language with English fallback. */
export function pickAnswerLines(result: Result | undefined, language: string): string[] {
  if (!result || result.kind !== "chat" || !result.answer) return [];
  if (Array.isArray(result.answer)) return [...result.answer];
  if (Object.hasOwn(result.answer, language)) {
    const localized = result.answer[language];
    if (localized) return [...localized];
  }
  if (Object.hasOwn(result.answer, "en")) {
    const english = result.answer.en;
    if (english) return [...english];
  }
  const first = Object.values(result.answer)[0];
  return first ? [...first] : [];
}

/** Collects typed run inputs overlaid with non-json leaf step outputs as raw text values. */
export function collectAnswerValues(
  run: RunRow,
  manifest: FlowManifest,
  steps: readonly StepRow[],
): Record<string, TypedValueLike> {
  const values: Record<string, TypedValueLike> = {};
  const inputIds = new Set<string>();

  for (const rawDecl of manifest.inputs) {
    const decl = normalizeDecl(rawDecl);
    inputIds.add(decl.id);
    if (!Object.hasOwn(run.inputs, decl.id)) continue;
    const raw = run.inputs[decl.id];
    if (raw === undefined) continue;
    const typed = toTypedInputValue(decl, raw);
    if (typed) values[decl.id] = typed;
  }

  for (const step of manifest.steps) {
    if (!("do" in step)) continue;
    const row = steps.find((candidate) => candidate.stepId === step.id && candidate.itemKey === "");
    if (!row || row.state === "skipped") continue;
    const declared = new Map(step.outputs.map((output) => [output.id, output.type]));
    for (const [id, val] of Object.entries(row.outputs)) {
      if (inputIds.has(id)) continue;
      if (declared.get(id) === "json") continue;
      if (
        typeof val === "string" ||
        (typeof val === "number" && Number.isFinite(val)) ||
        typeof val === "boolean"
      ) {
        values[id] = { type: "text", value: String(val) };
      }
    }
  }

  return values;
}

function resolveMainAgent(store: Store): { agent: string; model: string } {
  const main = store.getSetting("mainAgent");
  if (
    main &&
    typeof main === "object" &&
    !Array.isArray(main) &&
    typeof main.agent === "string" &&
    typeof main.model === "string"
  ) {
    return { agent: main.agent, model: main.model };
  }
  return { agent: "claude-code", model: "claude-sonnet-5-5" };
}

function collectPlaceholderKeys(lines: readonly string[]): Set<string> {
  const keys = new Set<string>();
  for (const line of lines) {
    for (const match of line.matchAll(/\{([^{}]+)\}/g)) {
      const key = match[1];
      if (!key) continue;
      keys.add(key);
      if (key.startsWith("outputs.")) keys.add(key.slice(8));
    }
  }
  return keys;
}

function ensureResultChat(
  store: Store,
  run: RunRow,
  manifest: FlowManifest,
  language: string,
  at: string,
  deps: { newId: (prefix: string) => string },
): ChatRow {
  const existing = run.start?.chatId ? store.getChat(run.start.chatId) : undefined;
  if (existing) {
    store.putChat({ ...existing, updatedAt: at });
    return existing;
  }
  const flowName = (run.flowName ?? store.getFlowHead(run.flowId)?.name ?? manifest.name).slice(0, 200);
  const main = resolveMainAgent(store);
  const storedLang = store.getSetting("language");
  const chatLang = typeof storedLang === "string" ? storedLang : language;
  const chat: ChatRow = {
    id: deps.newId("chat"),
    title: flowName,
    titleSource: "flowdriven",
    createdAt: at,
    updatedAt: at,
    from: "flowdriven",
    language: chatLang,
    languageSource: "app",
    agent: main.agent,
    model: main.model,
    agentSource: "main_default",
    subject: { kind: "flow", flowId: run.flowId },
  };
  store.putChat(chat);
  return chat;
}

/** Posts a finished run's chat result or report notice and records `run.result`. */
export function postRunResult(
  store: Store,
  run: RunRow,
  manifest: FlowManifest,
  deps: { now: () => Date; newId: (prefix: string) => string },
): void {
  if (run.result) return;
  const at = run.endedAt ?? deps.now().toISOString();
  const resultSpec = manifest.format === "flowdriven-flow/1.2" ? manifest.result : undefined;
  const kind = resultSpec?.kind === "chat" ? "chat" : "report";

  if (kind === "report") {
    if (run.start?.chainId) {
      store.updateRun(run.id, { result: { kind: "report" } });
      return;
    }
    const chat = run.start?.chatId ? store.getChat(run.start.chatId) : undefined;
    if (!chat) {
      store.updateRun(run.id, { result: { kind: "report" } });
      return;
    }
    const messageId = deps.newId("msg");
    const seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
    store.putMessage({
      id: messageId,
      chatId: chat.id,
      seq,
      at,
      role: "flowdriven",
      kind: "line",
      outside: false,
      language: run.language ?? chat.language,
      line: { key: "chat.reportInActivity" },
    });
    store.putChat({ ...chat, updatedAt: at });
    store.updateRun(run.id, { result: { kind: "report", chatId: chat.id, messageId } });
    return;
  }

  const language = run.language ?? "en";
  const skippedLines = (run.decisionLines ?? []).filter(
    (line) => line.key === "report.youSaidNo" || line.key === "report.stoppedBeforeAnswer",
  );
  if (hasSkippedDecision(store, run.id) || skippedLines.length > 0) {
    const linesToPost =
      skippedLines.length > 0
        ? skippedLines
        : decisionLines(
            store
              .listApprovals({ runId: run.id })
              .filter((row) => row.state === "rejected" || row.state === "expired"),
          );
    if (linesToPost.length > 0) {
      const chat = ensureResultChat(store, run, manifest, language, at, deps);
      let seq = store.listMessages(chat.id).at(-1)?.seq ?? 0;
      for (const line of linesToPost) {
        seq += 1;
        store.putMessage({
          id: deps.newId("msg"),
          chatId: chat.id,
          seq,
          at,
          role: "flowdriven",
          kind: "line",
          outside: line.outside === true,
          language,
          line,
        });
      }
      store.updateRun(run.id, { result: { kind: "chat", chatId: chat.id } });
    } else {
      store.updateRun(run.id, { result: { kind: "chat" } });
    }
    return;
  }

  const lines = pickAnswerLines(resultSpec, language);
  if (lines.length === 0) {
    store.updateRun(run.id, { result: { kind: "chat" } });
    return;
  }

  const steps = store.listSteps(run.id);
  const values = collectAnswerValues(run, manifest, steps);
  const stepOutside = steps.some((step) => step.outside === true);
  const usedKeys = collectPlaceholderKeys(lines);
  const outsideInputIds = new Set<string>(run.outsideInputs ?? []);
  for (const row of store.listRemembered(run.flowId)) {
    if (row.runId === run.id && row.outside) outsideInputIds.add(row.inputId);
  }
  const inputOutside = [...usedKeys].some((key) => outsideInputIds.has(key) && Object.hasOwn(values, key));
  const outside = stepOutside || inputOutside;

  const chat = ensureResultChat(store, run, manifest, language, at, deps);

  const messageId = deps.newId("msg");
  const seq = (store.listMessages(chat.id).at(-1)?.seq ?? 0) + 1;
  store.putMessage({
    id: messageId,
    chatId: chat.id,
    seq,
    at,
    role: "flowdriven",
    kind: "result",
    outside,
    language,
    result: { runId: run.id, lines, values },
  });
  store.updateRun(run.id, { result: { kind: "chat", chatId: chat.id, messageId } });
}
