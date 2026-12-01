import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { classifyCommand, gitSubcommand } from "@flowdriven/sdk";
import { REFUSED_FLAGS } from "../claude/args.ts";
import { hasParentPart, isInside } from "../claude/paths.ts";
import { protectedPath } from "../claude/protected.ts";
import { DROP } from "./route.ts";

const runsAnything = new Set(
  ". source sh bash zsh dash ksh csh tcsh fish noglob nocorrect env xargs nohup nice time timeout exec eval command sudo su doas osascript open script expect watch npx pnpx bunx curl wget ssh scp sftp rsync nc telnet ftp xcrun arch caffeinate ssh-agent taskpolicy sandbox-exec launchctl shortcuts automator crontab at batch lldb gdb dtrace dtruss strace ltrace valgrind stdbuf setsid unbuffer flock screen tmux parallel chroot pkexec runuser busybox builtin coproc trap pwsh repeat foreach select case if while until for function alias unalias hash rehash enable disable functions unfunction autoload zmodload emulate setopt unsetopt set shopt export typeset declare local readonly unset fc r cd pushd popd ulimit umask gh dig host nslookup ping ping6 whois traceroute traceroute6 mtr socat ncat openssl tftp uvx pipx bundle docker podman codex claude gemini agy copilot opencode aider goose cursor-agent amp crush qwen".split(
    " ",
  ),
);
const interpreters = new Set(
  "node nodejs python python3 ruby perl php deno bun lua dart npm pnpm yarn pip pip3 uv poetry gem cargo go brew composer swift awk gawk mawk nawk tclsh rscript".split(
    " ",
  ),
);
// find actions that delete, write files or run other programs.
const FIND_ACTS = new Set("-delete -exec -execdir -ok -okdir -fprint -fprint0 -fprintf -fls".split(" "));
const NETWORK_GIT = new Set(
  "fetch pull clone ls-remote remote submodule send-email request-pull daemon instaweb http-backend imap-send svn p4".split(
    " ",
  ),
);
const commandPrefixes = new Set("then do else elif while until if ! time".split(" "));

function inCommandPosition(tokens: string[], index: number): boolean {
  while (index > 0 && commandPrefixes.has(tokens[index - 1] ?? "")) index--;
  return index === 0 || [";", "&&", "||", "|", "&", "(", ")"].includes(tokens[index - 1] ?? "");
}

type ResolveEntry = { resolved: string | undefined; missing: boolean };

function resolveCached(path: string, cache: Map<string, ResolveEntry>): string | undefined {
  if (!isAbsolute(path) || hasParentPart(path)) return undefined;
  const hit = cache.get(path);
  if (hit !== undefined) return hit.resolved;
  let current = path;
  const visited: { key: string; base: string }[] = [];
  let resolved: string | undefined;
  for (;;) {
    const cached = cache.get(current);
    if (cached !== undefined) {
      resolved = cached.resolved;
      break;
    }
    try {
      resolved = realpathSync.native(current);
      cache.set(current, { resolved, missing: false });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        cache.set(current, { resolved: undefined, missing: false });
        resolved = undefined;
        break;
      }
      try {
        lstatSync(current);
        cache.set(current, { resolved: undefined, missing: false });
        resolved = undefined;
        break;
      } catch (statError) {
        const statCode = (statError as NodeJS.ErrnoException).code;
        if (statCode !== "ENOENT" && statCode !== "ENOTDIR") {
          cache.set(current, { resolved: undefined, missing: false });
          resolved = undefined;
          break;
        }
      }
      const parent = dirname(current);
      if (parent === current) {
        cache.set(current, { resolved: undefined, missing: false });
        resolved = undefined;
        break;
      }
      visited.push({ key: current, base: basename(current) });
      const parentCached = cache.get(parent);
      if (parentCached?.missing) {
        resolved = parentCached.resolved;
        break;
      }
      current = parent;
    }
  }
  for (let i = visited.length - 1; i >= 0; i--) {
    const item = visited[i];
    if (!item) continue;
    resolved = resolved === undefined ? undefined : join(resolved, item.base);
    cache.set(item.key, { resolved, missing: resolved !== undefined });
  }
  if (!cache.has(path)) cache.set(path, { resolved, missing: false });
  return resolved;
}

function normalizePath(path: string, cache: Map<string, ResolveEntry>): string | undefined {
  const resolved = resolveCached(path, cache);
  if (!resolved) return undefined;
  const unaliased = resolved.replace(/^\/System\/Volumes\/Data(?=\/|$)/i, "") || "/";
  return unaliased === resolved ? resolved : resolveCached(unaliased, cache);
}

