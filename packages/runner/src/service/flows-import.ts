import { isAbsolute } from "node:path";
import { RunnerError } from "@flowdriven/contracts";
import { hasErrors } from "@flowdriven/sdk";
import { FlowFileError, loadFlowFolder } from "@flowdriven/sdk/node";
import type { Engine } from "../engine.ts";
import type { SkillHash } from "../skills/pins.ts";
import type { Store } from "../storage.ts";
import { toFlowDetail, toFlowSummary } from "./map-flow.ts";

export function createFlowReadHandlers(
  store: Store,
  engine: Engine,
  now: () => Date,
  zone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  skillHash?: SkillHash,
) {
  return {
    list: () =>
      store
        .listFlows()
        .map((row) => toFlowSummary(row, store, now(), zone(), skillHash))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    get: ({ flowId }: { flowId: string }) => {
      const head = store.getFlowHead(flowId);
      if (head?.deletedAt) throw new RunnerError("not_found", "Flow not found.", { reason: "flow_deleted" });
      const row = store.getFlow(flowId);
      if (!row) throw new RunnerError("not_found", "Flow not found.");
      return toFlowDetail(row, store, now(), zone(), skillHash);
    },
    import: ({ path }: { path: string }) => {
      if (!isAbsolute(path))
        throw new RunnerError("invalid_input", "The flow folder must be an absolute path.");
      try {
        const loaded = loadFlowFolder(path);
        if (hasErrors(loaded.issues)) return { issues: loaded.issues };
        const files = Object.fromEntries(
          [...loaded.files].map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
        );
        return store.transaction(() => {
          if (store.getFlowHead(loaded.manifest.id)?.deletedAt)
            throw new RunnerError("invalid_input", "This flow has been deleted.");
          const row = engine.registerFlow(loaded.manifest, loaded.hash, files);
          store.putFlow({ ...row, savedBy: { kind: "import" } });
          if (!store.getFlowHead(row.id))
            store.putFlowHead({
              id: row.id,
              name: loaded.manifest.name,
              summary: loaded.manifest.summary,
              headHash: row.hash,
              createdAt: row.registeredAt,
              updatedAt: row.registeredAt,
              origin: { kind: "import" },
            });
          store.appendAudit({
            at: now().toISOString(),
            kind: "flow_imported",
            detail: { flowId: row.id, hash: row.hash },
          });
          return {
            flow: toFlowSummary(row, store, now(), zone(), skillHash),
            issues: loaded.issues,
            hash: loaded.hash,
          };
        });
      } catch (error) {
        if (error instanceof FlowFileError) throw new RunnerError("invalid_input", error.message);
        if (error instanceof Error && "code" in error && error.code === "ENOENT")
          throw new RunnerError("not_found", "There is no folder at that path.");
        throw error;
      }
    },
  };
}
