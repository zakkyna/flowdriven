import type { Draft, DraftCatalog } from "./cards.ts";

export function buildDraftFiles(
  draft: Draft,
  options: {
    flowId: string;
    catalog: DraftCatalog;
    lists: { onItsOwn: string[]; asksFirst: string[]; never: string[] };
    existingRequirements?: { id: string; type?: string; ref?: string; access?: string }[];
  },
): Record<string, string> {
  const requirements: {
    id: string;
    type: "account" | "path";
    ref?: string;
    access?: "read" | "read_write";
  }[] = [];
  const touches = draft.touches.map((touch) => {
    const entry = options.catalog.find((item) => item.tool === touch.tool);
    const effect = entry?.effect ?? "change";
    const kind = entry?.place?.kind ?? (effect === "run_command" ? "command" : undefined);
    let place: { kind: string; value: string; label: string } | undefined;
    if (touch.place && kind && (kind !== "folder" || /^folder:(?:~\/|\/Volumes\/).+/.test(touch.place))) {
      const label = touch.place.includes(":") ? touch.place.slice(touch.place.indexOf(":") + 1) : touch.place;
      let value = touch.place.toLowerCase();
      if (kind === "account" || kind === "folder") {
        value = value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        if (!/^[a-z]/.test(value)) value = `place-${value}`;
        if (kind === "folder") {
          const existing = [...(options.existingRequirements ?? []), ...requirements].find(
            (requirement) => requirement.type === "path" && requirement.ref === label,
          );
          if (existing) value = existing.id;
          else {
            const slug = value;
            let suffix = 2;
            while (
              [...(options.existingRequirements ?? []), ...requirements].some((item) => item.id === value)
            )
              value = `${slug}-${suffix++}`;
          }
          const requirement = requirements.find((item) => item.id === value);
          if (requirement) {
            if (effect === "local_write") requirement.access = "read_write";
          } else {
            requirements.push({
              id: value,
              type: "path",
              ref: label,
              access: effect === "local_write" || existing?.access === "read_write" ? "read_write" : "read",
            });
          }
        } else if (!requirements.some((requirement) => requirement.id === value)) {
          requirements.push({ id: value, type: "account" });
        }
      }
      place = { kind, value, label };
    }
    return {
      id: touch.id,
      sentence: touch.sentence,
      effect,
      ...(place ? { place } : {}),
      rule:
        options.lists.onItsOwn.includes(touch.id) && (kind !== "folder" || place)
          ? "runs_alone"
          : "asks_first",
      covers: [touch.tool],
    };
  });
  const folderIds = requirements.filter((item) => item.type === "path").map((item) => item.id);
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
        do: folderIds.length ? "worker" : "agent",
        ...(folderIds.length ? { uses: folderIds } : {}),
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
    kind?: string;
    steps: {
      id: string;
      title?: string;
      do?: string;
      uses?: string[];
      checks?: { type: string; required?: boolean }[];
    }[];
    touches?: { id: string }[];
    requirements: { id: string; type?: string; ref?: string; access?: string }[];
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
    { flowId: manifest.id, ...options, existingRequirements: manifest.requirements },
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
  for (const requirement of additions.requirements) {
    const index = requirements.findIndex((item) => item.id === requirement.id);
    if (index < 0) requirements.push(requirement);
    else if (requirement.type === "path" && requirement.access === "read_write")
      requirements[index] = { ...requirements[index], ...requirement };
  }
  const folderIds = requirements
    .filter(
      (item) => item.type === "path" && (item.ref?.startsWith("~/") || item.ref?.startsWith("/Volumes/")),
    )
    .map((item) => item.id);
  const rubrics: Record<string, string> = {};
  const steps = manifest.steps.filter((step) => !(change.removeSteps ?? []).includes(step.title ?? ""));
  for (const addedStep of change.addSteps ?? []) {
    let n = 1;
    while (steps.some((step) => step.id === `step-${n}`)) n++;
    const step = {
      id: `step-${n}`,
      title: addedStep.title,
      do: "agent",
      instructions: addedStep.title,
      checks: [{ type: "judge", required: true, summary: addedStep.title, rubric: `checks/step-${n}.md` }],
    };
    rubrics[`checks/step-${n}.md`] = addedStep.title;
    steps.splice(Math.max(0, steps.length - 1), 0, step);
  }
  const last = steps.at(-1);
  if (
    change.addSteps?.length &&
    manifest.kind === "light" &&
    last &&
    last.do !== "ask" &&
    last.checks &&
    !last.checks.some((check) => check.type === "user" && check.required)
  ) {
    steps[steps.length - 1] = { ...last, checks: [...last.checks, { type: "user", required: true }] };
  }
  const [major, minor] = manifest.version.split(".");
  return {
    ...baseFiles,
    ...rubrics,
    "flow.yaml": JSON.stringify({
      ...manifest,
      version: `${major}.${Number(minor) + 1}.0`,
      steps: folderIds.length
        ? steps.map((step) =>
            step.do === "agent" || step.do === "worker"
              ? { ...step, do: "worker", uses: [...new Set([...(step.uses ?? []), ...folderIds])] }
              : step,
          )
        : steps,
      touches,
      requirements,
    }),
  };
}
