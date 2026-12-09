import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readFolderPlace } from "./draft-folders.ts";

test("B-13.T9(c) folder places remain inside home and outside protected data", () => {
  const opts = { home: "/tmp/flow-home", dataDir: "/tmp/flow-home/Data" };
  expect(readFolderPlace("~/Documents", opts)).toBe("folder:~/Documents");
  expect(readFolderPlace("folder:/tmp/flow-home/Documents/", opts)).toBe("folder:~/Documents");
  expect(readFolderPlace("Documents", opts)).toBe("folder:~/Documents");
  for (const place of ["/elsewhere/x", "~/.ssh", "~/Library/x", "~", "~/Data/sub"])
    expect(readFolderPlace(place, opts)).toBeNull();
});

test("B-13.T14(a) reads connected drive folders", () => {
  const volumes = mkdtempSync(join(tmpdir(), "volumes-"));
  try {
    mkdirSync(join(volumes, "Disk", "in"), { recursive: true });
    const opts = { home: "/tmp/person", dataDir: "/tmp/data", volumes };
    expect(readFolderPlace("/Volumes/Disk/in", opts)).toBe("folder:/Volumes/Disk/in");
    expect(readFolderPlace("folder:/Volumes/Disk/in/", opts)).toBe("folder:/Volumes/Disk/in");
    expect(readFolderPlace("/Volumes/Disk", opts)).toBeNull();
    expect(readFolderPlace("/Volumes/Gone/x", opts)).toBeNull();
  } finally {
    rmSync(volumes, { recursive: true, force: true });
  }
});
