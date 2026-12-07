import type { Draft, DraftCatalog } from "./cards.ts";

export function buildDraftFiles(
  draft: Draft,
  options: {
    flowId: string;
    catalog: DraftCatalog;
    lists: { onItsOwn: string[]; asksFirst: string[]; never: string[] };
  },
): Record<string, string> {
  const requirements: { id: string; type: "account" | "path"; access?: "read_write" }[] = [];
  const touches = draft.touches.map((touch) => {
    const entry = options.catalog.find((item) => item.tool === touch.tool);
    const effect = entry?.effect ?? "change";
    const kind = entry?.place?.kind ?? (effect === "run_command" ? "command" : undefined);
    let place: { kind: string; value: string; label: string } | undefined;
    if (touch.place && kind) {
      const label = touch.place.includes(":") ? touch.place.slice(touch.place.indexOf(":") + 1) : touch.place;
      let value = touch.place.toLowerCase();
      if (kind === "account" || kind === "folder") {
        value = value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        if (!/^[a-z]/.test(value)) value = `place-${value}`;
        if (!requirements.some((requirement) => requirement.id === value))
          requirements.push({
            id: value,
            type: kind === "account" ? "account" : "path",
            ...(kind === "folder" ? { access: "read_write" as const } : {}),
          });
      }
      place = { kind, value, label };
    }
    return {
      id: touch.id,
      sentence: touch.sentence,
      effect,
      ...(place ? { place } : {}),
      rule: options.lists.onItsOwn.includes(touch.id) ? "runs_alone" : "asks_first",
      covers: [touch.tool],
    };
  });
  const rubrics = Object.fromEntries(
    draft.steps.slice(0, -1).map((title, index) => [`checks/step-${index + 1}.md`, title]),
  );
  return {
    ...rubrics,
    "flow.yaml": JSON.stringify({
      format: "flowdriven-flow/1.2",
      id: options.flowId,
      name: draft.name,
      summary: draft.summary,
      version: "1.0.0",
      kind: "light",
      steps: draft.steps.map((title, index) => ({
        id: `step-${index + 1}`,
        title,
        do: "agent",
        instructions: title,
        checks: [
          index === draft.steps.length - 1
            ? {
                type: "user",
                required: true,
                summary: draft.result.kind === "chat" ? "You look at the result" : "You look at the report",
              }
            : { type: "judge", required: true, summary: title, rubric: `checks/step-${index + 1}.md` },
        ],
      })),
      inputs: draft.inputs,
      result: draft.result,
      ...(draft.schedule.type !== "manual" ? { schedule: draft.schedule } : {}),
      requirements,
      touches,
    }),
  };
}

export function buildChangeFiles(
  baseFiles: Record<string, string>,
  manifest: {
    format: string;
    id: string;
    name: string;
    summary: string;
    version: string;
    steps: { id: string; title?: string }[];
    touches?: { id: string }[];
    requirements: { id: string }[];
  },
  change: import("./cards.ts").FlowChange,
  options: { catalog: DraftCatalog; lists: { onItsOwn: string[]; asksFirst: string[]; never: string[] } },
): Record<string, string> {
  if (manifest.format !== "flowdriven-flow/1.2") throw new Error("Change requires a version 1.2 flow");
  const added = [...(change.addTouches ?? []), ...(change.replaceTouches ?? [])];
  const generated = buildDraftFiles(
    {
      name: manifest.name,
      summary: manifest.summary,
      steps: ["Review"],
      inputs: [],
      result: { kind: "chat" },
      schedule: { type: "manual" },
      touches: added,
    },
    { flowId: manifest.id, ...options },
  );
  const additions = JSON.parse(generated["flow.yaml"] ?? "{}") as {
    touches: { id: string; rule: string }[];
    requirements: typeof manifest.requirements;
  };
  const removed = new Set([
    ...(change.removeTouches ?? []),
    ...(change.replaceTouches ?? []).map((item) => item.id),
  ]);
  const touches = [
    ...(manifest.touches ?? []).filter((touch) => !removed.has(touch.id)),
    ...additions.touches.map((touch) =>
      options.lists.never.includes(touch.id) ? { ...touch, rule: "not_allowed" as const } : touch,
    ),
  ];
  const requirements = [...manifest.requirements];
  for (const requirement of additions.requirements)
    if (!requirements.some((item) => item.id === requirement.id)) requirements.push(requirement);
  const steps = manifest.steps.filter((step) => !(change.removeSteps ?? []).includes(step.title ?? ""));
  for (const addedStep of change.addSteps ?? []) {
    let n = 1;
    while (steps.some((step) => step.id === `step-${n}`)) n++;
    const step = {
      id: `step-${n}`,
      title: addedStep.title,
      do: "agent",
      instructions: addedStep.title,
      checks: [{ type: "user", required: true, summary: addedStep.title }],
    };
    steps.push(step);
  }
  const [major, minor] = manifest.version.split(".");
  return {
    ...baseFiles,
    "flow.yaml": JSON.stringify({
      ...manifest,
      version: `${major}.${Number(minor) + 1}.0`,
      steps,
      touches,
      requirements,
    }),
  };
}
