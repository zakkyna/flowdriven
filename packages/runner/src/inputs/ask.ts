import type { InputDeclV12 } from "@flowdriven/sdk";
import { normalizeDecl } from "./parse.ts";
import type { FillResult, ParseInputDecl, RememberedInputRow, TypedValue } from "./types.ts";

type Flow = { id: string; name: string; inputs: readonly ParseInputDecl[] };
type Options = {
  questionId: string;
  canUseLast: boolean;
  remembered: readonly RememberedInputRow[];
  given?: Record<string, unknown>;
  outsideInputs?: readonly string[];
};

export function display(decl: InputDeclV12, value: TypedValue): string {
  if (decl.type === "duration" && typeof value.value === "number") {
    const hours = Math.floor(value.value / 60);
    const minutes = value.value % 60;
    return [hours ? `${hours}h` : "", minutes ? `${minutes}m` : ""].filter(Boolean).join(" ");
  }
  if (decl.type === "number" && typeof value.value === "number") {
    const text = String(value.value);
    if (/e/i.test(text)) {
      const [mantissa = "0", exponent = "0"] = text.split(/e/i);
      const digits = mantissa.replace("-", "").replace(".", "");
      const decimal =
        (mantissa.replace("-", "").indexOf(".") < 0
          ? mantissa.replace("-", "").length
          : mantissa.replace("-", "").indexOf(".")) + Number(exponent);
      const unsigned =
        decimal <= 0
          ? `0.${"0".repeat(-decimal)}${digits}`
          : decimal >= digits.length
            ? `${digits}${"0".repeat(decimal - digits.length)}`
            : `${digits.slice(0, decimal)}.${digits.slice(decimal)}`;
      return `${value.value < 0 ? "-" : ""}${unsigned}`;
    }
    return text;
  }
  if (Array.isArray(value.value))
    return value.value
      .map((item) => (/[,"]/.test(item) ? `"${item.replaceAll('"', '""')}"` : item))
      .join(", ");
  if (decl.type === "choice")
    return decl.choices?.find((choice) => choice.key === value.value)?.label ?? String(value.value);
  return Array.isArray(value.value) ? value.value.join(", ") : String(value.value);
}

/** A field that was filled from outside text says so: the person has to read it before it counts as theirs. */
export function buildForm(
  flow: Flow,
  result: FillResult,
  questionId: string,
  outsideInputs: readonly string[] = [],
) {
  return {
    type: "form" as const,
    state: "open" as const,
    flowId: flow.id,
    name: flow.name,
    questionId,
    fields: flow.inputs.map((raw) => {
      const decl = normalizeDecl(raw);
      const value = decl.type === "secret_ref" ? undefined : result.values[decl.id];
      return {
        inputId: decl.id,
        label: decl.label,
        type: decl.type,
        required: decl.required,
        ...(decl.ask ? { ask: decl.ask } : {}),
        ...(decl.example ? { example: decl.example } : {}),
        ...(decl.choices ? { choices: decl.choices } : {}),
        ...(value ? { value: display(decl, value) } : {}),
        ...(value && outsideInputs.includes(decl.id) ? { outside: true as const } : {}),
      };
    }),
  };
}

export function buildAsk(flow: Flow, result: FillResult, options: Options) {
  const decls = flow.inputs.map(normalizeDecl);
  const absent = new Set([...result.missing, ...result.invalid.map((entry) => entry.inputId)]);
  if (decls.some((decl) => absent.has(decl.id) && (decl.type === "file" || decl.type === "folder")))
    return buildForm(flow, result, options.questionId, options.outsideInputs);
  const remembered: string[] = [];
  const known = decls.flatMap((decl) => {
    const value = result.values[decl.id];
    if (!value || decl.type === "secret_ref") return [];
    const row = options.remembered.find(
      (item) =>
        item.inputId === decl.id &&
        !item.outside &&
        (item.kind === undefined || item.kind === "remember") &&
        JSON.stringify(item.value) === JSON.stringify(value),
    );
    const given = Object.hasOwn(options.given ?? {}, decl.id);
    if (!given && !row) return [];
    const text = display(decl, value);
    if (!given && row) {
      const oneLine = text.replace(/\s+/g, " ").trim();
      remembered.push(oneLine.length > 80 ? `${oneLine.slice(0, 79)}…` : oneLine);
    }
    return [{ label: decl.label, text }];
  });
  let reminder = "";
  for (const item of remembered) {
    const next = reminder ? `${reminder}, ${item}` : item;
    if (next.length > 400) {
      reminder = `${reminder.slice(0, 397).trimEnd()}, …`;
      break;
    }
    reminder = next;
  }
  return {
    type: "inputs_ask" as const,
    state: "open" as const,
    flowId: flow.id,
    name: flow.name,
    questionId: options.questionId,
    missing: decls
      .filter((decl) => absent.has(decl.id))
      .map((decl) => {
        const problem = result.invalid.find((entry) => entry.inputId === decl.id);
        return {
          inputId: decl.id,
          label: decl.label,
          type: decl.type,
          ...(decl.ask ? { ask: decl.ask } : {}),
          ...(decl.example ? { example: decl.example } : {}),
          ...(decl.choices ? { choices: decl.choices } : {}),
          ...(problem
            ? { problem: problem.problem, ...(problem.params ? { params: problem.params } : {}) }
            : {}),
        };
      }),
    known,
    ...(remembered.length
      ? { lastTime: { key: "inputs.lastTime" as const, params: { values: reminder } } }
      : {}),
    canUseLast: options.canUseLast,
  };
}
