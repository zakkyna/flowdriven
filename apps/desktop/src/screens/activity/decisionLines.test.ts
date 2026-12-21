import { expect, test } from "vitest";
import { drawDecisionLine, drawDecisionLines } from "./decisionLines";

test("TC-j24-40 draws honest decision lines in English without doubled punctuation or tags", () => {
  const rendered = drawDecisionLines(
    [
      { key: "report.youApproved", params: { title: "Send reply to Sam Example." } },
      { key: "report.youApprovedEdited", params: { title: "Send reply to Alex Example." } },
      { key: "report.youApproved", params: { title: "Log hours." } },
      { key: "report.doneByRule", params: { title: "Log hours." } },
      { key: "report.youSaidNo", params: { title: "Post the update." } },
    ],
    "en",
  );

  expect(rendered).toEqual([
    "You approved: Send reply to Sam Example.",
    "You approved your edited version: Send reply to Alex Example.",
    "You approved: Log hours.",
    "Done by your rule: Log hours.",
    "You said no: Post the update. It was not done.",
  ]);
  for (const line of rendered) {
    expect(line).not.toContain("..");
    expect(line).not.toContain("?.");
    expect(line).not.toContain("Includes text from");
  }
});

test("TC-SR7-09 draws all six decision lines in English and Bahasa Indonesia", () => {
  const input = [
    { key: "report.youApproved", params: { title: "Log 8 hours to Project Example." } },
    { key: "report.youApprovedEdited", params: { title: "Send reply to Sam Example?" } },
    { key: "report.doneByRule", params: { title: "Log 8 hours to Project Example." } },
    { key: "report.youSaidNo", params: { title: "Send reply to Sam Example?" } },
    { key: "report.stoppedBeforeAnswer", params: { title: "Send reply to Sam Example?" } },
    { key: "report.youApproved", params: { title: "Log hours?" } },
  ];

  expect(drawDecisionLines(input, "en")).toEqual([
    "You approved: Log 8 hours to Project Example.",
    "You approved your edited version: Send reply to Sam Example.",
    "Done by your rule: Log 8 hours to Project Example.",
    "You said no: Send reply to Sam Example. It was not done.",
    "Stopped before you answered: Send reply to Sam Example. It was not done.",
    "You approved: Log hours.",
  ]);

  expect(drawDecisionLines(input, "id")).toEqual([
    "Anda menyetujui: Log 8 hours to Project Example.",
    "Anda menyetujui versi yang Anda ubah: Send reply to Sam Example.",
    "Dilakukan sesuai aturan Anda: Log 8 hours to Project Example.",
    "Anda menolak: Send reply to Sam Example. Tidak dilakukan.",
    "Dihentikan sebelum Anda menjawab: Send reply to Sam Example. Tidak dilakukan.",
    "Anda menyetujui: Log hours.",
  ]);

  expect(
    drawDecisionLine({ key: "report.youSaidNo", params: { title: "Submit this timesheet entry." } }, "en"),
  ).toBe("You said no: Submit this timesheet entry. It was not done.");
  expect(
    drawDecisionLine({ key: "report.youSaidNo", params: { title: "Submit this timesheet entry." } }, "id"),
  ).toBe("Anda menolak: Submit this timesheet entry. Tidak dilakukan.");
});
