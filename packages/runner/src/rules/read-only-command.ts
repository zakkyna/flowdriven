import { opendirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { hasParentPart } from "../claude/paths.ts";

// Match complete option names. In particular, GNU tools can expand a long-option
// prefix, and the short flags have different meanings in different programs.
const options = new Map([
  ["ls", /^(?:-[1aAdfghilnoqrstux]+|--(?:all|almost-all|directory|human-readable))$/],
  ["cat", /^(?:-[AbEnstTuv]+|--(?:number|number-nonblank|show-all|show-ends|show-tabs|squeeze-blank))$/],
  ["head", /^(?:-\d+|-[cn]\d*|-[qv]+|--(?:bytes|lines|quiet|silent|verbose))$/],
  ["tail", /^(?:-\d+|-[cn]\d*|-[qv]+|--(?:bytes|lines|quiet|silent|verbose))$/],
  ["wc", /^(?:-[cLlmw]+|--(?:bytes|chars|lines|max-line-length|words))$/],
  [
    "grep",
    /^(?:-[bcEFHhilnqsvwx]+|--(?:count|extended-regexp|fixed-strings|ignore-case|line-number|no-filename|with-filename|invert-match|word-regexp|line-regexp|quiet|silent|only-matching))$/,
  ],
  [
    "rg",
    /^(?:-[cFHhilnqsvwx]+|--(?:count|fixed-strings|ignore-case|line-number|no-filename|with-filename|invert-match|word-regexp|line-regexp|quiet|only-matching))$/,
  ],
  ["find", /^-(?:name|iname|type|print|print0|mindepth|maxdepth)$/],
  ["stat", /^(?:-[flnqrsct]+|--(?:file-system|format|printf|terse))$/],
  ["pwd", /^-[LP]$/],
]);

const wordParts = /(?:[A-Za-z0-9_./,:@%+=-]+|'[^']*'|"[^"]*")+/gy;

export function readOnlyCommand(
  command: string,
  cwd: string,
): { program: string; paths: string[]; findRoots: string[] } | undefined {
  if (!isAbsolute(cwd) || /[^\x20-\x7e]|[;&|><`$~{}\\]/.test(command)) return undefined;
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
  const program = executable.replace(/^\/(?:usr\/)?bin\//, "");
  const allowedOption = options.get(program);
  if (!allowedOption) return undefined;
  let needsPattern = program === "grep" || program === "rg";
  let findExpression = false;
  const paths: string[] = [];
  const findRoots: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("-")) {
      if (!allowedOption.test(arg)) return undefined;
      findExpression = true;
    } else if (needsPattern) {
      if (arg.includes("/")) return undefined;
      needsPattern = false;
    } else {
      // find treats these words as expressions even when the shell quoted them.
      if (program === "find" && ["!", "(", ")", ","].includes(arg)) return undefined;
      const path = resolve(cwd, arg);
      paths.push(path);
      if (program === "find" && !findExpression) findRoots.push(path);
    }
  }
  // ripgrep searches directories recursively and can consult ignore files along
  // the way. Only explicit file searches can be checked as individual reads.
  if (program === "rg" && paths.length === 0) return undefined;
  if (program === "find" && findRoots.length === 0) findRoots.push(cwd);
  if ((paths.length === 0 || findRoots.includes(cwd)) && !paths.includes(cwd)) paths.push(cwd);
  return { program, paths, findRoots };
}

export function readOnlyCommandInScope(
  command: NonNullable<ReturnType<typeof readOnlyCommand>>,
  canRead: (path: string) => boolean,
): boolean {
  if (!command.paths.every(canRead)) return false;
  try {
    if (["cat", "head", "tail", "wc", "grep", "rg"].includes(command.program)) {
      return command.paths.every((path) => {
        const file = statSync(path, { throwIfNoEntry: false });
        return !file || file.isFile() || (command.program !== "rg" && file.isDirectory());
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
