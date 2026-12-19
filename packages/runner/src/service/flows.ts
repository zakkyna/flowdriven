import { resolve } from "node:path";
import { type FlowsConfirmInput, type FlowsConfirmOutput, RunnerError } from "@flowdriven/contracts";
import { FlowManifest } from "@flowdriven/sdk";
import { isInside, resolveDeep } from "../claude/paths.ts";
import { fold } from "../folders/extra.ts";
import { pinnedPlace } from "../rules/folder-place.ts";
import { pinsFor, type SkillHash } from "../skills/pins.ts";
import type {
  Confirmation,
  FlowRow,
  RuleInput,
  RuleRow,
  StartRow,
  Store,
  WaitingQuestion,
} from "../storage.ts";
import { toFlowDetail } from "./map-flow.ts";

export function checkConfirmable(
  manifest: import("@flowdriven/sdk").FlowManifest,
  onItsOwn: string[],
  fixedTouchIds?: readonly string[],
) {
  const touches = "touches" in manifest ? (manifest.touches ?? []) : [];
  if (onItsOwn.some((id) => !touches.some((t) => t.id === id)))
    throw new RunnerError("invalid_input", "Unknown touch.", { reason: "touch_unknown" });
  const selected = touches.filter((t) => onItsOwn.includes(t.id));
  if (selected.some((t) => t.rule === "not_allowed"))
    throw new RunnerError("not_allowed", "Touch is forbidden.", { reason: "never_does" });
  if (selected.some((t) => ["send", "post", "pay", "delete", "merge"].includes(t.effect)))
    throw new RunnerError("not_allowed", "Touch always asks.", { reason: "always_asks" });
  if (
    selected.some(
      (t) =>
        t.effect !== "read" &&
        ((fixedTouchIds !== undefined && !fixedTouchIds.includes(t.id)) ||
          !t.place ||
          !(t.effect === "change"
            ? ["account", "folder"].includes(t.place.kind)
            : t.effect === "local_write"
              ? t.place.kind === "folder"
              : t.effect === "run_command" && t.place.kind === "command")),
    )
  )
    throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
  if (manifest.inputs.some((i) => i.type === "secret_ref"))
    throw new RunnerError("not_allowed", "Keychain required.", { reason: "needs_keychain" });
  return { touches, selected };
}

export function fixedTouchIdsForFlow(store: Store, row: FlowRow): readonly string[] | undefined {
  const draftId =
    row.savedBy?.kind === "save_flow" || row.savedBy?.kind === "save_change"
      ? row.savedBy.draftId
      : undefined;
  if (!draftId) return undefined;
  const draft = store.getDraft(draftId);
  if (draft) return draft.fixedTouchIds ?? [];
  const detail = store
    .listAudit()
    .find(
      (entry) =>
        entry.kind === "flow_saved" &&
        entry.detail !== null &&
        typeof entry.detail === "object" &&
        !Array.isArray(entry.detail) &&
        entry.detail.draftId === draftId &&
        entry.detail.flowId === row.id &&
        entry.detail.hash === row.hash,
    )?.detail;
  return detail && typeof detail === "object" && !Array.isArray(detail) && Array.isArray(detail.onItsOwn)
    ? detail.onItsOwn.filter((id): id is string => typeof id === "string")
    : [];
}

export function codexOfferTouchIdsForFlow(store: Store, row: FlowRow): readonly string[] {
  const confirmation = store.getConfirmation(row.id);
  return confirmation?.hash === row.hash ? (confirmation.codexOfferTouchIds ?? []) : [];
}

export function auditCodexOfferRule(
  store: Store,
  rule: RuleRow,
  source: { chatId: string } & ({ startId: string } | { draftId: string }),
) {
  store.appendAudit({
    at: rule.createdAt,
    kind: "rule_created",
    detail: {
      ruleId: rule.id,
      flowId: rule.flowId,
      touchId: rule.touchId,
      effect: rule.effect,
      placeKind: rule.place.kind,
      by: "confirm",
      via: "codex_offer",
      ...source,
    },
  });
}

