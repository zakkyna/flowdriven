# Translating FlowDriven

You can add a language without changing the app's structure. English is the source for the words and their keys.

1. Copy `apps/desktop/src/i18n/en.ts` to `apps/desktop/src/i18n/<code>.ts`, using a short language code such as `fr` or `pt-BR` for the file name.
2. In the new file, set `code` to that language tag and `name` to the language's own name, written in that language. The code must be a valid language tag and no other file may use it.
3. Translate the values in `apps/desktop/src/i18n/<code>.ts`. Keep every key and every `{placeholder}` exactly as it is in English. Do not add extra keys. Every key used in the app must exist in English, and every English key must be used.
4. One sentence is one key with placeholders; do not join pieces of sentences in code. Keep values as plain text: no markup, web addresses, hidden characters or format characters.
5. Keep plural values as plural forms. They must include `other`, which is the fallback, and use only the categories returned by that language's `Intl.PluralRules` (for example `one`, `two`, `few`, `many` and `other`). A category that language does not use is an error. Bahasa Indonesia needs only `other`.
6. Add an import for the file and include it in the `languages` array in `apps/desktop/src/i18n/languages.ts`. The file must be in that list. Add its notification words to `apps/desktop/electron/notice-words.json` when ready; they show in English until then. No package needs editing, and no tool script needs editing.
7. Add the language code to `apps/desktop/electron/languages.json` too. Then run `pnpm check`.
8. Indonesian must be complete. Other languages may be partial: the check lists missing words as “not translated yet, shown in English”, and missing words appear in English until translated. The check passes a partial language but reports broken placeholders, an extra key, missing `other`, an unsupported plural form, an invalid or duplicate code, a missing list entry, or hidden or format characters.

Keep product names as written: FlowDriven, Claude Code and Codex.
