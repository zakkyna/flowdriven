import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { checkDocs, findSecretLiterals } from "./docs-check";

function tempRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "flowdriven-docs-"));
  for (const [path, contents] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
  return root;
}

function withTempRepo(files: Record<string, string>, run: (root: string) => void): void {
  const root = tempRepo(files);
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("TC-DOC-01 reports missing pnpm scripts with source line numbers", () => {
  withTempRepo(
    {
      "package.json": JSON.stringify({ scripts: { check: "", format: "", "dev:web": "" } }),
      "README.md":
        "Run `pnpm dev:web`, then `pnpm check`.\n\n```sh\npnpm format\npnpm nope\npnpm run missing-script\n```\n",
    },
    (root) => {
      expect(checkDocs(root)).toEqual([
        { file: "README.md", line: 5, problem: "pnpm nope: not a script in package.json" },
        { file: "README.md", line: 6, problem: "pnpm run missing-script: not a script in package.json" },
      ]);
    },
  );
});

test("TC-DOC-02 ignores pnpm built-ins, versions, prose and shell prompts", () => {
  withTempRepo(
    {
      "package.json": JSON.stringify({ scripts: { check: "" } }),
      "README.md":
        "pnpm install --frozen-lockfile\npnpm --filter @flowdriven/desktop exec electron .\npnpm add x\nneeds Node 24.14.0 or later and pnpm 10.9.0\n`pnpm@10.9.0`\n```text\n$ pnpm check\n```\n",
    },
    (root) => expect(checkDocs(root)).toEqual([]),
  );
});

test("TC-DOC-03 checks relative links and headings while ignoring external and code links", () => {
  withTempRepo(
    {
      "package.json": "{}",
      "README.md":
        "# Quickstart\n[a](CONTRIBUTING.md) [b](docs/translating.md#step-5) [c](docs/missing.md) [d](docs/translating.md#no-such-heading) [e](https://example.com/x) [f](mailto:team@example.com) [g](docs/design/) [h](#quickstart) [i](docs/a%20b.md)\n```md\n[x](nowhere.md)\n```\n",
      "CONTRIBUTING.md": "ok\n",
      "docs/translating.md": "# Step 5\n",
      "docs/design/README.md": "ok\n",
      "docs/a b.md": "ok\n",
    },
    (root) =>
      expect(checkDocs(root)).toEqual([
        { file: "README.md", line: 2, problem: "docs/missing.md: file not found" },
        { file: "README.md", line: 2, problem: "docs/translating.md#no-such-heading: heading not found" },
      ]),
  );
});

test("TC-DOC-04 checks paths in code spans and the available real guides", () => {
  withTempRepo(
    {
      "package.json": "{}",
      "README.md":
        "`apps/desktop/src/i18n/en.ts` `apps/desktop/src/i18n/languages.ts` `docs/design/test-plan.md` `tools/nope.mjs` `docs/nope/` `apps/desktop/src/i18n/<code>.ts`\n",
      "apps/desktop/src/i18n/en.ts": "",
      "apps/desktop/src/i18n/languages.ts": "",
      "docs/design/test-plan.md": "",
    },
    (root) =>
      expect(checkDocs(root)).toEqual([
        { file: "README.md", line: 1, problem: "tools/nope.mjs: path not found" },
        { file: "README.md", line: 1, problem: "docs/nope/: path not found" },
      ]),
  );
  const repositoryRoot = join(import.meta.dirname, "../../..");
  expect(checkDocs(repositoryRoot)).toEqual([]);
});

test("TC-DOC-05 the guides contain the planned sections and contributor rules", () => {
  const root = join(import.meta.dirname, "../../..");
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const contributing = readFileSync(join(root, "CONTRIBUTING.md"), "utf8");
  const translation = readFileSync(join(root, "docs/translating.md"), "utf8");
  for (const heading of ["Requirements", "Quickstart", "The gate", "Where to go next", "Licences"])
    expect(readme).toContain(`## ${heading}`);
  for (const command of [
    "pnpm install --frozen-lockfile",
    "pnpm dev:web",
    "pnpm start",
    "pnpm format",
    "pnpm check",
  ])
    expect(readme).toContain(command);
  for (const section of [
    "How work flows",
    "Picking work",
    "The test-first loop",
    "Rules that matter most",
    "Safety-critical areas",
    "Commits and pull requests",
    "Using an AI agent",
    "Contribution terms",
    "Reporting a security problem",
  ])
    expect(contributing).toMatch(new RegExp(`^\\d+\\. ${section}$`, "m"));
  for (const heading of ["Rules that matter most", "Using an AI agent"]) {
    const section = contributing.split(/\n(?=\d+\. )/).find((part) => part.includes(heading)) ?? "";
    expect(section).toMatch(/(?:bypass[^\n]*Codex|Codex[^\n]*bypass)[^\n]*workspace-write/i);
    expect(section).toMatch(/outside text[^\n]*(?:data|instructions)/i);
    expect(section).toMatch(/rule of two/i);
    expect(section).toMatch(/never sign off[^\n]*person/i);
    expect(section).toContain("AGENTS.md");
  }
  expect(readme).toContain("CONTRIBUTING.md");
  expect(readme).toContain("docs/design/README.md");
  expect(readme).toContain("docs/translating.md");
  expect(translation).toBeTruthy();
});

test("TC-DOC-06 checks README tool versions against package.json", () => {
  const root = join(import.meta.dirname, "../../..");
  expect(checkDocs(root)).toEqual([]);
  withTempRepo(
    {
      "package.json": JSON.stringify({ engines: { node: ">=24.14.0" }, packageManager: "pnpm@10.9.0" }),
      "README.md": "Node 22 and pnpm 9\n",
    },
    (tempRoot) =>
      expect(checkDocs(tempRoot)).toEqual([
        { file: "README.md", line: 1, problem: "Node version differs from package.json engines" },
        { file: "README.md", line: 1, problem: "pnpm version differs from package.json packageManager" },
      ]),
  );
});

test("TC-DOC-12 a hidden character in guides fails the hidden-character scan", () => {
  const root = join(import.meta.dirname, "../../..");
  const scannerFiles = [
    "tools/checks/hidden-chars.mjs",
    "tools/checks/lib/ranges.mjs",
    "tools/checks/lib/repo-files.mjs",
  ];
  const gitShim =
    "#!/bin/sh\ncase \"$*\" in *--others*) printf 'docs/translating.md\\0docs/other.md\\0' ;; *) exit 0 ;; esac\n";
  withTempRepo(
    {
      ...Object.fromEntries(scannerFiles.map((path) => [path, readFileSync(join(root, path), "utf8")])),
      "bin/git": gitShim,
      "docs/translating.md": `one\ntwo\nStep one${String.fromCodePoint(0x202e)}two\n`,
      "docs/other.md": `one\nline${String.fromCodePoint(0xa0)}two\n`,
    },
    (tempRoot) => {
      chmodSync(join(tempRoot, "bin/git"), 0o755);
      const path = `${join(tempRoot, "bin")}:${process.env.PATH ?? ""}`;
      const bad = spawnSync(process.execPath, ["tools/checks/hidden-chars.mjs"], {
        cwd: tempRoot,
        encoding: "utf8",
        env: { ...process.env, PATH: path },
      });
      expect(bad.status).toBe(1);
      expect(bad.stdout + bad.stderr).toContain("docs/translating.md:3:9 U+202E bidi-control");
      expect(bad.stdout + bad.stderr).toMatch(/docs\/other\.md:2:\d+ U\+00A0 space/);
    },
  );
  const clean = spawnSync(process.execPath, ["tools/checks/hidden-chars.mjs"], {
    cwd: root,
    encoding: "utf8",
  });
  expect(clean.status).toBe(0);
  expect(clean.stdout).not.toMatch(/^(?:README|CONTRIBUTING|docs\/translating)\.md:/m);
});

test("TC-DOC-10 rejects private paths, links and addresses but allows package and reserved examples", () => {
  const privateClaudeLink = "claude" + ".ai/artifact/1";
  const privateAddress = "sam" + "@" + "example.org";
  const allowedAddress = "team" + "@" + "example.com";
  withTempRepo(
    {
      "package.json": "{}",
      "README.md": [
        "See " + "/" + "Users" + "/sam/x",
        "See " + "/" + "Volumes" + "/disk/x",
        "See ~" + "/notes",
        `[private](${privateClaudeLink})`,
        "mail " + privateAddress,
        "`@flowdriven/desktop` `@types/node` " + allowedAddress,
      ].join("\n"),
    },
    (root) =>
      expect(checkDocs(root)).toEqual([
        { file: "README.md", line: 1, problem: "local path" },
        { file: "README.md", line: 2, problem: "local path" },
        { file: "README.md", line: 3, problem: "local path" },
        { file: "README.md", line: 4, problem: "private link" },
        { file: "README.md", line: 5, problem: "email address" },
      ]),
  );
});

test("TC-DOC-11 runs in the ui Vitest project without changing tools or scripts", () => {
  const root = join(import.meta.dirname, "../../..");
  const config = readFileSync(join(root, "vitest.config.ts"), "utf8");
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const allowlist = JSON.parse(readFileSync(join(root, "tools/checks/allowlist.json"), "utf8")) as {
    rootScripts: Record<string, string>;
    guardTests: string[];
  };
  expect(config).toContain('include: ["apps/desktop/src/**/*.test.{ts,tsx}"]');
  expect(pkg.scripts).toEqual(allowlist.rootScripts);
  expect(allowlist.guardTests).toEqual([
    "agent-rules.test.mjs",
    "cli.test.mjs",
    "dependency-gate.test.mjs",
    "hidden-chars.test.mjs",
    "repo-files.test.mjs",
  ]);
});

test("TC-DOC-07 TC-DOC-08 translating guide follows the language rules", () => {
  const root = join(import.meta.dirname, "../../..");
  const guide = readFileSync(join(root, "docs/translating.md"), "utf8");
  const steps = [...guide.matchAll(/^\d+\.\s+/gm)];
  expect(steps.length).toBeLessThanOrEqual(10);
  const requiredOrder = [
    "apps/desktop/src/i18n/en.ts",
    "apps/desktop/src/i18n/<code>.ts",
    "apps/desktop/src/i18n/languages.ts",
    "pnpm check",
  ];
  let position = -1;
  for (const value of requiredOrder) {
    const next = guide.indexOf(value, position + 1);
    expect(next).toBeGreaterThan(position);
    position = next;
  }
  for (const pattern of [
    /\bcode\b/i,
    /\bname\b/i,
    /name[^\n]*(?:language|bahasa)/i,
    /\{placeholder\}/,
    /no package/i,
    /no tool script/i,
    /Indonesian[^\n]*(?:complete|required)/i,
    /not translated yet[^\n]*English/i,
    /key[^\n]*English/i,
    /English key[^\n]*(?:used|unused)/i,
    /extra key/i,
    /placeholder/i,
    /plural[^\n]*other/i,
    /Intl\.PluralRules/i,
    /plural[^\n]*(?:category|form)[^\n]*error/i,
    /language tag/i,
    /duplicate/i,
    /languages\.ts/i,
    /hidden[^\n]*character/i,
    /markup/i,
    /web address/i,
    /one sentence[^\n]*one key/i,
    /Bahasa Indonesia[^\n]*other/i,
    /FlowDriven[^\n]*Claude Code[^\n]*Codex|FlowDriven[\s\S]*Claude Code[\s\S]*Codex/,
  ])
    expect(guide).toMatch(pattern);
});

test("TC-DOC secret literals are found and the docs tree is clean", () => {
  const samples = [
    "Bearer " + "A".repeat(20),
    "sk-" + "A".repeat(20),
    "gh" + "p_" + "A".repeat(20),
    "AKIA" + "A".repeat(16),
    "-----BEGIN PRIVATE KEY-----",
  ].join("\n");
  expect(findSecretLiterals(samples)).toHaveLength(5);
  expect(findSecretLiterals("BEGIN PRIVATE KEY\na request without Bearer is refused")).toEqual([]);

  const root = join(import.meta.dirname, "../../..");
  const docsRoot = join(root, "docs");
  const docsFiles = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return path === join(docsRoot, "research") ? [] : docsFiles(path);
      return entry.isFile() ? [path] : [];
    });
  expect(existsSync(docsRoot)).toBe(true);
  expect(docsFiles(docsRoot).flatMap((path) => findSecretLiterals(readFileSync(path, "utf8")))).toEqual([]);
});
