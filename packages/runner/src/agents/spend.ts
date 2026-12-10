type SpendRow = { at: string; billing?: "plan" | "per_use"; costUsd?: number };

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
  return rows.reduce(
    (sum, row) =>
      sum + (row.billing !== "plan" && localMonth(new Date(row.at), zone) === month ? (row.costUsd ?? 0) : 0),
    0,
  );
}
