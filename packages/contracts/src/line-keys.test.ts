import { expect, test } from "vitest";
import { Line } from "./common.ts";
import { LINE_KEYS } from "./line-keys.ts";

test("B-01.T24 registers the decision summary line key", () => {
  expect(LINE_KEYS).toContain("decision.timesheetSummary");
});

test("TC-CON-45 decision and note line keys carry their named parameters", () => {
  const lines = [
    { key: "report.approvedOnce", params: { title: "title" } },
    { key: "report.anotherWay", params: { text: "words" } },
    { key: "decision.newTry", params: { text: "words" } },
    { key: "report.didAnotherWay", params: { text: "words" } },
    { key: "report.usedNote", params: { text: "words" } },
    { key: "chat.noteAdded", params: { flow: "flow" } },
  ];
  for (const line of lines) {
    expect(LINE_KEYS).toContain(line.key);
    expect(Line.parse(line)).toEqual(line);
  }
});

test("TC-CON-38 lists the runner and notice keys without duplicates", () => {
  expect(new Set(LINE_KEYS).size).toBe(LINE_KEYS.length);
  for (const key of LINE_KEYS) expect(key).toMatch(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9_]*)+$/);
  for (const key of [
    "report.youApproved",
    "report.youApprovedEdited",
    "report.youSaidNo",
    "report.doneByRule",
    "report.stoppedBeforeAnswer",
    "chat.itsTime",
    "chat.dueAt",
    "chat.needsDetails",
    "chat.alreadyWaiting",
    "chat.chainStopped",
    "chat.reportInActivity",
    "chat.useTheButtons",
    "chat.lastResult",
    "chat.fillInForm",
    "chat.agentSignedOut",
    "chat.agentChanged",
    "chat.mainAgentNotReady",
    "chat.modelGone",
    "chat.skillUnreadable",
    "chat.starting",
    "chat.makeFromSkill",
    "notice.decisionTitle",
    "notice.decisionBody",
    "notice.questionTitle",
    "notice.questionBody",
    "notice.problemTitle",
    "notice.problemBody",
    "notice.limitTitle",
    "notice.limitBody",
    "chat.dailyLimit",
    "chat.permissionOff",
    "chat.agentCannotRunFlow",
    "flows.empty",
    "chat.nothingWaiting",
    "chat.runFlow",
    "chat.runFlowThen",
  ])
    expect(LINE_KEYS).toContain(key);
  expect(LINE_KEYS).not.toContain("decision.askAgainAfterNo");
});

test("B-01.T23 remembered answers line key", () => {
  expect(LINE_KEYS).toContain("inputs.lastTime");
  expect(Line.parse({ key: "inputs.lastTime", params: { values: "Example" } })).toEqual({
    key: "inputs.lastTime",
    params: { values: "Example" },
  });
});

test("TC-j27-10 TC-j27-13 input problem and question line keys", () => {
  for (const key of [
    "inputs.dateProblem",
    "inputs.durationUnreadable",
    "inputs.durationZero",
    "inputs.durationEmpty",
    "inputs.numberMin",
    "inputs.numberMax",
    "inputs.durationLong",
    "inputs.numberRange",
    "inputs.tooLong",
    "inputs.hidden",
    "inputs.ownAsk",
    "chat.chooseLabel",
    "chat.fillInLabel",
    "chat.needsTheseDetails",
    "chat.questionCancelled",
    "chat.chooseFileDetails",
    "chat.chooseFileAndFillIn",
    "chat.useForm",
  ])
    expect(LINE_KEYS).toContain(key);
});

