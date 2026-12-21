import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const assistant = dirname(fileURLToPath(import.meta.url));

function scanAssistant(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const findings: string[] = [];
  for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const source = readFileSync(join(folder, file), "utf8").replace(
      /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/g,
      (match, quoted: string | undefined) => quoted ?? " ".repeat(match.length),
    );
    for (const word of ["setSetting", "confirmFlow", "makeRule", "resolveApproval", "setSchedule"]) {
      if (source.includes(word)) findings.push(`${file}: forbidden text ${word}`);
    }
    const imports =
      /\b(?:import|export)\s+(?:type\s+)?(?:[^;"'()]*?\s+from\s+)?["']([^"']+)["']|\b(?:import|require)\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
    for (const match of source.matchAll(imports)) {
      const name = match[1] ?? match[2] ?? "";
      const target = posix
        .normalize(posix.join("assistant", posix.dirname(file.split("\\").join("/")), name))
        .replace(/\.(?:ts|js)$/, "");
      const readerOnly = /^import\s+type\s*\{\s*StoreReader\s*,?\s*\}\s+from\s*/.test(match[0]);
      const allowed =
        name.startsWith(".") &&
        (target.startsWith("assistant/") ||
          target === "agents/registry" ||
          target.startsWith("inputs/") ||
          (target === "storage" && readerOnly));
      if (!allowed) findings.push(`${file}: forbidden import ${name}`);
    }
  }
  return findings;
}

function withSample(source: string, check: (folder: string) => void): void {
  const root = fileURLToPath(new URL("../../../../.workflow/scratch/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, "assistant-source-"));
  try {
    writeFileSync(join(folder, "bad.ts"), source);
    check(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("TC-SR2-04 assistant imports cannot reach permission writers", () => {
  expect(scanAssistant(assistant)).toEqual([]);
  withSample('import { update } from "../service/handlers";\n', (folder) => {
    expect(scanAssistant(folder)).toContain("bad.ts: forbidden import ../service/handlers");
  });
});

test("TC-AST-22 assistant imports and text cannot reach writers", () => {
  expect(scanAssistant(assistant)).toEqual([]);
  withSample("const setSetting = true;\n", (folder) => {
    expect(scanAssistant(folder)).toContain("bad.ts: forbidden text setSetting");
  });
});

test("TC-SR2-04 and TC-AST-22 enforce the complete boundary", () => {
  for (const path of [
    "../service/service",
    "../rules/standing",
    "../rules/decisions",
    "../starts/schedules",
    "../starts/request",
    "../claude/policy",
    "../claude/decide",
    "../sqlite-store",
    "../storage",
    "@flowdriven/contracts",
  ]) {
    withSample(`import { x } from "${path}";`, (folder) => {
      expect(scanAssistant(folder)).toContain(`bad.ts: forbidden import ${path}`);
    });
  }
  for (const word of ["setSetting", "confirmFlow", "makeRule", "resolveApproval", "setSchedule"]) {
    withSample(`const ${word} = 1;`, (folder) => {
      expect(scanAssistant(folder)).toContain(`bad.ts: forbidden text ${word}`);
    });
  }
  withSample(
    'import type { StoreReader } from "../storage.ts";\nimport { x } from "../agents/registry";\nimport { y } from "../inputs/parse";\nimport { z } from "./cards";',
    (folder) => {
      expect(scanAssistant(folder)).toEqual([]);
    },
  );
  withSample('import type { StoreReader, Store } from "../storage";', (folder) => {
    expect(scanAssistant(folder)).toContain("bad.ts: forbidden import ../storage");
  });
});

test("B-08.T10 source rule detects backtick imports and ignores comments", () => {
  withSample("const x = import(`../service/handlers`);", (folder) => {
    expect(scanAssistant(folder)).toContain("bad.ts: forbidden import ../service/handlers");
  });
  withSample('// setSetting\n/* import "../service/handlers"; */', (folder) => {
    expect(scanAssistant(folder)).toEqual([]);
  });
});
