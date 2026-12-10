import { type BigIntStats, lstatSync, opendirSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveDeep } from "../claude/paths.ts";

type FolderRecord = Map<
  string,
  Pick<BigIntStats, "size" | "mtimeNs" | "ctimeNs" | "ino" | "mode"> & { directory: boolean }
>;
const ENTRY_LIMIT = 20_000;

export class FolderRecordLimit extends Error {
  constructor() {
    super(
      "This step's folders hold more than 20,000 files, too many for FlowDriven to check what Codex changes. Pick a smaller folder.",
    );
  }
}

export function recordFolders(folders: readonly string[], afterTurn = false): FolderRecord {
  const record: FolderRecord = new Map();
  let entries = 0;
  const add = (path: string, stat: BigIntStats) => {
    const { size, mtimeNs, ctimeNs, ino, mode } = stat;
    record.set(path, { size, mtimeNs, ctimeNs, ino, mode, directory: stat.isDirectory() });
  };
  // Visit parent roots first so overlapping grants count each entry once.
  for (const root of [...folders].sort((a, b) => a.length - b.length)) {
    const parent = dirname(root);
    if (resolveDeep(parent) !== parent) throw new Error("Could not resolve the writable folder's parent.");
    const stat = lstatSync(root, { bigint: true, throwIfNoEntry: false });
    if (!afterTurn && !stat?.isDirectory()) throw new Error("The writable folder is not a directory.");
    if (stat?.isDirectory() && resolveDeep(root) !== root)
      throw new Error("The writable folder is not in its resolved form.");
    if (!stat || record.has(root)) continue;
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

export function unreportedPath(
  before: FolderRecord,
  after: FolderRecord,
  reported: ReadonlyMap<string, "add" | "other">,
  commandCoverage?: (path: string) => boolean,
) {
  const addedDirectories = new Set<string>();
  for (const [path, kind] of reported) {
    if (kind !== "add" || before.has(path) || !after.has(path)) continue;
    // Only walk through new directories in the writable folder record.
    for (
      let parent = dirname(path);
      after.get(parent)?.directory && !before.has(parent) && !addedDirectories.has(parent);
      parent = dirname(parent)
    )
      addedDirectories.add(parent);
  }
  const covered = (path: string, addedDirectory = false) =>
    commandCoverage ? commandCoverage(path) : reported.has(path) || addedDirectory;

  for (const path of before.keys()) if (!after.has(path) && !covered(path)) return path;
  for (const [path, current] of after) {
    const old = before.get(path);
    if (!old) {
      if (!covered(path, addedDirectories.has(path))) return path;
      continue;
    }
    if (current.directory && old.directory) continue;
    if (
      (current.directory !== old.directory ||
        current.size !== old.size ||
        current.mtimeNs !== old.mtimeNs ||
        current.ctimeNs !== old.ctimeNs ||
        current.ino !== old.ino ||
        current.mode !== old.mode) &&
      !covered(path)
    )
      return path;
  }
  return undefined;
}
