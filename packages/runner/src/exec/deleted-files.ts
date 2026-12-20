import { lstatSync, statSync } from "node:fs";
import type { StepRow, Store } from "../storage.ts";

type StepKey = Pick<StepRow, "runId" | "stepId" | "itemKey">;
type DeletedFile = NonNullable<StepRow["deletedFiles"]>[number];

export function stampMadeFiles(paths: Iterable<string>): { path: string; stamp: string }[] {
  const files: { path: string; stamp: string }[] = [];
  for (const path of paths) {
    try {
      const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (stat?.isFile()) files.push({ path, stamp: `${stat.ino}:${stat.size}:${stat.mtimeNs}` });
    } catch {
      // Ignore files that cannot be inspected.
    }
  }
  return files;
}

export function unchangedMadeFiles(files: { path: string; stamp: string }[]): string[] {
  return files.flatMap(({ path, stamp }) =>
    stampMadeFiles([path]).some((file) => file.stamp === stamp) ? [path] : [],
  );
}

export function recordDeletedFile(store: Store, { runId, stepId, itemKey }: StepKey, file: DeletedFile) {
  const row = store.getStep(runId, stepId, itemKey);
  if (!row || row.deletedFiles?.some(({ path }) => path === file.path)) return;
  store.upsertStep({ ...row, deletedFiles: [...(row.deletedFiles ?? []), file] });
}

export function checkDeletedFiles(store: Store, { runId, stepId, itemKey }: StepKey, now: () => Date) {
  return store.transaction(() => {
    const row = store.getStep(runId, stepId, itemKey);
    const files = row?.deletedFiles;
    if (!row || !files?.length) return [];
    const remaining: DeletedFile[] = [];
    const missing: DeletedFile[] = [];
    let changed = false;
    for (const file of files) {
      try {
        if (statSync(file.path, { throwIfNoEntry: false })?.isFile()) {
          changed = true;
          continue;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") {
          // Keep candidates whose absence could not be verified.
          remaining.push(file);
          continue;
        }
      }
      let checked = file;
      if (!file.told) {
        store.appendAudit({
          at: now().toISOString(),
          kind: "file_deleted",
          runId,
          detail: { step: stepId, file: JSON.stringify(file.name) },
        });
        checked = { ...file, told: true };
        changed = true;
      }
      remaining.push(checked);
      missing.push(checked);
    }
    if (changed) store.upsertStep({ ...row, deletedFiles: remaining });
    return missing;
  });
}

export function deletedFilesBlock(names: string[]): string {
  const shown = names
    .toSorted()
    .slice(0, 10)
    .map((name) => JSON.stringify(name));
  if (names.length > 10) shown.push(`${names.length - 10} more`);
  return `Codex deleted ${new Intl.ListFormat("en-GB").format(shown)}, which ${names.length === 1 ? "was" : "were"} there before this step. The step was stopped.`;
}
