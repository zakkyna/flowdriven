import { dirname } from "node:path";
import { LINE_KEYS, type RunReport } from "@flowdriven/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { digestCall } from "../connectors/grants.ts";
import { recordRuleUse } from "../rules/standing.ts";
import { scriptedHarness } from "../scripted-harness.ts";
import { flowWithRules, pendingDecision } from "../test-helpers/builders.ts";
import { createServiceHarness } from "../test-helpers/service-harness.ts";
import { cleanup, tempPath } from "../test-helpers/tmp.ts";
import { WAIT } from "../test-helpers/wait.ts";
import { decisionLines, lineForDecision, lineForRuleUse } from "./report-lines.ts";

afterEach(() => cleanup());

test("TC-RES-07 builds honest decision lines in time order", () => {
  const title = "Log 8 hours to Project Example?";
  const lines = decisionLines(
    [
      {
        state: "expired",
        title,
        kind: "risky_action",
        resolvedVia: "stop",
        resolvedAt: "2026-11-19T10:05:00.000Z",
      },
      {
        state: "approved",
        title,
        kind: "risky_action",
        resolvedVia: "window",
        resolvedAt: "2026-11-19T10:01:00.000Z",
      },
      {
        state: "rejected",
        title,
        kind: "risky_action",
        resolvedVia: "window",
        resolvedAt: "2026-11-19T10:04:00.000Z",
      },
      {
        state: "approved_edited",
        title,
        kind: "risky_action",
        resolvedVia: "window",
        resolvedAt: "2026-11-19T10:02:00.000Z",
      },
      {
        state: "allowed_always",
        title,
        kind: "risky_action",
        resolvedVia: "window",
        resolvedAt: "2026-11-19T10:03:00.000Z",
      },
    ],
    [{ title, at: "2026-11-19T10:06:00.000Z" }],
  );

  expect(lines).toEqual([
    { key: "report.youApproved", params: { title } },
    { key: "report.youApprovedEdited", params: { title } },
    { key: "report.youApproved", params: { title } },
    { key: "report.youSaidNo", params: { title } },
    { key: "report.stoppedBeforeAnswer", params: { title } },
    { key: "report.doneByRule", params: { title } },
  ]);
  expect(lines.filter((line) => line.key === "report.youSaidNo")).toHaveLength(1);
  expect(lineForDecision({ state: "expired", title, resolvedVia: "permission_off" })).toEqual({
    key: "report.stoppedBeforeAnswer",
    params: { title },
  });
  expect(lineForDecision({ state: "expired", title, resolvedVia: "expiry" })).toBeUndefined();
  expect(lineForDecision({ state: "pending", title })).toBeUndefined();
  expect(lineForDecision({ state: "approved", kind: "outside_flow", title })).toEqual({
    key: "report.approvedOnce",
    params: { title },
  });
  expect(lineForDecision({ state: "another_way", title, anotherWayText: "Use another way" })).toEqual({
    key: "report.anotherWay",
    params: { text: "Use another way" },
  });
  expect(lineForRuleUse({ title })).toEqual({
    key: "report.doneByRule",
    params: { title },
  });
});

