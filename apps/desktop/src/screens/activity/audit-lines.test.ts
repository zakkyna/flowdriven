import { describe, expect, test } from "vitest";
import { auditLine } from "./audit-lines";

test("R-6 explains automatic continuation after restart in both languages", () => {
  const record = { kind: "run_continued_after_restart", detail: {} };
  expect(auditLine(record, "en")).toBe("Continued automatically after FlowDriven restarted.");
  expect(auditLine(record, "id")).toBe("Proses dilanjutkan otomatis setelah FlowDriven dimulai ulang.");
});

test("R-24 shows deleted files in both languages", () => {
  const record = { kind: "file_deleted", detail: { file: '"notes.txt"' } };
  expect(auditLine(record, "en")).toBe('Codex deleted the file "notes.txt".');
  expect(auditLine(record, "id")).toBe('Codex menghapus file "notes.txt".');
});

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

test("B-19.T10 / TC-SR7-07 names step actions in both languages", () => {
  const rows = [
    [
      { kind: "command_run", detail: { command: "npm test" } },
      "Ran a command: npm test",
      "Menjalankan perintah: npm test",
    ],
    [{ kind: "grant_used", detail: { tool: "Read" } }, "Used Read", "Menggunakan Read"],
    [{ kind: "connector_call", detail: { tool: "Search" } }, "Used Search", "Menggunakan Search"],
    [
      { kind: "page_read", detail: { tool: "Browser" } },
      "Read a page with Browser",
      "Membaca halaman dengan Browser",
    ],
    [
      { kind: "page_withheld", detail: { tool: "Browser" } },
      "Withheld a page from Browser",
      "Menahan halaman dari Browser",
    ],
    [
      { kind: "tool_unchecked", detail: { tool: "Browser" } },
      "Could not check Browser",
      "Tidak dapat memeriksa Browser",
    ],
    [
      { kind: "connector_withheld", detail: { tool: "Search" } },
      "Withheld a result from Search",
      "Menahan hasil dari Search",
    ],
    [
      { kind: "tool_calls", detail: { allowed: 2, held: 1, refused: 0 } },
      "Tool calls: 2 allowed, 1 held, 0 refused",
      "Pemanggilan alat: 2 diizinkan, 1 ditahan, 0 ditolak",
    ],
  ] as const;
  for (const [record, en, id] of rows) {
    expect(auditLine(record, "en")).toBe(en);
    expect(auditLine(record, "id")).toBe(id);
  }
});

test("B-19.T10 / TC-SR7-07 unknown action names its code", () => {
  expect(auditLine({ kind: "new_action", detail: {} }, "en")).toBe("An action was recorded: new_action.");
});

test("B-22.T15 / TC-SR7-07 names construction limits in English", () => {
  expect(auditLine({ kind: "limits_applied", detail: { by: "construction" } }, "en")).toBe(
    "The agent started inside the limits FlowDriven set.",
  );
});

test("B-22.T15 / TC-SR7-07 names construction limits in Indonesian", () => {
  expect(auditLine({ kind: "limits_applied", detail: { by: "construction" } }, "id")).toBe(
    "Agen dimulai dalam batasan yang ditetapkan FlowDriven.",
  );
});

test("B-22.T15 / TC-SR7-07 keeps unknown limits proof as an unknown action", () => {
  const record = { kind: "limits_applied", detail: { by: "other" } };
  expect(auditLine(record, "en")).toBe("An action was recorded: limits_applied.");
  expect(auditLine(record, "id")).toBe("Tindakan tercatat: limits_applied.");
});
