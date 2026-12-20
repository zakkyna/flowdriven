#!/usr/bin/env node
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { chromeTools, FakeChrome } from "./fake-chrome.ts";
import { FAKE_HELP, type FakeScript } from "./fake-claude-script.ts";

type Action = { do: string; [key: string]: unknown };
type Play = {
  when: string;
  startHook?: boolean;
  startEvents?: number;
  startExitCode?: number;
  init?: false | Record<string, unknown>;
  actions: Action[];
};
type Script = Pick<FakeScript, "connectors" | "connectorPending" | "connectorAbsent"> & {
  version?: string;
  chrome?: boolean;
  pages?: Record<string, { final?: string; title: string; text: string }>;
  help?: string;
  auth?: { loggedIn: boolean; authMethod?: string } | { raw: string };
  plugins?: unknown[] | { raw: string };
  mcp?: string;
  hang?: string[];
  plays?: Play[];
};
type Hook = { command: string; timeout?: number };
const home = process.env.HOME;
if (!home) throw new Error("HOME is required");
const script = JSON.parse(readFileSync(join(home, "fake-claude.json"), "utf8")) as Script;
const args = process.argv.slice(2);
const logPath = join(home, "fake-claude.calls.jsonl");
const log = (value: unknown) => appendFileSync(logPath, `${JSON.stringify(value)}\n`);
const emit = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
const arg = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.at(i + 1);
};
const command = args.includes("-p")
  ? arg("--input-format") === "stream-json"
    ? "control"
    : "play"
  : args[0] === "--version"
    ? "version"
    : args[0] === "--help"
      ? "help"
      : args[0] === "auth" && args[1] === "status" && args[2] === "--json"
        ? "auth"
        : args[0] === "plugin" && args[1] === "list" && args[2] === "--json"
          ? "plugins"
          : args[0] === "mcp" && args[1] === "list"
            ? "mcp"
            : "unknown";
let prompt: string | undefined;
if (command === "play") {
  let input = "";
  for await (const chunk of process.stdin) input += String(chunk);
  prompt = input;
}
const skillFiles: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] !== "--add-dir") continue;
  const dir = args[i + 1];
  if (!dir) continue;
  try {
    for (const path of [
      join(dir, "SKILL.md"),
      ...readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(dir, entry.name, "SKILL.md")),
    ]) {
      if (existsSync(path)) skillFiles[path] = readFileSync(path, "utf8");
    }
  } catch {}
}
log({
  kind: "call",
  skillFiles,
  pid: process.pid,
  args,
  cwd: process.cwd(),
  env: Object.keys(process.env)
    .filter((key) => key !== "__CF_USER_TEXT_ENCODING")
    .sort(),
  ...(prompt === undefined ? {} : { prompt }),
});
if (script.hang?.includes(command))
  await new Promise(() => {
    setInterval(() => {}, 1000);
  });
if (command === "control") {
  let count = 0;
  const restricted = args.includes("--restricted") || args.includes("--strict-mcp-config");
  for await (const line of createInterface({ input: process.stdin })) {
    let message: { type?: string; request_id?: unknown; request?: { subtype?: unknown } };
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.type !== "control_request" || typeof message.request?.subtype !== "string") continue;
    const subtype = message.request.subtype;
    log({ kind: "control", subtype, restricted });
    if (subtype === "mcp_status" && script.hang?.includes("status")) continue;
    let response: object = {};
    if (subtype === "mcp_status") {
      count++;
      response = {
        mcpServers:
          restricted || count <= (script.connectorAbsent ?? 0)
            ? []
            : Object.entries(script.connectors ?? {}).map(([name, connector]) => {
                const status =
                  count - (script.connectorAbsent ?? 0) <= (script.connectorPending ?? 0)
                    ? "pending"
                    : (connector.status ?? "connected");
                return {
                  name,
                  status,
                  scope: "claudeai",
                  config: { type: "claudeai-proxy", url: connector.url, id: connector.id },
                  ...(status === "connected"
                    ? {
                        tools: connector.tools.map((tool) => ({
                          name: tool.name,
                          annotations: tool.readOnly ? { readOnly: true } : {},
                        })),
                      }
                    : {}),
                };
              }),
      };
    } else if (subtype !== "initialize") continue;
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: message.request_id, response },
    });
  }
} else if (command === "version") process.stdout.write(`${script.version ?? "2.1.318"} (Claude Code)\n`);
else if (command === "help")
  process.stdout.write(
    script.help ?? FAKE_HELP + (script.chrome ? "--chrome  Enable Claude in Chrome integration\n" : ""),
  );