export function createRuleFromCodexOffer(
  store: Store,
  row: FlowRow,
  manifest: FlowManifest,
  touchId: string,
  confirmation: Confirmation,
  at: string,
  source: { chatId: string; start: StartRow; offeredPlace: string; offeredFolder?: string },
) {
  const { chatId, start } = source;
  if (start.agent?.agent !== "codex" || confirmation.hash !== row.hash)
    throw new RunnerError("conflict", "Permission offer changed.", { reason: "card_stale" });
  const fileParentOffer =
    confirmation.codexOfferTouchIds?.includes(touchId) &&
    "touches" in manifest &&
    manifest.touches?.some((touch) => touch.id === touchId && touch.effect === "local_write");
  const { selected } = checkConfirmable(
    manifest,
    [touchId],
    fileParentOffer ? [touchId] : fixedTouchIdsForFlow(store, row),
  );
  const touch = selected[0];
  if (!touch?.place)
    throw new RunnerError("not_allowed", "Place is not fixed.", { reason: "place_not_fixed" });
  const place = pinnedPlace(touch.place, confirmation.pins.folders);
  if (
    place.value !== source.offeredPlace ||
    (touch.effect === "local_write" &&
      (!source.offeredFolder || resolveDeep(place.value) !== source.offeredFolder))
  )
    throw new RunnerError("conflict", "Permission offer changed.", { reason: "card_stale" });
  const rule = store.makeRule({
    flowId: row.id,
    touchId,
    effect: touch.effect,
    place,
    sentence: touch.sentence,
    createdAt: at,
    createdBy: "confirm",
    confirmationHash: row.hash,
  });
  auditCodexOfferRule(store, rule, { chatId, startId: start.id });
}

