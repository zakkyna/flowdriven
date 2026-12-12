type SpendRow = {
  at: string;
  harness?: string;
  kind?: "worker" | "judge" | "brain" | "poll";
  exit?: string;
  billing?: "plan" | "per_use";
  costUsd?: number;
};

export function localMonth(at: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(at);
  return `${parts.find((p) => p.type === "year")?.value}-${parts.find((p) => p.type === "month")?.value}`;
}

export function spentThisMonth(rows: readonly SpendRow[], now: Date, zone: string): number {
  const month = localMonth(now, zone);
  const costs = new Map<string | undefined, { sum: number; count: number }>();
  const costsByKind = new Map<string, { sum: number; count: number }>();
  for (const row of rows) {
    if (row.billing === "plan" || row.costUsd === undefined) continue;
    const current = costs.get(row.harness) ?? { sum: 0, count: 0 };
    current.sum += row.costUsd;
    current.count += 1;
    costs.set(row.harness, current);
    if (row.kind !== undefined) {
      const key = JSON.stringify([row.harness, row.kind]);
      const kindCosts = costsByKind.get(key) ?? { sum: 0, count: 0 };
      kindCosts.sum += row.costUsd;
      kindCosts.count += 1;
      costsByKind.set(key, kindCosts);
    }
  }
  return rows.reduce((sum, row) => {
    if (row.billing === "plan" || localMonth(new Date(row.at), zone) !== month) return sum;
    if (row.costUsd !== undefined) return sum + row.costUsd;
    if (row.exit === "quota" || row.exit === "auth") return sum;
    const average =
      (row.kind === undefined ? undefined : costsByKind.get(JSON.stringify([row.harness, row.kind]))) ??
      costs.get(row.harness);
    return sum + (average ? average.sum / average.count : 0);
  }, 0);
}
