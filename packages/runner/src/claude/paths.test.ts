import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { hasParentPart, isInside, resolveDeep } from "./paths.ts";

const roots: string[] = [];
function root() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven- ")));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
test("resolveDeep retries when a file appears between looks", () => {
  const dir = root();
  const file = join(dir, "new-file");
  vi.spyOn(realpathSync, "native").mockImplementationOnce((path) => {
    writeFileSync(path, "x");
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  });
  expect(resolveDeep(file)).toBe(file);
});
test("resolveDeep keeps a missing tail after a folder appears between looks", () => {
  const dir = root();
  const folder = join(dir, "new-folder");
  const requested = join(folder, "missing/file.txt");
  const native = realpathSync.native;
  vi.spyOn(realpathSync, "native").mockImplementation((path) => {
    if (path !== folder || existsSync(folder)) return native(path);
    mkdirSync(folder);
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  });
  expect(resolveDeep(requested)).toBe(requested);
  expect(existsSync(folder)).toBe(true);
});
test("resolveDeep follows a link outside the folder that appears between looks", () => {
  const dir = root();
  const outside = root();
  const target = join(outside, "file");
  const link = join(dir, "new-link");
  writeFileSync(target, "x");
  vi.spyOn(realpathSync, "native").mockImplementationOnce((path) => {
    symlinkSync(target, path);
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  });
  const resolved = resolveDeep(link);
  expect(resolved).toBe(target);
  expect(resolved === undefined ? false : isInside(dir, resolved)).toBe(false);
});
test("resolveDeep refuses a dangling link that appears between looks", () => {
  const dir = root();
  const link = join(dir, "new-dangling");
  vi.spyOn(realpathSync, "native").mockImplementationOnce((path) => {
    symlinkSync(join(dir, "missing"), path);
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  });
  expect(resolveDeep(link)).toBeUndefined();
});
test("resolveDeep stops after two whole-path looks when the path keeps changing", () => {
  const dir = root();
  const file = join(dir, "new-file");
  writeFileSync(file, "x");
  const lookup = vi.spyOn(realpathSync, "native").mockImplementation(() => {
    throw Object.assign(new Error("not found"), { code: "ENOENT" });
  });
  expect(resolveDeep(file)).toBeUndefined();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(lookup.mock.calls.map(([path]) => path)).toEqual([file, file]);
});
test("resolveDeep resolves what exists and keeps a missing tail", () => {
  const dir = root();
  const outside = root();
  const file = join(dir, "file");
  writeFileSync(file, "x");
  writeFileSync(join(outside, "file"), "x");
  symlinkSync(join(outside, "file"), join(dir, "link"));
  expect(resolveDeep(file)).toBe(file);
  expect(resolveDeep(join(dir, "new/deep/file.txt"))).toBe(join(dir, "new/deep/file.txt"));
  expect(resolveDeep(join(dir, "link"))).toBe(join(outside, "file"));
  expect(resolveDeep(join(file, "sub"))).toBe(join(file, "sub"));
  expect(resolveDeep("relative")).toBeUndefined();
  expect(resolveDeep(`${dir}/${String.fromCodePoint(0)}`)).toBeUndefined();
});
test("a dangling link, also in the middle of a path, is refused", () => {
  const dir = root();
  symlinkSync(join(root(), "missing"), join(dir, "dangling"));
  expect(resolveDeep(join(dir, "dangling"))).toBeUndefined();
  expect(resolveDeep(join(dir, "dangling/x/y"))).toBeUndefined();
});
test("hasParentPart finds a .. part and nothing else", () => {
  for (const p of ["/a/b/../c", "/a/link/../x", "/a\\..\\b"]) expect(hasParentPart(p)).toBe(true);
  for (const p of ["/a/..b/c", "/a/b.."]) expect(hasParentPart(p)).toBe(false);
});
test("isInside is true for the root and below it and false for a sibling that shares the prefix", () => {
  for (const p of ["/a/proj", "/a/proj/x"]) expect(isInside("/a/proj", p)).toBe(true);
  for (const p of ["/a/proj2/x", "/a", "/a/pro"]) expect(isInside("/a/proj", p)).toBe(false);
});
test("a path that differs only in case resolves to the same place on a case-insensitive volume and is a different path on a case-sensitive one", () => {
  const dir = root();
  const upper = join(dirname(dir), basename(dir).toUpperCase());
  expect(resolveDeep(upper) === resolveDeep(dir)).toBe(existsSync(upper));
  if (!existsSync(upper)) {
    expect(resolveDeep(upper)).toBe(upper);
    const resolved = resolveDeep(dir);
    const child = resolveDeep(join(upper, "x"));
    expect(resolved).toBeDefined();
    expect(child).toBeDefined();
    if (resolved !== undefined && child !== undefined) expect(isInside(resolved, child)).toBe(false);
  }
});
