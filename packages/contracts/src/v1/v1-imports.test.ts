import { expect, test } from "vitest";

const allowed: Record<string, string> = {
  "packages/runner/src/contracts-load.test.ts": "Legacy contract coverage.",
  "packages/runner/src/main.test.ts": "Legacy contract coverage.",
  "packages/runner/src/review-03b-r19.test.ts": "Legacy contract coverage.",
  "packages/runner/src/review-04-r.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/capabilities.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/claude-harness.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/claude-harness.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/handlers.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/handlers.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/keeper-wiring.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/keeper-wiring.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/map-approval.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/map-flow-v1.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/map-flow.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/map-queue.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/map-run-v1.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/map-run.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/readiness-connector.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/readiness-local.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/readiness-web.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/review-03b-sums.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/run-process.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/run-process.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/server.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/server.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/trigger-wiring.test.ts": "Legacy contract coverage.",
  "packages/runner/src/service/usage-summary.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/service/weekly-limit.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/states.test.ts": "Legacy contract coverage.",
  "packages/runner/src/test-helpers/rpc-client.ts": "Legacy contract or wire retained until its migration.",
  "packages/runner/src/test-helpers/trigger-demo-run.ts":
    "Legacy contract or wire retained until its migration.",
  "packages/contracts/src/operations.test.ts": "Legacy contract coverage.",
  "packages/contracts/src/operations.ts": "Legacy contract or wire retained until its migration.",
  "apps/desktop/src/App.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/app-info.ts": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/legacy/render-legacy.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/legacy/runner-context.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/Builder.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/builder/BuilderScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/Capabilities.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/builder/CapabilitiesPanel.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/ChatPanel.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/Playback.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/StepList.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/StepRow.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/builder/Triggers.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/builder/TriggersPanel.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/harnesses/ConsentDialog.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/harnesses/HarnessCardView.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/harnesses/Harnesses.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/harnesses/HarnessesScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/harnesses/review-03-a5.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/inbox/ApprovalDetail.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/inbox/ApprovalList.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/inbox/Inbox.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/inbox/InboxScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/inbox/PayloadView.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/not-built.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/readiness/FixGuide.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/readiness/ReadinessRow.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/readiness/ReadinessScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/BlockedCalls.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/ItemList.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/RunDetailScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/Runs.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/runs/RunsScreen.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/RunsTable.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/StepBlock.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/StepLong.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/screens/runs/StepUsageLine.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/StepWeb.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/UsageTable.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/runs/WaitingLine.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/settings/BrainSection.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/settings/BudgetSection.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/screens/settings/FallbackSection.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/ui/CheckList.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/ui/RiskBadge.tsx": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/ui/ScreenState.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/ui/flow-state.ts": "Legacy desktop screen or shared UI.",
  "apps/desktop/src/ui/status.test.tsx": "Legacy contract coverage.",
  "apps/desktop/src/ui/status.ts": "Legacy desktop screen or shared UI.",
};
test("TC-CON-41 version 1 importers remain on the explicit list", async () => {
  // @ts-expect-error Node is provided by the Vitest node environment.
  const { readdirSync, readFileSync } = await import("node:fs");
  // @ts-expect-error Node is provided by the Vitest node environment.
  const { fileURLToPath } = await import("node:url");
  // @ts-expect-error Node is provided by the Vitest node environment.
  const { resolve } = await import("node:path");
  const root: string = fileURLToPath(new URL("../../../..", import.meta.url));
  function files(dir: string): string[] {
    const entries = readdirSync(resolve(root, dir), { withFileTypes: true }) as {
      name: string;
      isDirectory(): boolean;
    }[];
    return entries.flatMap((entry) => {
      const path = `${dir}/${entry.name}`;
      return entry.isDirectory() ? files(path) : /\.tsx?$/.test(path) ? [path] : [];
    });
  }
  const actual = ["packages/runner/src", "packages/contracts/src", "apps/desktop/src"]
    .flatMap(files)
    .filter((path) => !path.startsWith("packages/contracts/src/v1/"))
    .filter((path) => {
      const source = readFileSync(resolve(root, path), "utf8");
      return (
        /["']@flowdriven\/(?:contracts|fixtures)\/v1["']/.test(source) ||
        (path.startsWith("packages/contracts/src/") && /["']\.\/v1\//.test(source))
      );
    })
    .sort();
  expect(actual).toEqual(Object.keys(allowed).sort());
  expect(readFileSync(resolve(root, "packages/fixtures/src/client.ts"), "utf8")).not.toMatch(
    /["'][^"']*\/v1(?:\/|["'])/,
  );
});
