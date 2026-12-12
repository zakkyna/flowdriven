import { expect, test } from "vitest";
import { AGENT_PROFILES } from "../test-helpers/agent-profiles.ts";

const input = { model: "gpt-6.1-sol", sandbox: "workspace-write", start: "worker" as const, cd: "/work" };

test.each(["features.view_image=false", "features.shell_snapshot=false"])(
  "B-22.T20 TC-SR4-03 locks %s",
  async (setting) => {
    const { buildCodexArgs, assertSafeCodexArgs, CODEX_PROFILE } = await import("./args.ts");
    const args = buildCodexArgs(CODEX_PROFILE, input);
    expect(args.filter((arg, index) => arg === setting && args[index - 1] === "-c")).toHaveLength(1);
    expect(() => assertSafeCodexArgs(CODEX_PROFILE, ["exec", "-c", setting])).not.toThrow();
    expect(() => assertSafeCodexArgs(CODEX_PROFILE, [...args, "-c", "features.view_image=true"])).toThrow(
      "Refused flag: -c",
    );
  },
);

test("TC-j31-21 explicit model and sandbox", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  for (const model of ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"]) {
    const args = buildCodexArgs(CODEX_PROFILE, { ...input, model });
    expect(args.slice(args.indexOf("-s"), args.indexOf("-s") + 2)).toEqual(["-s", "workspace-write"]);
    expect(args.slice(args.indexOf("-m"), args.indexOf("-m") + 2)).toEqual(["-m", model]);
  }
  expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: "danger-full-access" })).toThrow(
    "Refused sandbox.",
  );
  expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, model: "-x" })).toThrow("Refused model name.");
  for (const key of [
    "program",
    "run",
    "sandboxFlag",
    "sandbox",
    "modelFlag",
    "resume",
    "refusedValues",
  ] as const)
    expect(CODEX_PROFILE[key]).toEqual(AGENT_PROFILES.codex[key]);
  expect(CODEX_PROFILE.memoryOff?.settings).toEqual(AGENT_PROFILES.codex.memoryOff?.settings);
});

test("TC-AGT-19 sandbox and resume are explicit", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  expect(buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: "read-only" })).toContain("read-only");
  const args = buildCodexArgs(CODEX_PROFILE, { ...input, resume: true });
  expect(args.slice(0, 2)).toEqual(["exec", "resume"]);
  expect(args).toContain("sandbox_mode=workspace-write");
  expect(args).not.toContain("--ephemeral");
  expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: undefined })).toThrow("sandbox_required");
});

test("TC-SR4-03 and TC-AGT-20 refuse bypasses and unsafe config", async () => {
  const { buildCodexArgs, assertSafeCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const base = buildCodexArgs(CODEX_PROFILE, input);
  for (const extra of [
    ["--dangerously-bypass-approvals-and-sandbox"],
    ["--yolo"],
    ["--full-auto"],
    ["--dangerously-skip-permissions"],
    ["--trust-all-tools"],
    ["-s", "danger-full-access"],
    ["--sandbox", "danger-full-access"],
    ["--sandbox=danger-full-access"],
    ["-c", "sandbox_mode=danger-full-access"],
    ["-c", 'sandbox_mode="danger-full-access"'],
    ["--config=network_access=true"],
    ["--profile", "x"],
    ["--enable", "memories"],
  ]) {
    expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, extraArgs: extra })).toThrow(/Refused/);
    expect(() => assertSafeCodexArgs(CODEX_PROFILE, [...base, ...extra])).toThrow(/Refused/);
  }
  expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: "none" })).toThrow("Refused sandbox.");
  expect(base.join(" ")).not.toContain("network_access");
});

test("TC-SR4-05 model ids checked before arguments", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  for (const model of [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ])
    expect(buildCodexArgs(CODEX_PROFILE, { ...input, model })).toContain(model);
  for (const model of [
    "opus --permission-mode bypassPermissions",
    "-opus",
    "--model",
    "Opus-5.5",
    "",
    "a".repeat(65),
    `opus${String.fromCodePoint(10)}--yolo`,
    "opus;rm",
    "../x",
    "opus=1",
    "gpt 6",
    "GPT-6.1-Terra",
  ])
    expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, model })).toThrow("Refused model name.");
});

