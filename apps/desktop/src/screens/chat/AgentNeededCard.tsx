import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRoute } from "../../nav/route";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Chat.module.css";

export function AgentNeededCard({
  card,
}: {
  card: Extract<CardView, { type: "agent_needed" }>;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = card.agentName ?? card.agentId ?? "";

  const triggerAgentAction = async (operation: "agents.signIn" | "agents.setUp") => {
    if (!card.agentId || busy) return;
    setBusy(true);
    try {
      await action(operation, { agentId: card.agentId });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.card}>
      <p>
        {card.need === "permission"
          ? t("chat.permissionOff")
          : card.need === "sign_in"
            ? t("chat.agentSignedOut", { agent: name })
            : `${name}: ${t("agentState.not_installed")}`}
      </p>
      {card.state === "open" && (
        <div className={styles.actions}>
          {card.need === "permission" ? (
            <Button onClick={() => setOpen(true)}>{t("chat.turnOnPermission")}</Button>
          ) : card.need === "sign_in" && card.agentId ? (
            <Button disabled={busy} onClick={() => void triggerAgentAction("agents.signIn")}>
              {t("chat.signInAgent", { name })}
            </Button>
          ) : card.need === "set_up" && card.agentId ? (
            <Button disabled={busy} onClick={() => void triggerAgentAction("agents.setUp")}>
              {t("chat.setUpAgent", { name })}
            </Button>
          ) : null}
          <Button onClick={() => navigate({ screen: "settings" })}>{t("chat.openSettings")}</Button>
        </div>
      )}
      <PermissionDialog open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
