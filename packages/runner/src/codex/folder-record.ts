import { type BigIntStats, lstatSync, opendirSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveDeep } from "../claude/paths.ts";

type FolderRecord = Map<string, { size: bigint; mtimeNs: bigint; directory: boolean }>;
const ENTRY_LIMIT = 20_000;

export class FolderRecordLimit extends Error {
  constructor() {
    super(
      "This step's folders hold more than 20,000 files, too many for FlowDriven to check what Codex changes. Pick a smaller folder.",
    );
  }
}

export function recordFolders(folders: readonly string[]): FolderRecord {
  const record: FolderRecord = new Map();
  let entries = 0;
  const add = (path: string, stat: BigIntStats) => {
    record.set(path, { size: stat.size, mtimeNs: stat.mtimeNs, directory: stat.isDirectory() });
  };
  // Visit parent roots first so overlapping grants count each entry once.
  for (const root of [...folders].sort((a, b) => a.length - b.length)) {
    if (record.has(root)) continue;
    const parent = dirname(root);
    const resolvedParent = resolveDeep(parent);
    if (resolvedParent === undefined) throw new Error("Could not check the writable folder's parent.");
    if (resolvedParent !== parent) continue;
    const stat = lstatSync(root, { bigint: true, throwIfNoEntry: false });
    if (!stat) continue;
    add(root, stat);
    const pending = stat.isDirectory() ? [root] : [];
    for (const directory of pending) {
      const dir = opendirSync(directory);
      try {
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          if (++entries > ENTRY_LIMIT) throw new FolderRecordLimit();
          const path = join(directory, entry.name);
          const info = lstatSync(path, { bigint: true });
          add(path, info);
          if (info.isDirectory()) pending.push(path);
        }
      } finally {
        dir.closeSync();
      }
    }
  }
  return record;
}

export function unreportedPath(before: FolderRecord, after: FolderRecord, reported: ReadonlySet<string>) {
  const changedDirectories = new Set<string>();
  for (const [from, to] of [
    [before, after],
    [after, before],
  ] as const) {
    for (const path of from.keys()) {
      if (to.has(path)) continue;
      if (!reported.has(path)) return path;
      changedDirectories.add(dirname(path));
    }
  }
  for (const [path, old] of before) {
    const current = after.get(path);
    if (!current || reported.has(path)) continue;
    if (current.directory !== old.directory) return path;
    // An allowed addition or removal also changes the parent directory's metadata.
    if (current.directory && changedDirectories.has(path)) continue;
    if (current.size !== old.size || current.mtimeNs !== old.mtimeNs) return path;
  }
  return undefined;
}