export function commandRefusal(pattern: string): string | undefined {
  const words = pattern.split(" ");
  const program = (words[0] ?? "").toLowerCase();
  if (program.startsWith("-")) return DROP.runsAnything;
  if (
    classifyCommand(pattern) ||
    program === "dd" ||
    (program === "find" && words.some((word) => FIND_ACTS.has(word))) ||
    (program === "git" && (words.includes("clean") || (words.includes("reset") && words.includes("--hard"))))
  )
    return DROP.riskyCommand;
  if (
    runsAnything.has(program) ||
    (program === "git" && gitSubcommand(words) === "config") ||
    (program === "git" && (words.includes("foreach") || (words.includes("bisect") && words.includes("run"))))
  )
    return DROP.runsAnything;
  if (words.some((word) => protectedPath(word.replace(/[=:,@]/g, "/")))) return DROP.protectedPath;
  // A name with a version, such as python3.13 or pip3.13, is the same interpreter as its plain name.
  const interpreter =
    interpreters.has(program) || /^(python|pip|ruby|perl|php|node|lua|tclsh)[0-9][0-9.]*$/.test(program);
  if (interpreter && pattern.endsWith(" *")) return DROP.interpreterWildcard;
  if (program === "git") {
    const subcommand = gitSubcommand(words);
    if (subcommand === undefined || subcommand === "*") return DROP.gitSubcommand;
    if (NETWORK_GIT.has(subcommand)) return DROP.runsAnything;
    if (subcommand === "push") {
      const index = words.findIndex((_, i) => gitSubcommand(words.slice(0, i + 1)) === subcommand);
      const remote = words.slice(index + 1).find((word) => !word.startsWith("-"));
      if (remote === undefined || !/^[A-Za-z0-9_-]+$/.test(remote)) return DROP.pushRemote;
    }
  }
  return undefined;
}

