# Ready to use: after-V1 polish, quickstart and licence text

**Goal:** a new person on a Mac can clone FlowDriven, follow the README, make a flow, run it and understand every card and history line without guessing.

**What the owner can try at the end:** follow the README Quickstart from a fresh clone; make "list the files in ~/fd-try/in into ~/fd-try/out/list.md", save, run, approve; read the approval card, the flow page and the run history: every place is a full path and every line names its action.

Owner request 2026-12-19 ("buat FlowDriven benar-benar siap dipakai orang"); licence chosen by the owner on 2026-12-19: MIT for everything.

## Tasks

- [x] **R-1 Display leftovers from V1** (Kelas: Terra, UI logic across screens; display only, no runner change)
  1. The approval card title shows the whole place, not a path cut in the middle; long paths wrap.
  2. Run history lines name the action ("Write ~/fd-try/out/list.md"), never "this action".
     Blocked: Audit records do not provide the action path when the runner removes it; naming every action needs a runner change.
  3. The flow page's "Does on its own" list shows full folder paths, like the steps do, never "the in folder".
  4. After Save change, the flow page's touch labels match the saved flow (check first; if already true, add a regression test only).
  5. A folder reached through a symlink shows the real folder too when the two differ (draft card and flow page).
     Blocked: Folder views provide only one path and cannot resolve symlinks in the renderer; showing both needs a runner and contract change.
  Tests: one failing test per item first, next to the code. Gate: `pnpm format`, `pnpm lint`, `pnpm typecheck`, the touched test files.
  Done by: Codex gpt-6.1-terra, 2026-12-19. Evidence: `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm vitest run apps/desktop/src/screens/activity/DecisionCard.test.tsx apps/desktop/src/screens/flows/FlowPage.test.tsx`.
- [x] **R-2 "Which flow?" keeps the typed change** (Kelas: Terra): when the chat asks "Which flow?" before a change, the change the person typed is used after they pick the flow; they are not asked to type it again. Test first. Gate as R-1.
  Done by: Codex gpt-6.1-terra, 2026-12-19. Evidence: `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm vitest run packages/runner/src/assistant/turn.test.ts`.
- [x] **R-3 README for a new person** (Kelas: Luna): Status line says Codex works; Quickstart notes found in the fresh-clone walk; "Licences" says MIT for everything with a link to LICENSE. Gate: `pnpm check:hidden`.
  Fresh-clone walk 2026-12-19 (Node 24.22.3, pnpm 10.9.0): clone, `pnpm install --frozen-lockfile` (1.3 s) and `pnpm build` passed with no snag; no Quickstart change needed. Chair edited the README directly (four lines); LICENSE comes from PR #3.
  Done by: Claude Opus 5.5, 2026-12-19. Evidence: `pnpm check:hidden`.
- [ ] **R-4 Chair step (GUI):** real-app walk make → save → run → approve → Finished on Claude Code and on Codex with a throwaway `FLOWDRIVEN_DATA_DIR`; screenshots checked.
- [ ] **R-5 Chair step:** one independent review of the branch (`codex review`, gpt-6.2-sol); full `pnpm check`; draft pull request with the owner's steps.

- [x] **R-6 A run paused by the spending limit continues after an app restart** (Kelas: Sol; safety-core change). Owner decision 2026-12-19, asked in plain Indonesian, answer: "Lanjutkan otomatis bila batas sudah dinaikkan". When the app starts, a run that was paused only because the spending limit was reached is checked again: if the current limit now allows the next call, the run continues on its own and Activity says it continued after a restart; if not, it stays paused and says so, never "waiting" with no reason. Runs waiting for an approval, a login or an answer are never resumed by this. The spending check is the same one a queued call uses (B-24.T9). Tests first: limit raised → continues once; limit not raised → stays paused with the reason; approval-waiting run untouched; two restarts do not start it twice. Gate as R-1 plus the touched runner tests. One independent security review before merge.
  Done by: Codex gpt-6.2-sol, 2026-12-19. Evidence: `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm vitest run packages/runner/src/service/keeper-wiring.test.ts packages/runner/src/service/keeper-settings-ops.test.ts packages/runner/src/service/keeper-demo.test.ts packages/runner/src/service/spending.test.ts packages/runner/src/service/trigger-wiring.test.ts packages/runner/src/engine-recovery.test.ts packages/runner/src/engine-held.test.ts packages/runner/src/agents packages/runner/src/keeper packages/runner/src/exec packages/runner/src/checks apps/desktop/src/screens/activity/audit-lines.test.ts apps/desktop/src/screens/activity/RunPage.test.tsx apps/desktop/src/i18n/i18n.test.ts`.
  Review fixes (2 low): Codex gpt-6-luna, 2026-12-19. Evidence: `pnpm format`, `pnpm lint`, `pnpm typecheck`, `pnpm vitest run packages/runner/src/exec/recovery-v2.test.ts packages/runner/src/service/keeper-wiring.test.ts`.
