import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readFolderPlace } from "./draft-folders.ts";

test("B-13.T9(c) folder places remain inside home and outside protected data", () => {
  const opts = { home: "/tmp/flow-home", dataDir: "/tmp/flow-home/Data" };
  expect(readFolderPlace("~/Documents", opts)).toEqual({ place: "folder:~/Documents" });
  expect(readFolderPlace("folder:/tmp/flow-home/Documents/", opts)).toEqual({ place: "folder:~/Documents" });
  expect(readFolderPlace("Documents", opts)).toEqual({ place: "folder:~/Documents" });
  for (const [place, reason] of [
    ["/elsewhere/x", "outsideHome"],
    ["~/.ssh", "hidden"],
    ["~/Library/x", "library"],
    ["~", "wide"],
    ["~/Data/sub", "own"],
  ] as const)
    expect(readFolderPlace(place, opts)).toEqual({ refused: reason });
});

test("B-13.T14(a) reads connected drive folders", () => {
  const volumes = mkdtempSync(join(tmpdir(), "volumes-"));
  try {
    mkdirSync(join(volumes, "Disk", "in"), { recursive: true });
    const opts = { home: "/tmp/person", dataDir: "/tmp/data", volumes };
    expect(readFolderPlace("/Volumes/Disk/in", opts)).toEqual({ place: "folder:/Volumes/Disk/in" });
    expect(readFolderPlace("folder:/Volumes/Disk/in/", opts)).toEqual({ place: "folder:/Volumes/Disk/in" });
    expect(readFolderPlace("/Volumes/Disk", opts)).toEqual({ refused: "driveRoot" });
    expect(readFolderPlace("/Volumes/Gone/x", opts)).toEqual({ refused: "notConnected" });
  } finally {
    rmSync(volumes, { recursive: true, force: true });
  }
});

test("B-13.T15(a) identifies each refused folder", () => {
  const volumes = mkdtempSync(join(tmpdir(), "volumes-"));
  try {
    mkdirSync(join(volumes, "Disk"));
    const opts = { home: "/home/person", dataDir: "/home/person/Data", volumes };
    for (const [folder, reason] of [
      ["/tmp/x", "outsideHome"],
      ["/System/x", "outsideHome"],
      ["~", "wide"],
      ["~/.ssh", "hidden"],
      ["~/Library/x", "library"],
      ["~/Data/x", "own"],
      ["/Volumes/Disk", "driveRoot"],
      ["/Volumes/Gone/x", "notConnected"],
      ["/Volumes/Disk/Backups.backupdb/x", "backup"],
    ] as const)
      expect(readFolderPlace(folder, opts), folder).toEqual({ refused: reason });
  } finally {
    rmSync(volumes, { recursive: true, force: true });
  }
});
