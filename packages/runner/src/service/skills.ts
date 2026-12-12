import type { createSkillLibrary } from "../skills/library.ts";
export function createSkillHandlers(library: ReturnType<typeof createSkillLibrary>) {
  return { list: () => library.list() };
}
