import { EFFECTS, type EffectEntry } from "../rules/effects.ts";

export const TEST_CATALOG: EffectEntry[] = [
  ...EFFECTS,
  { tool: "test.read", effect: "read", place: { kind: "account", value: "test" } },
  { tool: "test.change", effect: "change", place: { kind: "account", value: "test" } },
  { tool: "test.send", effect: "send", place: { kind: "address", fromInput: ["to", "cc", "bcc"] } },
  { tool: "test.delete", effect: "delete", place: undefined },
];

TEST_CATALOG.push(
  { tool: "cloud-storage.upload", effect: "change", place: { kind: "account", value: "cloud-storage" } },
  { tool: "timesheet.log_entry", effect: "change", place: { kind: "account", value: "timesheet-account" } },
  { tool: "timesheet.read_entries", effect: "read", place: { kind: "account", value: "timesheet-account" } },
  { tool: "calendar.read_events", effect: "read", place: { kind: "account", value: "calendar" } },
  { tool: "social.post", effect: "post", place: undefined },
  { tool: "payments.pay", effect: "pay", place: undefined },
  { tool: "git.merge", effect: "merge", place: undefined },
  { tool: "Write", effect: "local_write", place: { kind: "folder", fromInput: "file_path" } },
  { tool: "Bash", effect: "run_command", place: undefined },
);