test("B-10.T3 plan, chain and after-start line keys", () => {
  const lines = [
    { key: "chat.started" },
    { key: "chat.tellMeWhatToChange" },
    { key: "chat.afterNext", params: { first: "Build APK", flow: "Fill timesheet" } },
    { key: "chat.chainFailed", params: { flow: "Build APK", names: "Fill timesheet" } },
    { key: "chat.chainStuck", params: { flow: "Build APK", names: "Fill timesheet" } },
    { key: "chat.chainNeedsLogin", params: { flow: "Build APK", names: "Fill timesheet" } },
    { key: "chat.chainInterrupted", params: { flow: "Build APK", names: "Fill timesheet" } },
    { key: "run.startedAfter", params: { flow: "Build APK" } },
  ];
  for (const line of lines) {
    expect(LINE_KEYS).toContain(line.key);
    expect(Line.parse(line)).toEqual(line);
  }
});

test("B-12.T11 schedule and repeat line keys", () => {
  for (const line of [
    { key: "chat.chainFinished" },
    { key: "chat.repeatSet", params: { first: "Build APK", flow: "Fill timesheet" } },
    { key: "chat.oneScheduleAtATime" },
  ]) {
    expect(LINE_KEYS).toContain(line.key);
    expect(Line.parse(line)).toEqual(line);
  }
});

test("B-10.T4 nothingRunning line key", () => {
  expect(LINE_KEYS).toContain("chat.nothingRunning");
  expect(Line.parse({ key: "chat.nothingRunning" })).toEqual({ key: "chat.nothingRunning" });
});

test("TC-j28-19 confirmed run offer uses a fixed line key", () => {
  expect(Line.parse({ key: "chat.confirmedRunNow" })).toEqual({ key: "chat.confirmedRunNow" });
});

test("TC-STR-09 registers the waiting chat chip label", () => {
  expect(LINE_KEYS).toContain("activity.answerInChat");
});

test("TC-j22-09 and TC-j22-15 register Save flow lines", () => {
  for (const key of [
    "chat.flowSaved",
    "chat.flowReady",
    "chat.skillFlowReady",
    "chat.skillChangedReread",
    "chat.draftReplaced",
  ])
    expect(LINE_KEYS).toContain(key);
  expect(Line.parse({ key: "chat.flowReady", params: { flow: "Invoice collector" } })).toEqual({
    key: "chat.flowReady",
    params: { flow: "Invoice collector" },
  });
});

test("TC-j22-18 registers the unsaved draft line", () => {
  expect(LINE_KEYS).toContain("chat.saveFirst");
  expect(Line.parse({ key: "chat.saveFirst", params: { flow: "Invoice collector" } })).toEqual({
    key: "chat.saveFirst",
    params: { flow: "Invoice collector" },
  });
});

test("TC-j23-08 and TC-j23-23 register improve lines", () => {
  expect(LINE_KEYS).toContain("chat.alreadyPart");
  expect(LINE_KEYS).toContain("chat.whichFlow");
});

test("TC-j23-05 TC-j23-18 change lines are registered", () => {
  expect(LINE_KEYS).toContain("chat.changeSaved");
  expect(LINE_KEYS).toContain("chat.changeStale");
});

test("TC-j23-12 schedule result line is registered", () => {
  expect(LINE_KEYS).toContain("chat.scheduleDone");
});

test("B-15.T2 skill draft lines are registered", () => {
  for (const key of [
    "chat.readingSkill",
    "chat.whichSkill",
    "chat.unknownSkill",
    "chat.draftFailed",
    "chat.skillNotFound",
  ])
    expect(LINE_KEYS).toContain(key);
});

test("B-13.T15 folder refusal lines are registered", () => {
  expect(LINE_KEYS).toContain("chat.folderOutside");
  expect(LINE_KEYS).toContain("chat.folderWhole");
  expect(LINE_KEYS).toContain("chat.folderHidden");
  expect(LINE_KEYS).toContain("chat.folderLibrary");
  expect(LINE_KEYS).toContain("chat.folderOwn");
  expect(LINE_KEYS).toContain("chat.folderBackup");
  expect(LINE_KEYS).toContain("chat.folderNoDrive");
});
