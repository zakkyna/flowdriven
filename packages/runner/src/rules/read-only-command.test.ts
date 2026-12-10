import { expect, test } from "vitest";
import { readOnlyCommand } from "./read-only-command.ts";

const cwd = "/workspace/notes";

test("B-22.T17 parser identifies read paths without shell expansion", () => {
  for (const [command, paths] of [
    ["ls", [cwd]],
    ["ls -la .", [cwd]],
    ["/bin/cat 'a b.md' /workspace/x", [`${cwd}/a b.md`, "/workspace/x"]],
    ["/usr/bin/head -n 5 file", [`${cwd}/5`, `${cwd}/file`]],
    ["grep -n 'a b' file", [`${cwd}/file`]],
    ["rg -in TODO file", [`${cwd}/file`]],
    ["find . -name '*.md'", [cwd, `${cwd}/*.md`]],
    ["pwd", [cwd]],
  ] as const)
    expect(readOnlyCommand(command, cwd)?.paths, command).toEqual(paths);
});

test("B-22.T17 parser rejects shell syntax and options that cannot prove a scoped read", () => {
  for (const command of [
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
