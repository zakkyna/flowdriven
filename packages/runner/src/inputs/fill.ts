import { hasHiddenText, type InputDeclV12, LONGTEXT_MAX, type Value } from "@flowdriven/sdk";
import { normalizeDecl, parseValue } from "./parse.ts";
import type {
  FillOptions,
  FillResult,
  InputProblemEntry,
  ParseContext,
  ParseInputDecl,
  TypedValue,
} from "./types.ts";

const MAX_DURATION_MINUTES = 16 * 60;

function acceptStoredValue(decl: InputDeclV12, value: TypedValue, ctx: ParseContext): TypedValue | undefined {
  if (value.type !== decl.type) return undefined;
  switch (decl.type) {
    case "date":
    case "time":
    case "secret_ref":
      return undefined;
    case "choice":
      return typeof value.value === "string" && decl.choices?.some((c) => c.key === value.value)
        ? { type: "choice", value: value.value }
        : undefined;
    case "duration":
      return typeof value.value === "number" &&
        Number.isFinite(value.value) &&
        value.value > 0 &&
        value.value <= MAX_DURATION_MINUTES
        ? { type: "duration", value: value.value }
        : undefined;
    case "number":
      return typeof value.value === "number" &&
        Number.isFinite(value.value) &&
        (decl.min === undefined || value.value >= decl.min) &&
        (decl.max === undefined || value.value <= decl.max)
        ? { type: "number", value: value.value }
        : undefined;
    case "bool":
      return typeof value.value === "boolean" ? { type: "bool", value: value.value } : undefined;
    case "list<text>":
      return Array.isArray(value.value) &&
        value.value.length > 0 &&
        value.value.every(
          (item) =>
            typeof item === "string" &&
            !hasHiddenText(item) &&
            item.trim().length > 0 &&
            item.length <= LONGTEXT_MAX,
        )
        ? { type: "list<text>", value: [...value.value] }
        : undefined;
    case "text":
    case "longtext":
    case "url":
    case "file":
    case "folder": {
      if (typeof value.value !== "string") return undefined;
      const parsed = parseValue(decl, value.value, ctx);
      return parsed.ok ? parsed.value : undefined;
    }
  }
}

function resolveDefault(decl: InputDeclV12, ctx: ParseContext): TypedValue | undefined {
  if (decl.default === undefined) return undefined;
  if (decl.type === "date" && decl.default === "today") {
    const parsed = parseValue(decl, "today", ctx);
    return parsed.ok ? parsed.value : undefined;
  }
  if (decl.type === "time" && decl.default === "now") {
    const parsed = parseValue(decl, "now", ctx);
    return parsed.ok ? parsed.value : undefined;
  }
  if (decl.type === "number" && typeof decl.default === "number") {
    return acceptStoredValue(decl, { type: "number", value: decl.default }, ctx);
  }
  if (decl.type === "duration" && typeof decl.default === "number") {
    return acceptStoredValue(decl, { type: "duration", value: decl.default }, ctx);
  }
  if (decl.type === "bool" && typeof decl.default === "boolean") {
    return { type: "bool", value: decl.default };
  }
  if (decl.type === "list<text>" && Array.isArray(decl.default)) {
    return acceptStoredValue(decl, { type: "list<text>", value: decl.default as string[] }, ctx);
  }
  if (typeof decl.default === "string") {
    const parsed = parseValue(decl, decl.default, ctx);
    return parsed.ok ? parsed.value : undefined;
  }
  return undefined;
}

export function fillInputs(decls: readonly ParseInputDecl[], options: FillOptions): FillResult {
  const given = options.given ?? {};
  const rememberedRows = (options.remembered ?? []).filter(
    (r) => r.kind === undefined || r.kind === "remember",
  );
  const lastRows = options.last?.filter((r) => r.kind === undefined || r.kind === "last");

  const values: Record<string, TypedValue> = {};
  const missing: string[] = [];
  const invalid: InputProblemEntry[] = [];
  const dropped: InputProblemEntry[] = [];

  for (const rawDecl of decls) {
    const decl = normalizeDecl(rawDecl);

    if (Object.hasOwn(given, decl.id) && given[decl.id] !== undefined) {
      const parsed = parseValue(decl, given[decl.id], options.ctx);
      if (parsed.ok) {
        values[decl.id] = parsed.value;
        continue;
      }
      if (!decl.required && parsed.problem === "empty") {
        // Treat empty optional input as absent and fall through to remembered/default.
      } else if (decl.required) {
        invalid.push({
          inputId: decl.id,
          problem: parsed.problem,
          ...(parsed.params ? { params: parsed.params } : {}),
        });
        continue;
      } else {
        dropped.push({
          inputId: decl.id,
          problem: parsed.problem,
          ...(parsed.params ? { params: parsed.params } : {}),
        });
        continue;
      }
    }

    if (decl.type !== "date" && decl.type !== "time" && decl.type !== "secret_ref") {
      let blockedByOutsideLast = false;
      if (lastRows !== undefined) {
        const lastRow = lastRows.find((r) => r.inputId === decl.id);
        if (lastRow) {
          if (lastRow.outside) {
            blockedByOutsideLast = true;
          } else {
            const valid = acceptStoredValue(decl, lastRow.value, options.ctx);
            if (valid) {
              values[decl.id] = valid;
              continue;
            }
          }
        }
      }

      if (!blockedByOutsideLast && decl.remember) {
        const remRow = rememberedRows.find((r) => r.inputId === decl.id);
        if (remRow && !remRow.outside) {
          const valid = acceptStoredValue(decl, remRow.value, options.ctx);
          if (valid) {
            values[decl.id] = valid;
            continue;
          }
        }
      }
    }

    const def = resolveDefault(decl, options.ctx);
    if (def) {
      values[decl.id] = def;
      continue;
    }

    if (decl.required) {
      missing.push(decl.id);
    }
  }

  return { values, missing, invalid, dropped };
}

export function toRunInputs(values: Record<string, TypedValue>): Record<string, Value> {
  return Object.fromEntries(Object.entries(values).map(([id, typed]) => [id, typed.value]));
}
