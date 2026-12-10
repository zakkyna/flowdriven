import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const SRC = "apps/desktop/src";
const tokens = readFileSync(`${SRC}/styles/tokens.css`, "utf8");
const hex = (css: string) =>
  Object.fromEntries([...css.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
const lightBlock = tokens.match(/:root\s*\{([^}]*)\}/)?.[1] ?? "";
const darkBlock =
  tokens.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)?.[1] ?? "";
const light = hex(lightBlock);
const dark = { ...light, ...hex(darkBlock) };
const cssFiles = () =>
  (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".css"))
    .map((f) => [f, readFileSync(`${SRC}/${f}`, "utf8")] as const);

const ROLES: [string, string, string][] = [
  ["surface-app", "#f6f7fc", "#0f1122"],
  ["surface-rail", "#eef0f8", "#0a0c19"],
  ["surface-panel", "#ffffff", "#161932"],
  ["surface-sunken", "#f1f3f9", "#0c0e1c"],
  ["surface-hover", "#e7eaf5", "#1c2042"],
  ["surface-selected", "#dde1f2", "#252a55"],
  ["surface-bubble", "#ebeefa", "#1e2246"],
  ["border", "#dce0ed", "#262a4c"],
  ["border-strong", "#7a80a4", "#6a71a8"],
  ["text", "#14163a", "#ecedfb"],
  ["text-muted", "#5b6084", "#9ca0c8"],
  ["ink", "#14163a", "#ecedfb"],
  ["ink-hover", "#262a5c", "#ffffff"],
  ["on-ink", "#ffffff", "#10122a"],
  ["accent", "#4b50e6", "#9097ff"],
  ["accent-text", "#3f44d6", "#a3a9ff"],
  ["accent-soft", "#e7e8fd", "#232766"],
  ["on-accent", "#ffffff", "#0f1122"],
  ["ok", "#0e724f", "#4ade9b"], // surface-selected contrast
  ["ok-soft", "#e1f4ec", "#102f26"],
  ["info", "#2160c4", "#7db6ff"],
  ["info-soft", "#e3ecfb", "#14284a"],
  ["wait", "#8d5907", "#f2b84b"], // surface-selected contrast
  ["wait-soft", "#fbf0da", "#33270f"],
  ["bad", "#b9313b", "#ff7d88"], // surface-selected contrast
  ["bad-soft", "#fbe6e8", "#3a1820"],
  ["hue-aqua", "#087f83", "#66dedb"],
  ["hue-aqua-soft", "#d9f4f2", "#123b40"],
  ["hue-periwinkle", "#5459be", "#b5b9ff"],
  ["hue-periwinkle-soft", "#e6e7fc", "#292b58"],
  ["hue-violet", "#814bc0", "#d1a7ff"],
  ["hue-violet-soft", "#f0e5fb", "#392350"],
  ["hue-blue", "#2868b8", "#91c4ff"],
  ["hue-blue-soft", "#e0edfc", "#192f50"],
  ["hue-teal", "#087e6a", "#70dfbf"],
  ["hue-teal-soft", "#dcf4ed", "#133c33"],
  ["current-a", "#5056f2", "#7f86ff"],
  ["current-b", "#0eb39f", "#3fe3cf"],
  ["current-ring", "#0a9a89", "#3fe3cf"],
];
test("the colour tokens have the approved values in both themes", () => {
  for (const [name, l, d] of ROLES) {
    expect(light[name], `light ${name}`).toBe(l);
    expect(dark[name], `dark ${name}`).toBe(d);
  }
  expect(Object.keys(hex(darkBlock)).sort()).toEqual(Object.keys(light).sort());
  expect(lightBlock).toMatch(/--overlay:\s*rgba\(20, 22, 58, 0\.38\);/);
  expect(darkBlock).toMatch(/--overlay:\s*rgba\(5, 6, 16, 0\.62\);/);
  expect(lightBlock).toMatch(/--glow:\s*rgba\(80, 86, 242, 0\.22\);/);
  expect(darkBlock).toMatch(/--glow:\s*rgba\(127, 134, 255, 0\.35\);/);
  expect(lightBlock).toMatch(
    /--current:\s*linear-gradient\(90deg, var\(--current-a\), var\(--current-b\)\);/,
  );
  expect(tokens).not.toMatch(/data-theme/);
});
test("the size tokens have the approved values", () => {
  const px: [string, string][] = [
    ["rail-width", "256px"],
    ["pane-width", "460px"],
    ["list-width", "368px"],
    ["bar-height", "52px"],
    ["reading-width", "720px"],
    ["dock-width", "768px"],
    ["decision-width", "640px"],
    ["wide-width", "960px"],
    ["text-read", "15px"],
    ["text-title", "16px"],
    ["text-xl", "20px"],
    ["radius-s", "8px"],
    ["radius-m", "12px"],
    ["radius-l", "16px"],
    ["radius-bubble", "18px"],
    ["radius-composer", "22px"],
  ];
  for (const [name, value] of px) expect(tokens, name).toMatch(new RegExp(`--${name}:\\s*${value}\\s*;`));
  expect(tokens).toMatch(
    /--font-ui:\s*"Plus Jakarta Sans", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;/,
  );
  expect(tokens).toMatch(/--font-mono:\s*Menlo, Monaco, monospace;/);
});
test("the bundled Plus Jakarta Sans font is declared locally with a system fallback", () => {
  const base = readFileSync(`${SRC}/styles/base.css`, "utf8");
  expect(base).toMatch(
    /@font-face\s*\{[^}]*font-family:\s*"Plus Jakarta Sans";[^}]*src:\s*url\("\.\/fonts\/PlusJakartaSans-VariableFont\.ttf"\)\s*format\("truetype"\);[^}]*\}/s,
  );
  expect(base).not.toMatch(/https?:/i);
  expect(tokens).toMatch(
    /--font-ui:\s*"Plus Jakarta Sans", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;/,
  );
});
const lum = (h: string) => {
  const w = [0.2126, 0.7152, 0.0722];
  const c = [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16) / 255);
  return c.reduce(
    (sum, v, i) => sum + (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * (w[i] ?? 0),
    0,
  );
};
const ratio = (a: string, b: string) => {
  const [x = 0, y = 0] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const TEXT_ON = [
  "surface-app",
  "surface-rail",
  "surface-selected",
  "surface-hover",
  "surface-bubble",
  "surface-panel",
  "surface-sunken",
];
const PAIRS: [string, string[], number][] = [
  ["text", TEXT_ON, 4.5],
  ["text-muted", TEXT_ON, 4.5],
  ["ok", ["surface-app", "surface-rail", "surface-selected", "surface-sunken"], 4.5],
  ["bad", ["surface-app", "surface-rail", "surface-selected"], 4.5],
  ["info", ["surface-app", "surface-rail", "surface-selected"], 4.5],
  ["wait", ["surface-app", "surface-rail", "surface-selected", "wait-soft"], 4.5],
  ["accent", ["surface-app", "surface-rail", "surface-selected", "accent-soft", "surface-panel"], 3],
  ["text", ["info-soft", "accent-soft"], 4.5],
  ["text-muted", ["info-soft"], 4.5],
  ["info", ["info-soft"], 4.5],
  ["ok", ["info-soft"], 4.5],
  ["text", ["ok-soft", "wait-soft", "bad-soft"], 4.5],
  ["text-muted", ["ok-soft", "wait-soft", "bad-soft"], 4.5],
  ["ok", ["ok-soft"], 4.5],
  ["bad", ["bad-soft"], 4.5],
  ["on-ink", ["ink"], 4.5],
  ["border-strong", ["surface-app", "surface-panel", "surface-rail"], 3],
  ["on-accent", ["accent"], 3],
];
test("every text pair keeps its contrast in both themes", () => {
  for (const [name, theme] of [
    ["light", light],
    ["dark", dark],
  ] as const)
    for (const [fg, backgrounds, minimum] of PAIRS)
      for (const bg of backgrounds) {
        const r = ratio(theme[fg] ?? "#000000", theme[bg] ?? "#000000");
        expect(r, `${name}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(minimum);
      }
});
test("every var() in a stylesheet is defined, and colours live only in tokens.css", () => {
  const defined = new Set([...tokens.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
  for (const [file, css] of cssFiles()) {
    if (file === "styles/tokens.css") continue;
    const local = new Set([...css.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
    for (const m of css.matchAll(/var\(--([\w-]+)/g))
      expect(defined.has(m[1]) || local.has(m[1]), `${file}: --${m[1]}`).toBe(true);
    expect(css, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  }
});
test("the body uses the UI font at 14px with a 1.5 line height", () => {
  expect(readFileSync(`${SRC}/styles/base.css`, "utf8")).toMatch(
    /body\s*\{[^}]*font:\s*400 var\(--text-m\)\s*\/\s*1\.5 var\(--font-ui\)/,
  );
});

test("the transitional tokens of Task 1 are gone once Button and Dialog stop using them", () => {
  expect(tokens).not.toMatch(/--accent-hover|--shadow-dialog|--text-l\b/);
});

test("TC-ELE-02 narrow drawer breakpoint, rail width and minimum window match architecture", () => {
  const security = readFileSync("apps/desktop/electron/security.ts", "utf8");
  const match = /MIN_WINDOW = \{\s*width:\s*(\d+),\s*height:\s*(\d+)\s*\}/.exec(security);
  const minWidth = Number(match?.[1]);
  const minHeight = Number(match?.[2]);
  expect(minWidth).toBe(480);
  expect(minHeight).toBe(600);

  const drawer = readFileSync(`${SRC}/shell/Drawer.tsx`, "utf8");
  const narrowMatch = /NARROW_QUERY\s*=\s*"\(max-width:\s*(\d+)px\)"/.exec(drawer);
  const maxNarrowWidth = Number(narrowMatch?.[1]);
  expect(maxNarrowWidth).toBe(767);
  const narrowBreakpoint = maxNarrowWidth + 1;
  expect(narrowBreakpoint).toBe(768);
  expect(minWidth).toBeLessThan(narrowBreakpoint);

  const px = (name: string) => Number(new RegExp(`--${name}:\\s*(\\d+)px`).exec(tokens)?.[1]);
  expect(px("rail-width") + 360).toBeLessThanOrEqual(narrowBreakpoint);
  expect(tokens).not.toMatch(/--chat-width/);
});

test("only approved floating surfaces use the prototype shadow", () => {
  for (const [file, css] of cssFiles()) {
    const shadows = [...css.matchAll(/box-shadow\s*:\s*([^;]+);/g)].map((m) => m[1]);
    if (["ui/Dialog.module.css", "ui/Toast.module.css", "shell/SearchDialog.module.css"].includes(file)) {
      expect(shadows, file).toEqual(["var(--shadow)"]);
    } else {
      expect(shadows, file).toEqual([]);
    }
  }
});
test("the tone accent is gone from the code", () => {
  const sources = (readdirSync(SRC, { recursive: true }) as string[]).filter(
    (f) => /\.tsx?$/.test(f) && !f.endsWith(".test.tsx") && !f.endsWith(".test.ts"),
  );
  for (const file of sources)
    expect(readFileSync(`${SRC}/${file}`, "utf8"), file).not.toMatch(/tone[:=]\s*\{?"accent"/);
});
