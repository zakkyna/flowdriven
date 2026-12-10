import { expect, test } from "vitest";
import { openSqliteStore } from "../sqlite-store.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { createAuditHandler } from "./audit.ts";

test("B-19.T10 / TC-SR7-07 audit hides paths, addresses and text", async () => {
  const store = await openSqliteStore(tempPath());
  try {
    store.appendAudit({
      at: "2026-11-20T07:41:00Z",
      kind: "page_read",
      detail: {
        tool: "Browser",
        path: "/private/file",
        address: "https://example.test/private",
        text: "private text",
      },
    });
    expect(createAuditHandler(store)({})).toMatchObject([{ detail: { tool: "Browser" } }]);
    expect(JSON.stringify(createAuditHandler(store)({}))).not.toMatch(/private|example\.test/);
  } finally {
    store.close();
    cleanup();
  }
});

test("B-19.T10 / TC-SR7-07 preserves only safe place labels and never page text", async () => {
  const store = await openSqliteStore(tempPath());
  try {
    store.appendAudit({
      at: "2026-11-20T07:41:00Z",
      kind: "page_withheld",
      detail: {
        tool: "Browser",
        place: { label: "Job site", value: "/private/file" },
        address: "https://example.test",
        sentence: "private page text",
      },
    });
    store.appendAudit({
      at: "2026-11-20T07:41:01Z",
      kind: "page_read",
      detail: { tool: "Browser", place: { label: "/private/file" } },
    });
    const rows = createAuditHandler(store)({});
    expect(rows[0]?.detail).toEqual({ tool: "Browser", place: "Job site" });
    expect(rows[1]?.detail).toEqual({ tool: "Browser" });
  } finally {
    store.close();
    cleanup();
  }
});
