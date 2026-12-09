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
