import type { Cause } from "@flowdriven/contracts";
import { expect, test } from "vitest";
import { describeCause } from "./cause";

const cases: [Cause, string, string][] = [
  [
    { code: "agent_signed_out", params: { agent: "Claude Code" } },
    "Claude Code needs you to sign in.",
    "Sign in to Claude Code",
  ],
  [
    { code: "agent_signed_out", params: { agent: "Codex" } },
    "Codex needs you to sign in.",
    "Sign in to Codex",
  ],
  [
    { code: "site_sign_in", params: { site: "Example Job Site" } },
    "The Example Job Site asks you to sign in again in your browser. FlowDriven never passes a sign-in or robot check for you. The run waits up to 12 hours.",
    "Sign in and continue",
  ],
  [{ code: "permission_off" }, "Stopped because you turned off permission.", "Turn on permission"],
  [
    { code: "agent_not_set_up", params: { agent: "Claude Code" } },
    "Set up Claude Code first.",
    "Set up Claude Code",
  ],
  [
    { code: "usage_limit", params: { agent: "Claude Code", until: "14:05" } },
    "Claude Code has no usage left right now. It will be available again at 14:05.",
    "Try again",
  ],
  [{ code: "spending_limit" }, "Monthly limit reached. Raise it in Settings to continue.", "Raise limit"],
  [
    { code: "checks_failing", params: { step: "Build the APK" } },
    "The check for Build the APK still fails after 2 tries.",
    "Try again",
  ],
  [
    { code: "requirement_missing", params: { name: "Supplier reports folder" } },
    "Supplier reports folder is missing.",
    "Fix it",
  ],
  [
    { code: "flow_not_confirmed", params: { flow: "Fill timesheet" } },
    "Confirm Fill timesheet first.",
    "Confirm",
  ],
  [
    { code: "limits_not_applied", params: { agent: "Claude Code" } },
    "Claude Code did not apply the limits FlowDriven asked for, so the step did not run.",
    "Try again",
  ],
  [{ code: "crash" }, "FlowDriven stopped while this was running.", "Try again"],
  [
    {
      code: "step_failed",
      params: {
        reason: "The mail service did not answer twice in a row, so the run stopped. Run it again later.",
      },
    },
    "The mail service did not answer twice in a row, so the run stopped. Run it again later.",
    "Run again",
  ],
  [{ code: "stopped" }, "You stopped this run.", "Run again"],
];
test.each(cases)("TC-j25-07 cause %o", (cause, words, button) => {
  expect(describeCause(cause, "en")).toEqual({ words, button });
});

test.each([
  [
    "stuck_repeating",
    "The agent kept repeating itself.",
    "Agen terus mengulang hal yang sama.",
    "Try again",
    "Coba lagi",
  ],
  ["flow_deleted", "This flow was deleted.", "Flow ini telah dihapus.", undefined, undefined],
  [
    "agent_cannot_be_limited",
    "This agent cannot run within FlowDriven's limits.",
    "Agen ini tidak dapat berjalan dalam batas FlowDriven.",
    undefined,
    undefined,
  ],
  [
    "daily_limit",
    "Your daily limit has been reached.",
    "Batas harian Anda telah tercapai.",
    undefined,
    undefined,
  ],
  [
    "cost_not_reported",
    "The agent did not report its cost.",
    "Agen tidak melaporkan biayanya.",
    "Try again",
    "Coba lagi",
  ],
  [
    "internal_error",
    "Something went wrong inside FlowDriven.",
    "Terjadi kesalahan di dalam FlowDriven.",
    "Try again",
    "Coba lagi",
  ],
] as const)("TC-j25-07 extra cause %s in both languages", (code, en, id, enButton, idButton) => {
  expect(describeCause({ code }, "en")).toEqual(enButton ? { words: en, button: enButton } : { words: en });
  expect(describeCause({ code }, "id")).toEqual(idButton ? { words: id, button: idButton } : { words: id });
});
