import type { LineLike } from "./answer.ts";

export type DecisionLineInput = {
  outside?: boolean;
  state: string;
  title: string;
  kind?: string;
  resolvedVia?: string;
  anotherWayText?: string;
};

export type DecisionRecord = {
  outside?: boolean;
  state: string;
  title?: string;
  summary?: string;
  kind?: string;
  resolvedVia?: string;
  anotherWayText?: string;
  resolvedAt?: string;
  at?: string;
  createdAt?: string;
};

export type RuleUseLineInput = {
  outside?: boolean;
  title: string;
};

export type RuleUseRecord = {
  outside?: boolean;
  title: string;
  at?: string;
};

/** Maps a resolved or stopped decision to its honest report Line, or undefined if not reportable. */
function bareDecision(input: DecisionLineInput): LineLike | undefined {
  switch (input.state) {
    case "approved":
      if (input.kind === "ask") return undefined;
      return {
        key: input.kind === "outside_flow" ? "report.approvedOnce" : "report.youApproved",
        params: { title: input.title },
      };
    case "approved_edited":
      return { key: "report.youApprovedEdited", params: { title: input.title } };
    case "allowed_always":
      return { key: "report.youApproved", params: { title: input.title } };
    case "rejected":
      return { key: "report.youSaidNo", params: { title: input.title } };
    case "expired":
      if (input.resolvedVia === "stop" || input.resolvedVia === "permission_off") {
        return { key: "report.stoppedBeforeAnswer", params: { title: input.title } };
      }
      return undefined;
    case "another_way":
      return input.anotherWayText === undefined
        ? undefined
        : { key: "report.anotherWay", params: { text: input.anotherWayText } };
    default:
      return undefined;
  }
}

export function lineForDecision(input: DecisionLineInput): LineLike | undefined {
  const line = bareDecision(input);
  return line && input.outside ? { ...line, outside: true } : line;
}

/** Builds the honest report Line for a call that ran under a standing rule. */
export function lineForRuleUse(input: RuleUseLineInput): LineLike {
  return {
    key: "report.doneByRule",
    params: { title: input.title },
    ...(input.outside ? { outside: true as const } : {}),
  };
}

/** Builds honest decision and rule-use Lines sorted ascending by timestamp. */
export function decisionLines(
  decisions: readonly DecisionRecord[],
  ruleUses: readonly RuleUseRecord[] = [],
): LineLike[] {
  const entries: Array<{ order: number; timeMs: number; line: LineLike }> = [];
  let order = 0;

  for (const decision of decisions) {
    const line = lineForDecision({
      outside: decision.outside,
      state: decision.state,
      title: decision.title ?? decision.summary ?? "",
      kind: decision.kind,
      resolvedVia: decision.resolvedVia,
      anotherWayText: decision.anotherWayText,
    });
    if (!line) continue;
    const rawTime = decision.resolvedAt ?? decision.at ?? decision.createdAt ?? "";
    const parsed = Date.parse(rawTime);
    entries.push({ order: order++, timeMs: Number.isFinite(parsed) ? parsed : 0, line });
  }

  for (const use of ruleUses) {
    const parsed = Date.parse(use.at ?? "");
    entries.push({
      order: order++,
      timeMs: Number.isFinite(parsed) ? parsed : 0,
      line: lineForRuleUse({ title: use.title, outside: use.outside }),
    });
  }

  entries.sort((a, b) => (a.timeMs !== b.timeMs ? a.timeMs - b.timeMs : a.order - b.order));
  return entries.map((entry) => entry.line);
}