else if (command === "auth") {
  const auth = script.auth ?? {
    loggedIn: true,
    authMethod: "claude.ai",
    email: "a@example.test",
    orgId: "org-1",
    orgName: "Example",
  };
  process.stdout.write(`${"raw" in auth ? auth.raw : JSON.stringify(auth)}\n`);
  if (!("raw" in auth) && auth.loggedIn === false) process.exitCode = 1;
} else if (command === "plugins") {
  const plugins = script.plugins ?? [
    { id: "design@market", enabled: true },
    { id: "old@market", enabled: false },
  ];
  process.stdout.write(`${!Array.isArray(plugins) ? plugins.raw : JSON.stringify(plugins)}\n`);
} else if (command === "mcp")
  process.stdout.write(
    script.mcp ??
      "Checking MCP server health...\n\nclaude.ai Gmail: https://mail.example.test/mcp (HTTP) - ! Needs authentication\n",
  );
else if (command === "play") {
  const settingsArg = arg("--settings");
  if (!settingsArg) throw new Error("Missing settings");
  const settings = JSON.parse(
    settingsArg.startsWith("{") ? settingsArg : readFileSync(settingsArg, "utf8"),
  ) as {
    disableAllHooks?: boolean;
    hooks?: {
      SessionStart?: { hooks: Hook[] }[];
      PreToolUse?: { hooks: Hook[] }[];
      PostToolUse?: { matcher?: string; hooks: Hook[] }[];
    };
  };
  const start = settings.hooks?.SessionStart?.at(0)?.hooks.at(0);
  const pre = settings.hooks?.PreToolUse?.at(0)?.hooks.at(0);
  if (!settings.disableAllHooks && (!start || !pre)) throw new Error("Missing hooks");
  const play = script.plays?.find((entry) => (prompt ?? "").includes(entry.when));
  if (!play) {
    process.stderr.write("fake-claude: no play for this prompt");
    process.exit(3);
  }
  async function hook(
    config: Hook,
    input: string,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return await new Promise((resolve, reject) => {
      const child = spawn("/bin/sh", ["-c", config.command], {
        env: { ...process.env },
        detached: true,
        stdio: "pipe",
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", reject);
      const timer =
        config.timeout === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              if (child.pid) {
                try {
                  process.kill(-child.pid, "SIGKILL");
                } catch {}
              }
            }, config.timeout * 1000);
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve({ code: timedOut ? null : code, stdout, stderr });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  }
  const session = arg("--session-id");
  if (play.startHook !== false && start) {
    const reply = await hook(start, "{}");
    const code = play.startExitCode ?? reply.code;
    const common = {
      type: "system",
      hook_id: "fake-hook",
      hook_name: "SessionStart:startup",
      hook_event: "SessionStart",
      session_id: session,
    };
    for (let i = 0; i < (play.startEvents ?? 1); i++) {
      emit({ ...common, subtype: "hook_started", uuid: "fake-started" });
      emit({
        ...common,
        subtype: "hook_response",
        uuid: "fake-response",
        exit_code: code,
        outcome: code === 0 ? "success" : "error",
        stdout: reply.stdout,
        stderr: reply.stderr,
        output: reply.stdout + reply.stderr,
      });
    }
  }
  const configured: { name: string; status: string; tools: string[] }[] = [];
  const configArg = arg("--mcp-config");
  if (configArg) {
    try {
      const config = JSON.parse(configArg.startsWith("{") ? configArg : readFileSync(configArg, "utf8")) as {
        mcpServers?: Record<
          string,
          { type?: string; url?: string; id?: string; toolPermissions?: Record<string, string> }
        >;
      };
      for (const [name, entry] of Object.entries(config.mcpServers ?? {})) {
        const connector = script.connectors?.[name];
        if (
          !connector ||
          entry.type !== "claudeai-proxy" ||
          entry.url !== connector.url ||
          entry.id !== connector.id
        )
          continue;
        const status = connector.status ?? "connected";
        const prefix = `mcp__${name.replace(/[^A-Za-z0-9_-]/g, "_")}__`;
        configured.push({
          name,
          status,
          tools:
            status === "connected"
              ? connector.tools
                  .filter((tool) => entry.toolPermissions?.[tool.name] !== "blocked")
                  .map((tool) => prefix + tool.name)
              : [],
        });
      }
    } catch {}
  }
  if (play.init !== false) {
    const dirs = args.flatMap((value, index) =>
      value === "--add-dir" ? [args.at(index + 1)].filter((item): item is string => item !== undefined) : [],
    );
    const tools = (arg("--tools") ?? "").split(",").filter(Boolean);
    if (args.includes("--json-schema")) tools.push("StructuredOutput");
    if (args.includes("--chrome")) tools.push(...chromeTools);
    tools.push(...configured.flatMap((server) => server.tools));
    emit({
      type: "system",
      subtype: "init",
      session_id: session,
      cwd: process.cwd(),
      tools,
      mcp_servers: [
        ...(args.includes("--chrome") ? [{ name: "claude-in-chrome", status: "connected" }] : []),
        ...configured.map(({ name, status }) => ({ name, status, source: "dynamic" })),
      ],
      permissionMode: "default",
      additional_directories: dirs,
      skills: args.includes("--disable-slash-commands") ? [] : ["fake-skill"],
      slash_commands: args.includes("--disable-slash-commands") ? [] : ["fake-command"],
      ...play.init,
    });
    log({ kind: "init" });
  }
  function postCommand(name: string): Hook | undefined {
    return settings.hooks?.PostToolUse?.find((entry) => {
      try {
        return entry.matcher === undefined || new RegExp(`^(?:${entry.matcher})$`).test(name);
      } catch {
        return false;
      }
    })?.hooks.at(0);
  }
  const denials: unknown[] = [];
  const chrome = new FakeChrome();
  let lastText = "";
  const result = (
    isError: boolean,
    text: string,
    terminalReason: string,
    extra: Record<string, unknown> = {},
  ) =>
    emit({
      type: "result",
      subtype: "success",
      is_error: isError,
      result: text,
      permission_denials: denials,
      session_id: session,
      api_error_status: null,
      terminal_reason: terminalReason,
      ...extra,
    });
  for (const action of play.actions) {
    if (action.do === "text") {
      lastText = String(action.text);
      emit({ type: "assistant", message: { content: [{ type: "text", text: lastText }] } });
    } else if (action.do === "raw")
      process.stdout.write(String(action.line) + (action.newline === false ? "" : "\n"));
    else if (action.do === "pause") await new Promise((resolve) => setTimeout(resolve, Number(action.ms)));
    else if (action.do === "hold") {
      if (typeof action.file !== "string") throw new Error("Missing hold file");
      if (action.reportReady) log({ kind: "holding", file: action.file, pid: process.pid });
      for (let i = 0; i < 2400 && !existsSync(action.file); i++)
        await new Promise((resolve) => setTimeout(resolve, 25));
      if (!existsSync(action.file)) throw new Error("Hold timed out");
    } else if (action.do === "spawn_child") {
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      log({ kind: "child", pid: child.pid });
    } else if (action.do === "ignore_sigterm") process.on("SIGTERM", () => {});
    else if (action.do === "rate_limit") {
      const limit = action.limit as
        | { type?: string; utilization?: number; resetsAt?: number; fiveHour?: object; sevenDay?: object }
        | undefined;
      emit({
        type: "rate_limit_event",
        rate_limit_info: {
          status: action.status,
          ...(limit
            ? {
                rateLimitType: limit.type,
                utilization: limit.utilization,
                resetsAt: limit.resetsAt,
                unifiedWindows: {
                  ...(limit.fiveHour ? { five_hour: { ...limit.fiveHour, status: "allowed" } } : {}),
                  ...(limit.sevenDay ? { seven_day: { ...limit.sevenDay, status: "allowed" } } : {}),
                },
              }
            : {}),
        },
      });
    } else if (action.do === "exit") {
      if (action.stderr !== undefined) process.stderr.write(String(action.stderr));
      process.exitCode = Number(action.code);
      break;
    } else if (action.do === "auth_failure") {
      emit({
        type: "assistant",
        error: "authentication_failed",
        message: { content: [{ type: "text", text: "Not logged in - Please run /login" }] },
      });
      result(true, "Not logged in - Please run /login", "api_error");
      process.exit(1);
    } else if (action.do === "result") {
      const usage = action.usage as
        | {
            models: { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }[];
            turns?: number;
            costUsd?: number;
          }
        | undefined;
      const totals = usage?.models.reduce(
        (a, m) => ({
          input_tokens: a.input_tokens + m.input,
          output_tokens: a.output_tokens + m.output,
          cache_read_input_tokens: a.cache_read_input_tokens + m.cacheRead,
          cache_creation_input_tokens: a.cache_creation_input_tokens + m.cacheWrite,
        }),
        { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      );
      result(action.isError === true, String(action.result ?? lastText), "completed", {
        ...(usage
          ? {
              usage: totals,
              modelUsage: Object.fromEntries(
                usage.models.map((m) => [
                  m.model,
                  {
                    inputTokens: m.input,
                    outputTokens: m.output,
                    cacheReadInputTokens: m.cacheRead,
                    cacheCreationInputTokens: m.cacheWrite,
                  },
                ]),
              ),
              num_turns: usage.turns,
              total_cost_usd: usage.costUsd,
              duration_ms: 1,
            }
          : {}),
        ...(action.structured === undefined ? {} : { structured_output: action.structured }),
        api_error_status: action.apiErrorStatus ?? null,
      });
      process.exit(0);
    } else if (action.do === "tool" || action.do === "ungated") {
      const id = String(action.id);
      const name = String(action.name);
      const input = action.input ?? {};
      emit({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
      let ran = true;
      let content: unknown = String(action.result ?? "ok");
      if (action.do === "tool") {
        if (!pre) throw new Error("Missing hooks");
        const reply = await hook(
          pre,
          JSON.stringify({
            session_id: session,
            transcript_path: "",
            cwd: process.cwd(),
            prompt_id: "fake-prompt",
            permission_mode: "default",
            effort: "low",
            hook_event_name: "PreToolUse",
            tool_name: name,
            tool_input: input,
            tool_use_id: id,
          }),
        );
        let decision:
          | { hookEventName?: unknown; permissionDecision?: unknown; permissionDecisionReason?: unknown }
          | undefined;
        try {
          decision = (JSON.parse(reply.stdout) as { hookSpecificOutput?: typeof decision })
            .hookSpecificOutput;
        } catch {}
        const valid =
          decision?.hookEventName === "PreToolUse" &&
          (decision.permissionDecision === "allow" || decision.permissionDecision === "deny");
        if (reply.code === 0 && valid && decision?.permissionDecision === "deny") {
          ran = false;
          content = `PreToolUse:${name} hook error: ${String(decision.permissionDecisionReason ?? "")}`;
        } else if (reply.code === 2) {
          ran = false;
          content = `PreToolUse:${name} hook error: [${pre.command}]: ${reply.stderr}`;
        } else if (
          !(reply.code === 0 && valid && decision?.permissionDecision === "allow") &&
          ["Write", "Edit", "NotebookEdit"].includes(name)
        ) {
          ran = false;
          content = "Permission denied: no approval surface";
        }
        log({ kind: "tool", id, name, hookExit: reply.code, ran });
      } else {
        log({ kind: "tool", id, name, hookExit: null, ran: true });
      }
      if (
        ran &&
        action.write &&
        typeof action.write === "object" &&
        "path" in action.write &&
        "text" in action.write &&
        typeof action.write.path === "string" &&
        typeof action.write.text === "string"
      )
        writeFileSync(action.write.path, action.write.text);
      if (ran && name.startsWith("mcp__claude-in-chrome__")) {
        const made =
          action.result === undefined
            ? chrome.result(name, input as Record<string, unknown>, script.pages ?? {})
            : { blocks: [{ type: "text" as const, text: String(action.result) }] };
        if (made.error) {
          content = made.error;
        } else {
          content = made.blocks;
          const command = postCommand(name);
          if (command) {
            const reply = await hook(
              command,
              JSON.stringify({
                session_id: session,
                transcript_path: "",
                cwd: process.cwd(),
                prompt_id: "fake-prompt",
                permission_mode: "default",
                effort: "low",
                hook_event_name: "PostToolUse",
                tool_name: name,
                tool_input: input,
                tool_response: made.blocks,
                tool_use_id: id,
                duration_ms: 1,
                mcp_server: { name: "claude-in-chrome", source: "dynamic" },
              }),
            );
            let replaced = false;
            try {
              const value = JSON.parse(reply.stdout) as {
                hookSpecificOutput?: { updatedMCPToolOutput?: unknown };
              };
              if (reply.code === 0 && Array.isArray(value.hookSpecificOutput?.updatedMCPToolOutput)) {
                content = value.hookSpecificOutput.updatedMCPToolOutput;
                replaced = true;
              }
            } catch {}
            log({ kind: "post", id, name, hookExit: reply.code, replaced });
          }
        }
        if (made.error) {
          emit({
            type: "user",
            message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content }] },
          });
          continue;
        }
      }
      const server = configured.find((entry) => entry.tools.includes(name));
      if (ran && action.do === "tool" && server) {
        const response = Array.isArray(action.blocks) ? action.blocks : String(action.result ?? "ok");
        content = Array.isArray(response) ? response : [{ type: "text", text: response }];
        const command = postCommand(name);
        if (command) {
          const reply = await hook(
            command,
            JSON.stringify({
              session_id: session,
              transcript_path: "",
              cwd: process.cwd(),
              prompt_id: "fake-prompt",
              permission_mode: "default",
              effort: "low",
              hook_event_name: "PostToolUse",
              tool_name: name,
              tool_input: input,
              tool_response: response,
              tool_use_id: id,
              duration_ms: 1,
              mcp_server: { name: server.name, source: "dynamic" },
            }),
          );
          let replaced = false;
          try {
            const value = JSON.parse(reply.stdout) as {
              hookSpecificOutput?: { updatedMCPToolOutput?: unknown };
            };
            if (reply.code === 0 && Array.isArray(value.hookSpecificOutput?.updatedMCPToolOutput)) {
              content = value.hookSpecificOutput.updatedMCPToolOutput;
              replaced = true;
            }
          } catch {}
          log({ kind: "post", id, name, hookExit: reply.code, replaced });
        }
      }
      if (!ran) denials.push({ tool_name: name, tool_use_id: id, tool_input: input });
      if (action.deferResult !== true)
        emit({
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: id, is_error: !ran, content }] },
        });
    } else throw new Error("Unknown action");
  }
} else {
  process.stderr.write("fake-claude: unknown command");
  process.exitCode = 3;
}
