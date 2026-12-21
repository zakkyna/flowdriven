import type { Approval } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Dialog } from "../../ui/Dialog";
import { useToast } from "../../ui/Toast";
import { HeldPayload } from "../chat/HeldPayload";
import styles from "./ActivityScreen.module.css";

export function SimilarDialog({
  decisions,
  onClose,
}: {
  decisions: Approval[];
  onClose: () => void;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const first = decisions[0];
  const confirm = async () => {
    if (!first?.runId || !first.similarGroup || decisions.length < 2 || busy) return;
    setBusy(true);
    const result = await action("approvals.resolveSimilar", {
      runId: first.runId,
      group: first.similarGroup,
      approvalIds: decisions.map((item) => item.id),
    });
    setBusy(false);
    if (!result.ok) {
      toast(result.error.message);
      return;
    }
    onClose();
    toast(t("notify.similarApproved", { count: decisions.length }));
  };
  return (
    <Dialog
      title={t("activity.approveSimilarEmails")}
      confirmLabel={t("activity.approveAllCount", { count: decisions.length })}
      confirmDisabled={busy || decisions.length < 2}
      onCancel={onClose}
      onConfirm={() => void confirm()}
    >
      <p>{t("activity.approveSimilarNote", { count: decisions.length })}</p>
      <ol className={styles.similarList}>
        {decisions.map((decision) => (
          <li key={decision.id}>
            <HeldPayload payload={decision.payload} outside={decision.outside} place={decision.place} />
          </li>
        ))}
      </ol>
    </Dialog>
  );
}
