import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { routeAll } from "../router/route.ts";
import {
  wrapperControls,
  wrapperRequirements,
  wrapperRisks,
  wrapperRules,
  wrapperTouches,
} from "../test-helpers/decision-rows.ts";
import { decide } from "./decide.ts";
import { buildPolicy } from "./policy.ts";

test("B-22.T8 declared controls run and wrappers never run unasked", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "flowdriven-wrappers-")));
  try {
    const policy = buildPolicy({
      kind: "worker",
      flowId: "wrapper-flow",
      requirements: wrapperRequirements,
      touches: wrapperTouches,
      onItsOwn: wrapperTouches.map((touch) => touch.id),
      project: root,
      controlRoot: join(root, "../control-wrapper"),
      controlCwd: root,
      sessionId: "s1",
      schema: false,
      takesOutside: false,
      routes: routeAll(
        wrapperRequirements.map((requirement) =>
          requirement.type === "cli_tool" ? { ...requirement, commands: ["ls"] } : requirement,
        ),
        { hooks: true, chrome: false },
      ),
    });
    policy.rules = wrapperRules();
    for (const [command, expected] of [
      ...wrapperControls.map((command) => [command, true] as const),
      ...wrapperRisks.map((command) => [command, false] as const),
    ]) {
      const result = decide(policy, {
        hook_event_name: "PreToolUse",
        session_id: "s1",
        tool_name: "Bash",
        tool_input: { command },
        tool_use_id: "t1",
      });
      expect(result.outcome, JSON.stringify(command)).toEqual(
        expected ? "run" : expect.stringMatching(/^(hold|refuse)$/),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
