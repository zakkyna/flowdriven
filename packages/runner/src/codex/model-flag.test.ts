import { expect, test } from "vitest";

test("TC-SR4-08 model changes only the model value", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const input = { sandbox: "workspace-write", start: "worker" as const, cd: "/work", addDirs: ["/build"] };
  const a = buildCodexArgs(CODEX_PROFILE, { ...input, model: "gpt-6.1-sol" });
  const b = buildCodexArgs(CODEX_PROFILE, { ...input, model: "gpt-6-luna" });
  const i = a.indexOf("-m") + 1;
  expect(a[i]).toBe("gpt-6.1-sol");
  expect(b[i]).toBe("gpt-6-luna");
  expect(a.filter((_, n) => n !== i)).toEqual(b.filter((_, n) => n !== i));
  expect(a[a.indexOf("-s") + 1]).toBe("workspace-write");
});
