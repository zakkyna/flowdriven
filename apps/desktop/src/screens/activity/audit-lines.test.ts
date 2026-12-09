import { describe, expect, test } from "vitest";
import { auditLine } from "./audit-lines";

describe("TC-j25-38 and TC-SR7-07 audit lines", () => {
  test("draws starts, stops, resumes and refusals in English and Indonesian", () => {
    const rows = [
      [
        {
          kind: "start_requested",
          detail: { source: "chat", outcome: "started", flowName: "Fill timesheet" },
        },
        "Started by you in a chat.",
        "Dimulai oleh Anda dari chat.",
      ],
      [
        {
          kind: "start_requested",
          detail: {
            source: "schedule",
            outcome: "started",
            flowName: "Fill timesheet",
            slotAt: "2026-11-19T07:00:00.000Z",
          },
        },
        "Started by itself at 14:00.",
        "Dimulai otomatis jam 14:00.",
      ],
      [
        {
          kind: "start_requested",
          detail: { source: "flows", outcome: "started", flowName: "Fill timesheet" },
        },
        "Started by you from the Flows list.",
        "Dimulai oleh Anda dari daftar Flow.",
      ],
      [
        {
          kind: "start_requested",
          detail: { source: "again", outcome: "started", flowName: "Fill timesheet" },
        },
        "Started by you with Run again.",
        "Dimulai oleh Anda dengan Jalankan lagi.",
      ],
      [
        { kind: "run_stopped", detail: { by: "window", outcome: "stopped" } },
        "You stopped this run.",
        "Anda menghentikan proses ini.",
      ],
      [
        { kind: "run_resumed", detail: { by: "window", outcome: "resumed" } },
        "You chose Try again.",
        "Anda memilih Coba lagi.",
      ],
      [
        {
          kind: "start_requested",
          detail: {
            source: "flows",
            outcome: "needs_confirmation",
            reason: "flow_new",
            flowName: "Fill timesheet",
          },
        },
        "Not started: Confirm Fill timesheet first.",
        "Tidak dimulai: Konfirmasikan Fill timesheet terlebih dahulu.",
      ],
    ] as const;
    for (const [record, en, id] of rows) {
      expect(auditLine(record, "en", "Asia/Jakarta")).toBe(en);
      expect(auditLine(record, "id", "Asia/Jakarta")).toBe(id);
    }
  });

  test("draws the audited decision and refusal kinds without exposing codes", () => {
    expect(auditLine({ kind: "call_held", detail: { title: "Forward the message" } }, "en")).toBe(
      "Waiting for your approval: Forward the message.",
    );
    expect(
      auditLine(
        {
          kind: "decision_made",
          detail: { decision: "approve", via: "window", title: "Forward the message" },
        },
        "en",
      ),
    ).toBe("You approved once: Forward the message.");
    expect(auditLine({ kind: "rule_used", detail: { title: "Read supplier files" } }, "en")).toBe(
      "Done by your rule: Read supplier files.",
    );
    expect(auditLine({ kind: "tool_denied", detail: { reason: "permission_off" } }, "en")).toBe(
      "This action was not allowed.",
    );
    expect(auditLine({ kind: "limits_not_applied", detail: {} }, "en")).toBe(
      "The step did not run because the limits did not take effect.",
    );
    expect(
      auditLine({ kind: "start_requested", detail: { outcome: "refused", reason: "permission_off" } }, "en"),
    ).toBe("Not started: Turn on permission first.");
    expect(
      auditLine({ kind: "start_requested", detail: { outcome: "refused", reason: "flow_deleted" } }, "en"),
    ).toBe("Not started: This flow has been deleted.");
  });

  test("explains a sign-in wait that ended after twelve hours in both languages", () => {
    const record = { kind: "run_blocked", detail: { state: "blocked", "cause.code": "site_sign_in" } };
    expect(auditLine(record, "en")).toBe("Waiting for sign-in ended after 12 hours.");
    expect(auditLine(record, "id")).toBe("Waktu tunggu login berakhir setelah 12 jam.");
  });
});