test("TC-SR7-09 runs.report exposes honest decision lines for each resolution and none for unheld runs", async () => {
  expect(LINE_KEYS).toContain("report.stoppedBeforeAnswer");
  expect(LINE_KEYS).not.toContain("decision.askAgainAfterNo");

  const titleApprove = "Log 8 hours to Project Example.";
  const titleEdit = "Send reply to Sam Example?";
  const titleRule = "Log 8 hours to Project Example.";
  const titleReject = "Send reply to Sam Example?";
  const titleStop = "Send reply to Sam Example?";

  let mode: "none" | "approve" | "edit" | "rule" | "reject" | "stop" = "none";
  const sendTool = "reply";
  const sendInput = { to: ["sam@example.test"], subject: "Re: Hi", body: "Hi" };
  const changeTool = "log_entry";
  const changeInput = { hours: 8 };

  const harness = scriptedHarness({
    steps: {
      work: (req) => {
        if (mode === "none" || mode === "rule") return { text: "ok" };
        if (req.approvedCalls) return { text: "ok" };
        if (mode === "approve") {
          return {
            hold: {
              requirementId: "timesheet",
              tool: changeTool,
              input: changeInput,
              digest: digestCall(changeTool, changeInput),
              effect: "change",
            },
          };
        }
        return {
          hold: {
            requirementId: "mail",
            tool: sendTool,
            input: sendInput,
            digest: digestCall(sendTool, sendInput),
            action: "send",
          },
        };
      },
    },
  });

  const h = await createServiceHarness(dirname(tempPath()), { harness });
  try {
    h.store.putSetting("agentPermission", "on");
    const { manifest, hash } = flowWithRules(h.store, [], {
      id: "example.decision-table",
      name: "Decision table",
      steps: [
        {
          id: "work",
          do: "worker",
          instructions: "Work",
          checks: [{ type: "contains", pattern: "ok" }],
        },
      ],
    });
    h.store.confirmFlow({
      confirmation: {
        flowId: manifest.id,
        hash,
        at: h.clock.now().toISOString(),
        by: "confirm_dialog",
        onItsOwn: [],
        pins: { skills: {}, folders: {} },
      },
      rules: [],
    });

    // Run with no decision -> empty decisionLines
    mode = "none";
    const cleanRun = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    expect(((await h.call("runs.report", { runId: cleanRun.id })) as RunReport).decisionLines).toEqual([]);

    // Row 1: approved
    mode = "approve";
    const approveWaiting = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    const ap1 = h.store.listApprovals({ runId: approveWaiting.id, state: "pending" })[0];
    if (!ap1) throw new Error("Missing approval 1");
    h.store.updateApproval(ap1.id, { summary: titleApprove });
    expect(((await h.call("runs.report", { runId: approveWaiting.id })) as RunReport).decisionLines).toEqual(
      [],
    );
    await h.call("approvals.resolve", { approvalId: ap1.id, decision: "approve" });
    await vi.waitFor(() => expect(h.store.getRun(approveWaiting.id)?.state).toBe("done"), WAIT);
    const approveReport = (await h.call("runs.report", { runId: approveWaiting.id })) as RunReport;
    expect(approveReport.decisionLines).toEqual([
      { key: "report.youApproved", params: { title: titleApprove } },
    ]);

    // Row 2: edited
    mode = "edit";
    const editWaiting = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    const ap2 = h.store.listApprovals({ runId: editWaiting.id, state: "pending" })[0];
    if (!ap2) throw new Error("Missing approval 2");
    h.store.updateApproval(ap2.id, { summary: titleEdit });
    await h.call("approvals.resolve", {
      approvalId: ap2.id,
      decision: "edit",
      editedText: "Edited reply body",
    });
    await vi.waitFor(() => expect(h.store.getRun(editWaiting.id)?.state).toBe("done"), WAIT);
    const editReport = (await h.call("runs.report", { runId: editWaiting.id })) as RunReport;
    expect(editReport.decisionLines).toEqual([
      { key: "report.youApprovedEdited", params: { title: titleEdit } },
    ]);

    // Row 3: doneByRule
    const rule = h.store.makeRule({
      flowId: manifest.id,
      touchId: "log-hours",
      effect: "change",
      place: { kind: "account", value: "timesheet-account", label: "Timesheet" },
      sentence: "Log hours",
      createdAt: h.clock.now().toISOString(),
      createdBy: "confirm",
    });
    mode = "rule";
    const ruleRun = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    recordRuleUse(h.store, {
      ruleId: rule.id,
      runId: ruleRun.id,
      stepId: "work",
      itemKey: "",
      tool: "timesheet.log_entry",
      title: titleRule,
      at: h.clock.now().toISOString(),
    });
    const ruleReport = (await h.call("runs.report", { runId: ruleRun.id })) as RunReport;
    expect(ruleReport.decisionLines).toEqual([{ key: "report.doneByRule", params: { title: titleRule } }]);

    // Row 4: rejected
    mode = "reject";
    const rejectWaiting = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    const ap4 = h.store.listApprovals({ runId: rejectWaiting.id, state: "pending" })[0];
    if (!ap4) throw new Error("Missing approval 4");
    h.store.updateApproval(ap4.id, { summary: titleReject });
    await h.call("approvals.resolve", { approvalId: ap4.id, decision: "reject" });
    await vi.waitFor(() => expect(h.store.getRun(rejectWaiting.id)?.state).toBe("done"), WAIT);
    const rejectReport = (await h.call("runs.report", { runId: rejectWaiting.id })) as RunReport;
    expect(rejectReport.decisionLines).toEqual([{ key: "report.youSaidNo", params: { title: titleReject } }]);

    // Row 6: Stop with a pending decision
    mode = "stop";
    const stopWaiting = await h.service.engine.beginStart(manifest.id, { project: "." }).settled;
    const ap6 = h.store.listApprovals({ runId: stopWaiting.id, state: "pending" })[0];
    if (!ap6) throw new Error("Missing approval 6");
    h.store.updateApproval(ap6.id, { summary: titleStop });
    await h.call("runs.stop", { runId: stopWaiting.id });
    const stopReport = (await h.call("runs.report", { runId: stopWaiting.id })) as RunReport;
    expect(stopReport.decisionLines).toEqual([
      { key: "report.stoppedBeforeAnswer", params: { title: titleStop } },
    ]);

    // Permission off with a pending decision also produces report.stoppedBeforeAnswer
    const permRow = pendingDecision(h.store, { id: "perm-off-stop", createdAt: h.clock.now().toISOString() });
    h.store.updateApproval(permRow.id, { summary: titleStop });
    await h.call("settings.update", { patch: { agentPermission: "off" } });
    const permReport = (await h.call("runs.report", { runId: permRow.runId })) as RunReport;
    expect(permReport.decisionLines).toEqual([
      { key: "report.stoppedBeforeAnswer", params: { title: titleStop } },
    ]);
  } finally {
    await h.close();
  }
});

test("TC-SR5-23 decision and rule lines retain outside provenance", () => {
  expect(
    decisionLines(
      [{ state: "rejected", title: "Send reply", outside: true }],
      [{ title: "Send reply", outside: true }],
    ),
  ).toEqual([
    { key: "report.youSaidNo", params: { title: "Send reply" }, outside: true },
    { key: "report.doneByRule", params: { title: "Send reply" }, outside: true },
  ]);
});
