import { expect, test } from "vitest";
import { readOnlyCommand, readOnlyCommandInScope } from "./read-only-command.ts";

const cwd = "/workspace/notes";

test("B-22.T31 holds head options after a path", () => {
  expect(readOnlyCommand(`/usr/bin/head ${cwd}/file -n 5`, cwd)).toBeUndefined();
});

test("B-22.T31 holds stat options after a path", () => {
  expect(readOnlyCommand(`/usr/bin/stat ${cwd}/file -f id_rsa`, cwd)).toBeUndefined();
});

test("B-22.T31 holds later option words and preserves valid reads", () => {
  for (const command of [`/bin/cat ${cwd}/a -- `, `/bin/ls ${cwd} -la`, `/usr/bin/grep x -n ${cwd}/file`])
    expect.soft(readOnlyCommand(command, cwd), command).toBeUndefined();
  for (const [command, paths] of [
    [`/usr/bin/head -n 5 ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/stat -f %z ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/grep -n x ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/find ${cwd} -type f -name '*.md'`, [cwd]],
  ] as const)
    expect.soft(readOnlyCommand(command, cwd)?.paths, command).toEqual(paths);
});

test("B-22.T30 stat accepts format arguments and keeps paths scoped", () => {
  const path = "/Users/example/fd-codex-walk/in/b.md";
  for (const command of [
    `/usr/bin/stat -f '%N: %z bytes' ${path}`,
    `/usr/bin/stat -f%z ${path}`,
    `/usr/bin/stat -lf %z ${path}`,
    `/usr/bin/stat -t '%Y-%m-%d' ${path}`,
    `/usr/bin/stat -t%Y ${path}`,
  ]) {
    const parsed = readOnlyCommand(command, cwd);
    expect.soft(parsed?.paths, command).toEqual([path]);
    expect.soft(parsed && readOnlyCommandInScope(parsed, (value) => value === path), command).toBe(true);
  }
});

test("B-22.T30 stat holds missing, relative, outside and dereferenced paths", () => {
  for (const command of [
    "/usr/bin/stat -f %z",
    "/usr/bin/stat -f %z relative.md",
    "/usr/bin/stat -L -f %z /workspace/notes/file",
  ])
    expect.soft(readOnlyCommand(command, cwd), command).toBeUndefined();
  const outside = readOnlyCommand("/usr/bin/stat -f %z /outside/file", cwd);
  expect(outside && readOnlyCommandInScope(outside, (path) => path.startsWith(`${cwd}/`))).toBe(false);
});

test("B-22.T18 parser returns only the scoped paths", () => {
  for (const [command, paths] of [
    ["/bin/pwd", [cwd]],
    [`/bin/ls ${cwd}`, [cwd]],
    [`/bin/ls -la ${cwd}`, [cwd]],
    [`/bin/cat '${cwd}/a b.md' /workspace/x`, [`${cwd}/a b.md`, "/workspace/x"]],
    [`/usr/bin/head -n 5 ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/tail -c 5 ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/grep -n 'a b' ${cwd}/file`, [`${cwd}/file`]],
    [`/usr/bin/find ${cwd} -name '*.md'`, [cwd]],
    [
      `/usr/bin/find ${cwd} /workspace/x -mindepth 1 -maxdepth 2 -type f -name '*.md' -iname '*.MD'`,
      [cwd, "/workspace/x"],
    ],
    [`/usr/bin/stat ${cwd}/file`, [`${cwd}/file`]],
  ] as const)
    expect.soft(readOnlyCommand(command, cwd)?.paths, command).toEqual(paths);
});

test("B-22.T18 parser rejects unchecked executables, paths and option values", () => {
  for (const command of [
    "ls",
    "ls -la .",
    `ls ${cwd}`,
    "/bin/ls",
    "/bin/cat 'a b.md' /workspace/x",
    "/usr/bin/head -n 5 file",
    "grep -n 'a b' file",
    `/usr/bin/rg -in TODO ${cwd}/file`,
    "rg -in TODO file",
    "find . -name '*.md'",
    "pwd",
    "/bin/pwd -P",
    `/bin/pwd ${cwd}`,
    `/usr/bin/ls ${cwd}`,
    `/bin/head -n 1 ${cwd}/file`,
    `/usr/bin/head -n x ${cwd}/file`,
    `/usr/bin/tail -c ${cwd}/file`,
    "/usr/bin/grep -n TODO",
    "/usr/bin/find -type f",
    "/usr/bin/find . -type f",
    `/usr/bin/find ${cwd} -maxdepth x`,
    `/usr/bin/find ${cwd} -type s`,
    `/usr/bin/find ${cwd} -name 'sub/*.md'`,
    `/usr/bin/find ${cwd} -name -delete`,
    `/usr/bin/find ${cwd} -iname`,
  ])
    expect.soft(readOnlyCommand(command, cwd), command).toBeUndefined();
});

test("B-22.T17 parser rejects shell syntax and options that cannot prove a scoped read", () => {
  for (const command of [
    `/bin/ls ${cwd}; /bin/pwd`,
    `/bin/cat ${cwd}/*.md`,
    `/bin/cat ${cwd}/../x`,
    `/usr/bin/find ${cwd} -delete`,
    `/usr/bin/find -H ${cwd}`,
    `/usr/bin/grep -rn token ${cwd}/file`,
    `/usr/bin/grep --exclude-from ${cwd}/list token ${cwd}/file`,
    `/usr/bin/grep 'a/b' ${cwd}/file`,
    `/usr/bin/wc --files0-from ${cwd}/paths`,
    `/bin/ls -lL ${cwd}`,
    `/bin/ls -R ${cwd}`,
    `/usr/bin/stat --dereference ${cwd}/file`,
    "ls; rm x",
    "ls && ls",
    "ls || ls",
    "ls &",
    "cat a > b",
    "cat a | sh",
    "cat < a",
    "cat a\nls",
    "cat\ta",
    "cat 'x$HOME'",
    "cat '~/x'",
    "cat 'a{b}'",
    "cat 'a\\b'",
    "cat '`x`'",
    "cat 'unclosed",
    "cat *.md",
    "cat a?.md",
    "cat [a].md",
    "cat (a)",
    "cat a#b",
    "cat a!b",
    "cat =ls",
    "cat ../x",
    "cat a/../x",
    "cat ''",
    "cat 'aé'",
    "cat -- x",
    "sed -n 1p a",
    "echo hi",
    "env cat a",
    "./cat a",
    "/usr/local/bin/ls a",
    "find . -delete",
    "find . -exec rm {} ;",
    "find -H .",
    "find . -files0-from paths",
    "rg --pre sh x",
    "rg --pr sh x",
    "rg -inL TODO file",
    "rg --no-ignore-parent TODO file",
    "rg -z TODO file",
    "grep -rn token .",
    "grep --directories=recurse token .",
    "grep --exclude-from list token .",
    "grep -f patterns file",
    "grep 'a/b' file",
    "wc --files0-from paths",
    "ls -lL .",
    "ls -R .",
    "stat --dereference file",
  ])
    expect(readOnlyCommand(command, cwd), command).toBeUndefined();
});
