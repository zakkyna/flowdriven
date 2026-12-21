import type { InputDeclV12, Value } from "@flowdriven/sdk";
import type { RememberedAnswer, Store } from "../storage.ts";
import { normalizeDecl } from "./parse.ts";
import type { ParseInputDecl, RememberedInputRow, TypedValue } from "./types.ts";

const NON_REMEMBERED_TYPES = new Set(["date", "time", "secret_ref"]);

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function isTypedValue(raw: unknown): raw is TypedValue {
  return (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "type" in raw &&
    "value" in raw &&
    typeof (raw as { type: unknown }).type === "string"
  );
}

function toTypedValue(decl: InputDeclV12, raw: TypedValue | Value): TypedValue | undefined {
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
    case "date":
    case "time":
    case "secret_ref":
      return undefined;
    case "text":
    case "longtext":
    case "choice":
    case "url":
    case "file":
    case "folder":
      return typeof raw === "string" ? { type: decl.type, value: raw } : undefined;
  }
}

export function rememberStore(store: Store) {
  return {
    save: (row: RememberedAnswer) => store.putRemembered(row),
    read: (flowId: string) => store.listRemembered(flowId),
    delete: (flowId: string, kind: RememberedAnswer["kind"], inputId: string) =>
      store.deleteRemembered(flowId, kind, inputId),
  };
}

export function rememberedFrom(
  decls: readonly ParseInputDecl[],
  values: Record<string, TypedValue>,
): Record<string, TypedValue> {
  const out: Record<string, TypedValue> = {};
  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);
    if (!decl.remember || NON_REMEMBERED_TYPES.has(decl.type)) continue;
    const value = Object.hasOwn(values, decl.id) ? values[decl.id] : undefined;
    if (value !== undefined) out[decl.id] = value;
  }
  return out;
}

export function lastFrom(
  decls: readonly ParseInputDecl[],
  values: Record<string, TypedValue>,
): Record<string, TypedValue> {
  const out: Record<string, TypedValue> = {};
  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);
    if (NON_REMEMBERED_TYPES.has(decl.type)) continue;
    const value = Object.hasOwn(values, decl.id) ? values[decl.id] : undefined;
    if (value !== undefined) out[decl.id] = value;
  }
  return out;
}

export function isValueOutside(
  value: TypedValue,
  options: { hasOutsideContext: boolean; personMessage?: string; fromForm?: boolean; decl?: ParseInputDecl },
): boolean {
  if (options.fromForm || !options.hasOutsideContext) return false;
  const msg = options.personMessage === undefined ? "" : normalizeText(options.personMessage);
  if (msg === "") return true;

  if (Array.isArray(value.value)) {
    return !value.value.every((item) => {
      const normalized = normalizeText(item);
      return normalized !== "" && msg.includes(normalized);
    });
  }

  if (typeof value.value === "string") {
    const normalized = normalizeText(value.value);
    if (normalized !== "" && msg.includes(normalized)) return false;
    if (value.type === "choice" && options.decl) {
      const decl = normalizeDecl(options.decl);
      const choice = decl.choices?.find((item) => item.key === value.value);
      const label = choice ? normalizeText(choice.label) : "";
      if (label !== "" && msg.includes(label)) return false;
    }
    return true;
  }

  return !msg.includes(normalizeText(String(value.value)));
}

export function findOutsideInputs(
  decls: readonly ParseInputDecl[],
  values: Record<string, TypedValue>,
  options: { hasOutsideContext: boolean; personMessage?: string; fromForm?: boolean },
): string[] {
  const outsideIds: string[] = [];
  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);
    const value = Object.hasOwn(values, decl.id) ? values[decl.id] : undefined;
    if (value && isValueOutside(value, { ...options, decl })) {
      outsideIds.push(decl.id);
    }
  }
  return outsideIds;
}

export function canUseLast(decls: readonly ParseInputDecl[], rows: readonly RememberedInputRow[]): boolean {
  const lastRows = rows.filter((r) => r.kind === undefined || r.kind === "last");
  let appliedCount = 0;

  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);
    if (decl.type === "date" || decl.type === "time") continue;
    if (decl.type === "secret_ref") {
      if (decl.required) return false;
      continue;
    }
    const row = lastRows.find((r) => r.inputId === decl.id);
    if (row) {
      if (row.outside) return false;
      const typeValid =
        row.value.type === decl.type &&
        (decl.type !== "choice" ||
          (typeof row.value.value === "string" &&
            Boolean(decl.choices?.some((choice) => choice.key === row.value.value))));
      if (typeValid) {
        appliedCount += 1;
      } else if (decl.required) {
        return false;
      }
    } else if (decl.required) {
      return false;
    }
  }

  return appliedCount > 0;
}

export function saveRememberedAtStart(
  store: Store,
  flowId: string,
  decls: readonly ParseInputDecl[],
  inputs: Record<string, TypedValue | Value>,
  options: { runId: string; savedAt: string; outsideInputs?: readonly string[] },
): void {
  if (decls.length === 0) return;
  const rem = rememberStore(store);
  for (const existing of rem.read(flowId)) {
    if (existing.kind === "last") {
      rem.delete(flowId, "last", existing.inputId);
    }
  }
  const outsideSet = new Set(options.outsideInputs ?? []);
  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);
    if (NON_REMEMBERED_TYPES.has(decl.type)) continue;
    if (!Object.hasOwn(inputs, decl.id)) continue;
    const raw = inputs[decl.id];
    if (raw === undefined) continue;
    const typed = toTypedValue(decl, raw);
    if (!typed) continue;
    const base = {
      flowId,
      inputId: decl.id,
      value: typed,
      outside: outsideSet.has(decl.id),
      savedAt: options.savedAt,
      runId: options.runId,
    };
    rem.save({ ...base, kind: "last" });
    if (decl.remember) {
      rem.save({ ...base, kind: "remember" });
    }
  }
}
