import { opendirSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { hasParentPart } from "../claude/paths.ts";

// Match complete option names. In particular, GNU tools can expand a long-option
// prefix, and the short flags have different meanings in different programs.
const options = new Map([
  ["/bin/ls", /^(?:-[1aAdfghilnoqrstux]+|--(?:all|almost-all|directory|human-readable))$/],
  ["/bin/cat", /^(?:-[AbEnstTuv]+|--(?:number|number-nonblank|show-all|show-ends|show-tabs|squeeze-blank))$/],
  ["/usr/bin/head", /^(?:-\d+|-[cn]\d*|-[qv]+|--(?:bytes|lines|quiet|silent|verbose))$/],
  ["/usr/bin/tail", /^(?:-\d+|-[cn]\d*|-[qv]+|--(?:bytes|lines|quiet|silent|verbose))$/],
  ["/usr/bin/wc", /^(?:-[cLlmw]+|--(?:bytes|chars|lines|max-line-length|words))$/],
  [
    "/usr/bin/grep",
    /^(?:-[bcEFHhilnqsvwx]+|--(?:count|extended-regexp|fixed-strings|ignore-case|line-number|no-filename|with-filename|invert-match|word-regexp|line-regexp|quiet|silent|only-matching))$/,
  ],
  ["/usr/bin/find", /^-(?:name|iname|type|print|print0|mindepth|maxdepth)$/],
  ["/usr/bin/stat", /^(?:-[flnqrsct]+|--(?:file-system|format|printf|terse))$/],
]);
const findValues = new Map([
  ["-name", /^[^/-][^/]*$/],
  ["-iname", /^[^/-][^/]*$/],
  ["-type", /^[fdl]$/],
  ["-mindepth", /^\d+$/],
  ["-maxdepth", /^\d+$/],
]);

const wordParts = /(?:[A-Za-z0-9_./,:@%+=-]+|'[^']*'|"[^"]*")+/gy;

export function readOnlyCommand(
  command: string,
  cwd: string,
): { program: string; paths: string[]; findRoots: string[] } | undefined {
  if (/[^\x20-\x7e]|[;&|><`$~{}\\]/.test(command)) return undefined;
  const words: string[] = [];
  const line = command.trim();
  for (let offset = 0; offset < line.length; ) {
    wordParts.lastIndex = offset;
    const match = wordParts.exec(line);
    if (!match || (wordParts.lastIndex < line.length && line[wordParts.lastIndex] !== " ")) return undefined;
    const word = match[0].replace(/'([^']*)'|"([^"]*)"/g, (_match, single, double) => single ?? double);
    if (!word || word.startsWith("=") || hasParentPart(word)) return undefined;
    words.push(word);
    offset = wordParts.lastIndex;
    while (line[offset] === " ") offset++;
  }
  const [executable = "", ...args] = words;
  if (executable === "/bin/pwd" && args.length === 0 && isAbsolute(cwd))
    return { program: "pwd", paths: [cwd], findRoots: [] };
  const allowedOption = options.get(executable);
  if (!allowedOption) return undefined;
  const program = basename(executable);
  let needsPattern = program === "grep";
  let findExpression = false;
  const paths: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg.startsWith("-")) {
      if (program !== "find" && (paths.length > 0 || (program === "grep" && !needsPattern))) return undefined;
      if (program === "stat") {
        const formatOption = /^-[lnqrsc]*[ft]/.exec(arg);
        if (formatOption) {
          if (arg.length === formatOption[0].length && args[++index] === undefined) return undefined;
          continue;
        }
      }
      if (!allowedOption.test(arg)) return undefined;
      if (program === "find") {
        findExpression = true;
        const value = findValues.get(arg);
        if (value && !value.test(args[++index] ?? "")) return undefined;
      } else if ((program === "head" || program === "tail") && (arg === "-n" || arg === "-c")) {
        if (!/^\d+$/.test(args[++index] ?? "")) return undefined;
      }
    } else if (needsPattern) {
      if (arg.includes("/")) return undefined;
      needsPattern = false;
    } else {
      if (!isAbsolute(arg) || findExpression) return undefined;
      paths.push(arg);
    }
  }
  if (paths.length === 0) return undefined;
  return { program, paths, findRoots: program === "find" ? paths : [] };
}

export function readOnlyCommandInScope(
  command: NonNullable<ReturnType<typeof readOnlyCommand>>,
  canRead: (path: string) => boolean,
): boolean {
  if (!command.paths.every(canRead)) return false;
  try {
    if (command.program === "grep")
      return command.paths.every((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
    if (["cat", "head", "tail", "wc"].includes(command.program)) {
      return command.paths.every((path) => {
        const file = statSync(path, { throwIfNoEntry: false });
        return !file || file.isFile() || file.isDirectory();
      });
    }
    const directories = command.findRoots.filter((path) =>
      statSync(path, { throwIfNoEntry: false })?.isDirectory(),
    );
    let remaining = 2048;
    for (const directory of directories) {
      const entries = opendirSync(directory);
      try {
        for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
          const path = join(directory, entry.name);
          if (--remaining < 0 || !canRead(path)) return false;
          if (entry.isDirectory()) directories.push(path);
        }
      } finally {
        entries.closeSync();
      }
    }
    return true;
  } catch {
    return false;
  }
}
