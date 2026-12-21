import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export type DocsFinding = { file: string; line: number; problem: string };

const guideNames = ["README.md", "CONTRIBUTING.md", "docs/translating.md"];
const pnpmBuiltins = new Set([
  "add",
  "approve-builds",
  "audit",
  "completion",
  "config",
  "dedupe",
  "deploy",
  "dlx",
  "env",
  "exec",
  "fetch",
  "help",
  "import",
  "install",
  "link",
  "list",
  "pack",
  "patch",
  "patch-commit",
  "prune",
  "publish",
  "remove",
  "root",
  "setup",
  "start",
  "store",
  "uninstall",
  "unlink",
  "update",
  "why",
  "version",
  "--filter",
]);
const codePathExtensions = new Set([".md", ".ts", ".tsx", ".json", ".mjs", ".css"]);

function documentLines(text: string): Array<{ line: number; text: string; fenced: boolean }> {
  let fence: string | undefined;
  return text.split("\n").flatMap((value, index) => {
    const marker = value.match(/^\s*(```+|~~~+)/)?.[1];
    if (marker) {
      if (!fence) fence = marker[0];
      else if (fence === marker[0]) fence = undefined;
      return [{ line: index + 1, text: value, fenced: true }];
    }
    return [{ line: index + 1, text: value, fenced: Boolean(fence) }];
  });
}

function headingSlugs(text: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  for (const line of documentLines(text).filter((item) => !item.fenced)) {
    const match = line.text.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const base = (match[1] ?? "")
      .replace(/`([^`]*)`/g, "$1")
      .toLocaleLowerCase("en")
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s+/g, "-");
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    slugs.add(count ? `${base}-${count}` : base);
  }
  return slugs;
}

function isCodePath(value: string): boolean {
  return (
    !/\s|<|:\/\//.test(value) &&
    !/^[@\-$~#/]/.test(value) &&
    (value.includes("/") || codePathExtensions.has(value.slice(value.lastIndexOf("."))))
  );
}

function pathExists(root: string, path: string): boolean {
  const target = resolve(root, path);
  if (!target.startsWith(`${resolve(root)}${sep}`) && target !== resolve(root)) return false;
  if (path.endsWith("/")) return existsSync(target) && statSync(target).isDirectory();
  return existsSync(target);
}

export function findSecretLiterals(text: string): Array<{ line: number; problem: string }> {
  const patterns = [
    /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/,
    /\bsk-[A-Za-z0-9_-]{20,}/,
    /\bghp_[A-Za-z0-9]{20,}/,
    /\bAKIA[0-9A-Z]{16}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  ];
  return text
    .split("\n")
    .flatMap((value, index) =>
      patterns.flatMap((pattern) =>
        pattern.test(value) ? [{ line: index + 1, problem: "secret literal" }] : [],
      ),
    );
}

export function checkDocs(root: string): DocsFinding[] {
  const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts?: Record<string, unknown>;
    engines?: { node?: string };
    packageManager?: string;
  };
  const scripts = packageJson.scripts ?? {};
  const findings: DocsFinding[] = [];
  for (const file of guideNames) {
    const fullPath = join(root, file);
    if (!existsSync(fullPath)) continue;
    const text = readFileSync(fullPath, "utf8");
    const visibleLines = documentLines(text);
    if (file === "README.md") {
      const nodeVersion = packageJson.engines?.node?.match(/\d+\.\d+\.\d+/)?.[0];
      if (nodeVersion && !new RegExp(`Node ${nodeVersion.replaceAll(".", "\\.")} or later`).test(text))
        findings.push({ file, line: 1, problem: "Node version differs from package.json engines" });
      const pnpmVersion = packageJson.packageManager?.match(/^pnpm@(\d+\.\d+\.\d+)/)?.[1];
      if (pnpmVersion && !new RegExp(`pnpm ${pnpmVersion.replaceAll(".", "\\.")}`).test(text))
        findings.push({ file, line: 1, problem: "pnpm version differs from package.json packageManager" });
    }
    for (const { line, text: sourceLine } of visibleLines) {
      const plain = sourceLine.replace(/(?:\/(?:Users|Volumes|home)\/|~\/)[^\s)`]*<[^>]+>[^\s)`]*/g, "");
      if (/\/(?:Users|Volumes|home)\/[^\s)`]+|\b[A-Z]:\\Users\\[^\s)`]+|~\/[^\s)`]+/.test(plain)) {
        findings.push({ file, line, problem: "local path" });
      }
      if (/\b[a-z][a-z0-9+.-]*\.ai\/artifact\//i.test(plain))
        findings.push({ file, line, problem: "private link" });
      if (
        /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(plain) &&
        !/@(?:example\.com|example\.test)\b/i.test(plain)
      ) {
        findings.push({ file, line, problem: "email address" });
      }

      const commandText = sourceLine.replace(/^\s*\$\s*/, "");
      for (const match of commandText.matchAll(/\bpnpm\s+([\w:@./-]+)(?:\s+([\w:@./-]+))?/g)) {
        const command = match[1] ?? "";
        let name = command;
        if (command === "run") {
          name = match[2] ?? "";
          if (!name) continue;
        } else if (command.startsWith("--")) continue;
        if (/^\d/.test(command) || command.includes("@")) continue;
        if (pnpmBuiltins.has(command)) continue;
        if (!(name in scripts)) {
          findings.push({
            file,
            line,
            problem: `pnpm ${command === "run" ? `run ${name}` : name}: not a script in package.json`,
          });
        }
      }

      for (const match of visibleLines.find((item) => item.line === line)?.fenced
        ? []
        : sourceLine.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)) {
        const href = (match[2] ?? "").trim();
        if (/^(?:[a-z]+:|\/\/)/i.test(href)) continue;
        if (/\b[a-z][a-z0-9+.-]*\.ai\/artifact\//i.test(href)) continue;
        const [targetPath, anchor] = href.split("#", 2);
        const decoded = decodeURIComponent(targetPath ?? "");
        const linkTarget = targetPath ? resolve(root, dirname(file), decoded) : fullPath;
        let checkTarget = linkTarget;
        if (existsSync(checkTarget) && statSync(checkTarget).isDirectory())
          checkTarget = join(checkTarget, "README.md");
        const relativePath = relative(root, checkTarget).split(sep).join("/");
        if (!existsSync(checkTarget)) {
          findings.push({ file, line, problem: `${href}: file not found` });
        } else if (
          anchor &&
          !headingSlugs(readFileSync(checkTarget, "utf8")).has(decodeURIComponent(anchor).toLowerCase())
        ) {
          findings.push({ file, line, problem: `${relativePath}#${anchor}: heading not found` });
        }
      }

      for (const match of sourceLine.matchAll(/`([^`]+)`/g)) {
        const value = match[1] ?? "";
        if (
          !isCodePath(value) ||
          /\b[a-z][a-z0-9+.-]*\.ai\/artifact\//i.test(value) ||
          value.startsWith(".workflow/") ||
          value.startsWith("docs/research/")
        )
          continue;
        if (!pathExists(root, value)) findings.push({ file, line, problem: `${value}: path not found` });
      }
    }
    findings.push(...findSecretLiterals(text).map(({ line, problem }) => ({ file, line, problem })));
  }
  return findings;
}