test("TC-AGT-43 worker memory settings retain hooks and scoped config", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const profile = {
    ...CODEX_PROFILE,
    worker: { hooks: ["hooks.enabled=true"], scoped: ["scope.value=true"] },
  };
  const worker = buildCodexArgs(profile, { ...input, addDirs: ["/extra"] });
  expect(worker.slice(-8)).toEqual([
    "--add-dir",
    "/extra",
    "-c",
    "features.memories=false",
    "-c",
    "hooks.enabled=true",
    "-c",
    "scope.value=true",
  ]);
  const chat = buildCodexArgs(profile, { ...input, start: "chat", outputSchemaPath: "/schema" });
  expect(chat).toContain("--output-schema");
  expect(chat).not.toContain("features.memories=false");
  expect(chat).not.toContain("hooks.enabled=true");
});

test("TC-AGT-44 memory gap on agent card retains hooks", async () => {
  const { buildCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const { AGENT_CATALOG } = await import("../agents/catalog.ts");
  const { createAgentRegistry } = await import("../agents/registry.ts");
  const { openSqliteStore } = await import("../sqlite-store.ts");
  const profile = {
    ...CODEX_PROFILE,
    memoryOff: undefined,
    worker: { hooks: ["hooks.enabled=true"], scoped: ["scope.value=true"] },
  };
  const args = buildCodexArgs(profile, input);
  expect(args).toContain("hooks.enabled=true");
  expect(args).toContain("scope.value=true");
  expect(args).not.toContain("features.memories=false");
  const entry = AGENT_CATALOG.find((item) => item.id === "codex");
  if (!entry) throw new Error("Missing Codex catalog entry.");
  const store = await openSqliteStore(":memory:");
  try {
    for (const [memoryOff, gap] of [
      [entry.memoryOff, "own_instruction_files"],
      [undefined, "memory_on"],
    ] as const) {
      const registry = createAgentRegistry({
        store,
        env: {},
        cwd: "/",
        now: () => new Date(0),
        catalog: [{ ...entry, memoryOff }],
        codexPath: "/missing",
      });
      expect((await registry.list())[0]?.capability).toEqual({
        tier: "folder_limited",
        accountTools: false,
        memoryGap: gap,
      });
      registry.stop();
    }
  } finally {
    store.close();
  }
});

test("TC-SR4-03 refuses sandbox overrides", async () => {
  const { buildCodexArgs, assertSafeCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const base = buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: "read-only" });
  for (const extra of [
    ["-s", "workspace-write"],
    ["--sandbox=workspace-write"],
    ["-c", "sandbox_mode=workspace-write"],
  ]) {
    expect(() => assertSafeCodexArgs(CODEX_PROFILE, [...base, ...extra])).toThrow(/Refused/);
    expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, sandbox: "read-only", extraArgs: extra })).toThrow(
      /Refused/,
    );
  }
});

test("B-22.T12(a) locks tools on every start", async () => {
  const { buildCodexArgs, assertSafeCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const locks = [
    "features.apps=false",
    "features.browser_use=false",
    "features.computer_use=false",
    "features.image_generation=false",
    "features.multi_agent=false",
    "features.plugins=false",
    "agents.enabled=false",
    "web_search=disabled",
    "sandbox_workspace_write.exclude_slash_tmp=true",
    "approval_policy=never",
  ];
  for (const variant of [
    { start: "worker" as const },
    { start: "chat" as const },
    { start: "judge" as const },
    { start: "worker" as const, resume: true },
  ]) {
    const args = buildCodexArgs(CODEX_PROFILE, { ...input, ...variant });
    for (const lock of locks)
      expect(
        args.filter((arg, i) => arg === lock && args[i - 1] === "-c"),
        lock,
      ).toHaveLength(1);
    expect(args.join(" ")).not.toContain("network_access");
    expect(() => assertSafeCodexArgs(CODEX_PROFILE, args)).not.toThrow();
  }
  const enforced = buildCodexArgs({ ...CODEX_PROFILE, canAnswerApprovals: true }, input);
  expect(enforced).not.toContain("approval_policy=never");
});

test.each([
  "--trust",
  "--remote",
  "--remote-auth-token-env",
  "--oss",
  "--local-provider",
  "--worktree",
  "-i",
  "-o",
  "--color",
  "--strict-config",
  "--thread-source",
  "--cyber-access-program",
  "prompt",
])("B-22.T12(b) refuses %s", async (flag) => {
  const { buildCodexArgs, assertSafeCodexArgs, CODEX_PROFILE } = await import("./args.ts");
  const base = buildCodexArgs(CODEX_PROFILE, input);
  expect(() => buildCodexArgs(CODEX_PROFILE, { ...input, extraArgs: [flag] })).toThrow(
    `Refused flag: ${flag}`,
  );
  expect(() => assertSafeCodexArgs(CODEX_PROFILE, [...base, flag])).toThrow(`Refused flag: ${flag}`);
});