export function createFlowHandlers(
  store: Store,
  now: () => Date,
  dataDir: string,
  onConfirmed?: (
    flowId: string,
    hash: string,
    pending: WaitingQuestion["pendingStart"],
    given?: WaitingQuestion["given"],
  ) => void,
  skillHash: SkillHash = () => undefined,
) {
  return {
    confirm(
      input: FlowsConfirmInput,
      by: "confirm_dialog" | "save_change" = "confirm_dialog",
      codexOffers?: { eligible: string[]; accepted: string[] },
    ): FlowsConfirmOutput {
      const head = store.getFlowHead(input.flowId);
      const row = store.getFlow(input.flowId, input.hash);
      if (head?.deletedAt)
        throw new RunnerError("not_found", "Flow not found.", {
          reason: "flow_deleted",
        });
      const headHash = head?.headHash ?? store.getFlow(input.flowId)?.hash;
      if (!headHash) throw new RunnerError("not_found", "Flow not found.");
      if (headHash !== input.hash)
        throw new RunnerError("conflict", "Flow changed.", { reason: "hash_mismatch" });
      if (!row) throw new RunnerError("not_found", "Flow version not found.");
      const manifest = FlowManifest.parse(row.manifest);
      const fixedTouchIds = fixedTouchIdsForFlow(store, row);
      const changeOffers = by === "save_change" ? codexOffers : undefined;
      const { touches, selected } = checkConfirmable(
        manifest,
        input.onItsOwn,
        changeOffers?.accepted.length ? [...(fixedTouchIds ?? []), ...changeOffers.accepted] : fixedTouchIds,
      );
      const folders = manifest.requirements.filter((r) => r.type === "path");
      if (folders.some((r) => !input.pins?.[r.id]))
        throw new RunnerError("invalid_input", "Folder pin is missing.", { reason: "pins_missing" });
      const pinPaths = Object.values(input.pins ?? {});
      if (pinPaths.length > 0) {
        const resolvedData = dataDir ? resolveDeep(resolve(dataDir)) : undefined;
        if (!resolvedData)
          throw new RunnerError("invalid_input", "Folder pin is invalid.", { reason: "pin_invalid" });
        const dataFold = fold(resolvedData);
        for (const path of pinPaths) {
          const resolvedPin = resolveDeep(path);
          if (!resolvedPin)
            throw new RunnerError("invalid_input", "Folder pin is invalid.", { reason: "pin_invalid" });
          const pinFold = fold(resolvedPin);
          if (isInside(dataFold, pinFold) || isInside(pinFold, dataFold))
            throw new RunnerError("invalid_input", "Folder pin is invalid.", { reason: "pin_invalid" });
        }
      }
      const folderPins = Object.fromEntries(
        folders.map((r) => [r.id, { path: input.pins?.[r.id] ?? "", access: r.access }]),
      );
      const at = now().toISOString();
      const ruleInputs: RuleInput[] = selected.flatMap((t) =>
        t.effect === "read" || !t.place
          ? []
          : [
              {
                flowId: input.flowId,
                touchId: t.id,
                effect: t.effect,
                place: pinnedPlace(t.place, folderPins),
                sentence: t.sentence,
                createdAt: at,
                createdBy: "confirm" as const,
                confirmationHash: input.hash,
              },
            ],
      );
      const pending: { pending: WaitingQuestion["pendingStart"]; given: WaitingQuestion["given"] }[] = [];
      const result = store.transaction(() => {
        const previous = store.getConfirmation(input.flowId);
        const rules = { created: [] as string[], kept: [] as string[], ended: [] as string[] };
        const sentences = new Map(store.listRules().map((rule) => [rule.id, rule.sentence]));
        for (const existing of store
          .listRules()
          .filter((r) => r.flowId === input.flowId && r.state === "active")) {
          const touch = touches.find((t) => t.id === existing.touchId);
          const place = touch?.place && pinnedPlace(touch.place, folderPins);
          const same =
            touch?.effect === existing.effect &&
            place?.kind === existing.place.kind &&
            place?.value === existing.place.value;
          if (same && input.onItsOwn.includes(existing.touchId)) rules.kept.push(existing.id);
          else {
            const by = same ? "moved_to_asks_first" : "flow_changed";
            store.revokeRule(existing.id, by);
            rules.ended.push(existing.id);
            store.appendAudit({
              at,
              kind: "rule_revoked",
              detail: {
                ruleId: existing.id,
                flowId: existing.flowId,
                touchId: existing.touchId,
                effect: existing.effect,
                placeKind: existing.place.kind,
                by,
              },
            });
          }
        }
        for (const rule of ruleInputs) {
          if (store.listRules().some((r) => rules.kept.includes(r.id) && r.touchId === rule.touchId))
            continue;
          const created = store.makeRule(rule);
          rules.created.push(created.id);
          store.appendAudit({
            at,
            kind: "rule_created",
            detail: {
              ruleId: created.id,
              flowId: created.flowId,
              touchId: created.touchId,
              effect: created.effect,
              placeKind: created.place.kind,
              by: "confirm",
            },
          });
        }
        store.putConfirmation({
          flowId: input.flowId,
          hash: input.hash,
          at,
          by,
          onItsOwn: input.onItsOwn,
          ...(changeOffers?.eligible.length ? { codexOfferTouchIds: changeOffers.eligible } : {}),
          pins: {
            skills:
              by === "save_change"
                ? Object.fromEntries(
                    manifest.requirements
                      .filter((r) => r.type === "skill" && previous?.pins.skills[r.id])
                      .map((r) => [r.id, previous?.pins.skills[r.id] ?? ""]),
                  )
                : pinsFor(manifest, skillHash),
            folders: Object.fromEntries(
              folders.map((r) => [r.id, { path: input.pins?.[r.id] ?? "", access: r.access }]),
            ),
          },
        });
        for (const q of store
          .listQuestions()
          .filter((q) => q.flowId === input.flowId && q.kind === "confirm" && q.state === "open")) {
          pending.push({ pending: q.pendingStart, given: q.given });
          store.putQuestion({ ...q, state: "closed", updatedAt: at });
          const message = store.getMessage(q.messageId);
          if (message?.card?.state === "open")
            store.putMessage({
              ...message,
              card: { ...message.card, state: "answered", answer: { action: "confirm_flow", at } },
            });
        }
        store.appendAudit({
          at,
          kind: "flow_confirmed",
          detail: { flowId: input.flowId, hash: input.hash, onItsOwn: input.onItsOwn, by },
        });
        if (previous && previous.hash !== input.hash)
          store.appendAudit({
            at,
            kind: "flow_changed",
            detail: {
              flowId: input.flowId,
              name: manifest.name,
              keptSentences: rules.kept.map((id) => sentences.get(id) ?? ""),
              endedSentences: rules.ended.map((id) => sentences.get(id) ?? ""),
              oldHash: previous.hash,
              newHash: input.hash,
              kept: rules.kept,
              ended: rules.ended,
            },
          });
        return { flow: toFlowDetail(row, store, now(), undefined, skillHash), rules };
      });
      for (const item of pending) onConfirmed?.(input.flowId, input.hash, item.pending, item.given);
      return result;
    },
  };
}
