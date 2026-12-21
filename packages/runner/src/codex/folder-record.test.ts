import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { recordFolders, unreportedPath } from "./folder-record.ts";

test("B-22.T19 records paths, sizes and mtimes without descending into symlinks", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-folder-record-")));
  try {
    const folder = join(root, "folder");
    const nested = join(folder, "nested");
    const file = join(nested, "file");
    const outside = join(root, "outside");
    const link = join(folder, "link");
    mkdirSync(nested, { recursive: true });
    mkdirSync(outside);
    writeFileSync(file, "data");
    writeFileSync(join(outside, "outside-file"), "not in scope");
    symlinkSync(outside, link);
    const record = recordFolders([folder, nested]);
    expect([...record.keys()].sort()).toEqual([folder, nested, file, link].sort());
    for (const path of [folder, nested, file, link]) {
      const stat = lstatSync(path, { bigint: true });
      expect(record.get(path)).toMatchObject({ size: stat.size, mtimeNs: stat.mtimeNs });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("B-22.T22 ignores an existing directory's timestamp change", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-folder-record-")));
  try {
    const before = recordFolders([root]);
    utimesSync(root, 100, 100);
    expect(unreportedPath(before, recordFolders([root]), new Map())).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
