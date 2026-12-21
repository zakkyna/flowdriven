import type { CardView } from "@flowdriven/contracts";
import { t } from "../../i18n/t";

type AskCard = Extract<CardView, { type: "inputs_ask" }>;
type Missing = AskCard["missing"][number];

export function problemLine(
  input: Missing,
): { key: string; params?: Record<string, string | number> } | undefined {
  const { problem, type, label, ask, example, params } = input;
  if (!problem) return undefined;
  if (problem === "hidden_characters") return { key: "inputs.hidden" };
  if (problem === "too_long_text") return { key: "inputs.tooLong" };
  if (type === "date" && (problem === "unreadable" || problem === "empty"))
    return { key: "inputs.dateProblem" };
  if (type === "duration") {
    if (problem === "zero") return { key: "inputs.durationZero" };
    if (problem === "too_long") return { key: "inputs.durationLong" };
    if (problem === "unreadable" || problem === "empty") {
      if (example) return { key: "inputs.durationUnreadable", params: { ask: ask ?? "", example } };
      return ask
        ? { key: "inputs.ownAsk", params: { ask: ask.replace(/\?$/, "") } }
        : { key: "inputs.durationEmpty" };
    }
  }
  if (type === "number" && problem === "out_of_range") {
    if (params?.min !== undefined && params.max !== undefined)
      return { key: "inputs.numberRange", params: { min: params.min, max: params.max } };
    if (params?.min !== undefined) return { key: "inputs.numberMin", params: { min: params.min } };
    if (params?.max !== undefined) return { key: "inputs.numberMax", params: { max: params.max } };
  }
  if (problem === "empty" || problem === "unreadable") {
    if (ask) return { key: "inputs.ownAsk", params: { ask: ask.replace(/\?$/, "") } };
    return {
      key:
        type === "file" || type === "folder" || type === "choice" ? "chat.chooseLabel" : "chat.fillInLabel",
      params: { label },
    };
  }
  return undefined;
}

export function buildQuestion(card: AskCard, language: string) {
  if (!card.missing.length) return undefined;
  const join = (items: string[]) => {
    if (items.length < 2) return items[0] ?? "";
    const values = { first: items.slice(0, -1).join(", "), last: items.at(-1) ?? "" };
    return items.length === 2 ? t("inputs.andTwo", values, language) : t("inputs.and", values, language);
  };
  const sentences: string[] = [];
  for (const item of card.missing) {
    const line = problemLine(item);
    if (line) sentences.push(t(line.key as Parameters<typeof t>[0], line.params, language));
  }
  const withoutProblem = card.missing.filter((item) => !problemLine(item));
  const asks = withoutProblem.flatMap((item) => (item.ask ? [item.ask.replace(/\?$/, "")] : []));
  if (asks.length)
    sentences.push(
      t(
        "inputs.questions",
        {
          questions: join(
            asks.map((ask, i) => (i ? ask.charAt(0).toLocaleLowerCase(language) + ask.slice(1) : ask)),
          ),
        },
        language,
      ),
    );
  const labels = withoutProblem.filter((item) => !item.ask).map((item) => item.label);
  if (labels.length) sentences.push(t("inputs.need", { labels: join(labels) }, language));
  const examples = card.missing.flatMap((item) => (item.example ? [item.example] : [])).join(", ");
  if (examples) sentences.push(t("inputs.examples", { examples }, language));
  if (card.lastTime) sentences.push(t("inputs.lastTime", card.lastTime.params, language));
  const chips =
    card.missing.length === 1 && card.missing[0]?.choices?.length
      ? card.missing[0].choices.map((choice) => ({ action: "suggestion" as const, text: choice.label }))
      : examples && examples.length <= 200
        ? [{ action: "suggestion" as const, text: examples }]
        : [];
  return {
    text: t("inputs.prefix", { flow: card.name, question: sentences.join(" ") }, language),
    chips: [...chips, { action: "use_form" as const }],
  };
}