// Tokenise only shell text whose words can be known before execution. Quoted strings are
// kept as words; shell -c and eval arguments are checked again as shell source.
export function unsafeShellLine(
  line: string,
  scope?: { roots: string[]; projectRoot?: string },
  depth = 0,
  resolvedScope?: {
    roots: string[];
    projectRoot?: string;
    checked: Set<string>;
    resolved: Map<string, ResolveEntry>;
  },
  budget = { checks: 0 },
): boolean {
  if (depth > 0 && ++budget.checks > 600) return true;
  if (scope && !resolvedScope) {
    const resolved = new Map<string, ResolveEntry>();
    const roots = scope.roots.map((root) => normalizePath(root, resolved));
    const projectRoot = scope.projectRoot ? normalizePath(scope.projectRoot, resolved) : undefined;
    if (roots.some((root) => root === undefined) || (scope.projectRoot && !projectRoot)) return true;
    resolvedScope = {
      roots: roots.filter((root): root is string => root !== undefined).map((root) => root.toLowerCase()),
      ...(projectRoot ? { projectRoot: projectRoot.toLowerCase() } : {}),
      checked: new Set<string>(),
      resolved,
    };
  }
  if (depth > 12) return true;
  const tokens: string[] = [];
  let word = "";
  let started = false;
  let quote: "single" | "double" | undefined;
  const flush = () => {
    if (started) tokens.push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? "";
    if (quote === "single") {
      if (c === "'") quote = undefined;
      else word += c;
      started = true;
      continue;
    }
    if (c === "'" && quote === undefined) {
      quote = "single";
      started = true;
      continue;
    }
    if (c === '"') {
      quote = quote === "double" ? undefined : "double";
      started = true;
      continue;
    }
    if (c === "\\") {
      const next = line[++i];
      if (next === undefined) return true;
      if (quote === "double" && !["$", "`", '"', "\\", "\n"].includes(next)) word += "\\";
      if (next !== "\n") word += next;
      started = true;
      continue;
    }
    if (c === "$" || c === "`" || (quote === undefined && "{*?[~".includes(c))) return true;
    if (quote === undefined && /[ \t\r\n]/.test(c)) {
      flush();
      if (c === "\n") tokens.push(";");
      continue;
    }
    if (quote === undefined && ";&|()<>".includes(c)) {
      if (c === "(" && (started || tokens.at(-1) === ")" || !inCommandPosition(tokens, tokens.length)))
        return true;
      flush();
      let op = c;
      const next = line[i + 1];
      if (
        (c === "<" && (next === "<" || next === ">")) ||
        (c === ">" && (next === ">" || next === "|" || next === "&")) ||
        (c === "&" && (next === "&" || next === ">")) ||
        (c === "|" && next === "|")
      ) {
        op += next;
        i++;
      }
      if (op === "<<") return true;
      tokens.push(op);
      continue;
    }
    word += c;
    started = true;
  }
  if (quote) return true;
  flush();
  const shells = new Set("sh bash zsh dash ksh fish csh tcsh".split(" "));
  const agents = new Set(
    "claude codex gemini agy copilot opencode aider goose cursor-agent amp crush qwen".split(" "),
  );
  const separators = new Set([";", "&&", "||", "|", "&", "(", ")"]);
  const redirections = new Set(["<", ">", ">>", "<>", ">|", ">&", "&>"]);
  const hasShell = tokens.some((token) =>
    shells.has(
      token
        .normalize("NFKC")
        .toUpperCase()
        .toLowerCase()
        .split(/[/=,:@]/)
        .at(-1) ?? "",
    ),
  );
  let redirect = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (separators.has(token)) {
      if (redirect) return true;
      continue;
    }
    if (redirections.has(token)) {
      if (redirect) return true;
      redirect = true;
      continue;
    }
    if (redirect && token.startsWith("!")) return true;
    if (/[^\x20-\x7e]/.test(token) || token.startsWith("=")) return true;
    const lower = token.normalize("NFKC").toUpperCase().toLowerCase();
    const parts = lower.split(/[/=,:@]/);
    const strippedParts = lower.replace(/^-[a-z]+/, "").split(/[/=,:@]/);
    const last = parts.at(-1) ?? "";
    const protectedNames = [
      ".git",
      ".claude",
      ".mcp.json",
      ".claude.json",
      ".codex",
      "keychains",
      "security",
      "..",
    ];
    if (
      parts.some((part) => protectedNames.includes(part)) ||
      strippedParts.some((part) => protectedNames.includes(part)) ||
      REFUSED_FLAGS.some((flag) => lower === flag || lower.startsWith(`${flag}=`)) ||
      lower === "--full-auto" ||
      /dangerously|danger-full-access|bypasspermissions/.test(lower)
    )
      return true;
    if (/^(BASH_ENV|ZDOTDIR)\+?=/.test(token) || (hasShell && /^ENV\+?=/.test(token))) return true;
    if ((token.match(/\//g) ?? []).length > 64) return true;
    if (resolvedScope && !resolvedScope.checked.has(token)) {
      resolvedScope.checked.add(token);
      const candidates: { path: string; parent: boolean }[] = [];
      for (let idx = 0; idx < token.length; idx++) {
        if (token[idx] === "/" && (idx === 0 || token[idx - 1] !== "/"))
          candidates.push({
            path: token.slice(idx),
            parent:
              idx === 0 ||
              !/[a-zA-Z0-9_.-]/.test(token[idx - 1] ?? "") ||
              /^-[a-zA-Z]+$/.test(token.slice(0, idx)),
          });
      }
      for (const item of candidates) {
        const folded = normalizePath(item.path, resolvedScope.resolved)?.toLowerCase();
        if (!folded) return true;
        const inProject =
          resolvedScope.projectRoot !== undefined && isInside(resolvedScope.projectRoot, folded);
        if (
          !inProject &&
          resolvedScope.roots.some(
            (root) => isInside(root, folded) || (item.parent && folded !== "/" && isInside(folded, root)),
          )
        )
          return true;
      }
    }
    const commandPosition = inCommandPosition(tokens, i);
    if (
      agents.has(last) ||
      ["cd", "pushd", "popd"].includes(last) ||
      (commandPosition && ["source", "."].includes(last))
    )
      return true;
    if (last === "eval") {
      if (unsafeShellLine(tokens.slice(i + 1).join(" "), scope, depth + 1, resolvedScope, budget))
        return true;
    }
    if (last === "env") {
      for (let j = i + 1; j < tokens.length && !separators.has(tokens[j] ?? ""); j++) {
        const flag = tokens[j] ?? "";
        if (redirections.has(flag)) {
          j++;
          continue;
        }
        if (/^[0-9]+$/.test(flag) && redirections.has(tokens[j + 1] ?? "")) {
          j += 2;
          continue;
        }
        if (flag === "--") break;
        if (flag.startsWith("--s")) return true;
        if (flag.startsWith("-") && !flag.startsWith("--")) {
          if (flag.slice(1).includes("S")) return true;
          if (["-u", "-C", "-P", "-a"].includes(flag)) j++;
          continue;
        }
        if (flag.startsWith("--")) {
          if (["--unset", "--chdir", "--argv0"].includes(flag)) j++;
          continue;
        }
        if (flag.includes("=")) continue;
        break;
      }
    }
    if (shells.has(last)) {
      let script: string | undefined;
      let bad = false;
      for (let j = i + 1; j < tokens.length && !separators.has(tokens[j] ?? ""); j++) {
        const flag = tokens[j] ?? "";
        if (flag === "--") break;
        if (
          /^[-+][a-zA-Z]*[oO][a-zA-Z]*$/.test(flag) ||
          flag === "--rcfile" ||
          flag.startsWith("--rcfile=") ||
          flag === "--init-file" ||
          flag.startsWith("--init-file=")
        ) {
          bad = true;
          break;
        }
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(flag)) {
          const nextIdx = tokens[j + 1] === "--" ? j + 2 : j + 1;
          const candidate = tokens[nextIdx];
          if (
            candidate === undefined ||
            separators.has(candidate) ||
            redirections.has(candidate) ||
            candidate.startsWith("-") ||
            candidate.startsWith("+")
          ) {
            bad = true;
          } else {
            script = candidate;
          }
          break;
        }
        if (!flag.startsWith("-") && !flag.startsWith("+")) break;
      }
      if (bad || script === undefined || unsafeShellLine(script, scope, depth + 1, resolvedScope, budget))
        return true;
    }
    if (redirect) redirect = false;
  }
  return redirect;
}
