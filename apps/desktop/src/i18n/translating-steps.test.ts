import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkLanguages } from "./check";
import { listLanguages } from "./languages";
import { createT } from "./t";

async function loadLanguage(path: string) {
  return import(/* @vite-ignore */ path);
}

test("TC-DOC-09 the translating guide steps work on a copy", async () => {
  const guide = await readFile(join(process.cwd(), "docs/translating.md"), "utf8");
  expect(guide).toContain("apps/desktop/src/i18n/en.ts");
  expect(guide).toContain("apps/desktop/src/i18n/<code>.ts");
  expect(guide).toContain("apps/desktop/src/i18n/languages.ts");
  expect(guide).toContain("apps/desktop/electron/languages.json");
  const scratch = join(process.cwd(), ".workflow/scratch");
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, "flowdriven-translating-"));
  try {
    const sourceDir = import.meta.dirname;
    const languageDir = join(root, "apps/desktop/src/i18n");
    await mkdir(languageDir, { recursive: true });
    for (const file of ["en.ts", "id.ts", "languages.ts", "plural.ts", "t.ts", "when.ts"])
      await copyFile(join(sourceDir, file), join(languageDir, file));
    await mkdir(join(root, "apps/desktop/electron"), { recursive: true });
    await copyFile(
      join(sourceDir, "../../electron/notice-words.json"),
      join(root, "apps/desktop/electron/notice-words.json"),
    );
    const electronLanguages = join(root, "apps/desktop/electron/languages.json");
    await copyFile(join(sourceDir, "../../electron/languages.json"), electronLanguages);

    // TC-DOC-09: keep the fixture independent of the repository's registered languages.
    const existingListPath = join(languageDir, "languages.ts");
    const existingList = await readFile(existingListPath, "utf8");
    await writeFile(join(languageDir, "es.ts"), 'export default { code: "es", name: "Spanish", words: {} };');
    await writeFile(
      existingListPath,
      'import en from "./en";\nimport id from "./id";\nimport es from "./es";\nexport const languages = [en, id, es];\n\n' +
        existingList.slice(existingList.indexOf("type LanguageName")),
    );
    await writeFile(electronLanguages, JSON.stringify(["en", "id", "es"]));

    const frenchName = `Fran${String.fromCodePoint(0xe7)}ais`;
    const french = `export default { code: "fr", name: "${frenchName}", words: {
      common: { cancel: "Annuler", close: "Fermer" },
      flows: { count: { one: "{n} flux", other: "{n} flux" } },
    } };`;
    await writeFile(join(languageDir, "fr.ts"), french);
    const listPath = join(languageDir, "languages.ts");
    const list = await readFile(listPath, "utf8");
    await writeFile(
      listPath,
      list.replace(
        "export const languages = [en, id, es];",
        'import fr from "./fr";\nexport const languages = [en, id, es, fr];',
      ),
    );
    const codes = JSON.parse(await readFile(electronLanguages, "utf8")) as string[];
    codes.push("fr");
    await writeFile(electronLanguages, JSON.stringify(codes, null, 2));
    expect(JSON.parse(await readFile(electronLanguages, "utf8"))).toEqual(["en", "id", "es", "fr"]);

    const englishWords = (await import("./en")).default.words;
    const keys = (value: object, prefix = ""): string[] =>
      Object.entries(value).flatMap(([name, child]) => {
        const key = prefix ? `${prefix}.${name}` : name;
        return typeof child === "string" || (typeof child === "object" && child !== null && "other" in child)
          ? [key]
          : typeof child === "object" && child !== null
            ? keys(child, key)
            : [];
      });
    let version = 0;
    const check = () => {
      version += 1;
      return checkLanguages({
        root,
        lineKeys: keys(englishWords),
        load: (path) => loadLanguage(`${path}?version=${version}`),
      });
    };
    const initial = await check();
    expect(initial.findings).toEqual([]);
    expect(initial.untranslated.find(({ language }) => language === "fr")?.keys.length).toBeGreaterThan(0);
    const en = (await loadLanguage(join(languageDir, "en.ts"))).default;
    const id = (await loadLanguage(join(languageDir, "id.ts"))).default;
    const es = (await loadLanguage(join(languageDir, "es.ts"))).default;
    const fr = (await loadLanguage(join(languageDir, "fr.ts"))).default;
    expect(listLanguages([en, id, es, fr]).map(({ name }) => name)).toEqual([
      "English",
      "Bahasa Indonesia",
      "Spanish",
      frenchName,
    ]);
    expect(createT([en, id, es, fr])("flows.count", { n: 2 }, "fr")).toBe("2 flux");

    const frenchFile = join(languageDir, "fr.ts");
    const translated = await readFile(frenchFile, "utf8");
    const withBadPlural = translated.replace(
      'one: "{n} flux", other: "{n} flux"',
      'one: "{n} flux", few: "{n} flux", other: "{n} flux"',
    );
    await writeFile(frenchFile, withBadPlural);
    expect((await check()).findings).toContainEqual(
      expect.objectContaining({ kind: "unknown_plural_form", form: "few" }),
    );
    await writeFile(frenchFile, withBadPlural.replace(', other: "{n} flux"', ""));
    expect((await check()).findings).toContainEqual(expect.objectContaining({ kind: "missing_other_form" }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
