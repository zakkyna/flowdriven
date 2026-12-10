import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useMemo, useState } from "react";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./PlanCard.module.css";

function ValueList({
  values,
  outside,
}: {
  values: readonly { label: string; text: string }[];
  outside: boolean;
}): ReactElement | null {
  if (values.length === 0) return null;
  return (
    <div className={styles.values}>
      {values.map((value) => (
        <SafeText
          key={`${value.label}:${value.text}`}
          text={`${value.label}: ${value.text}`}
          outside={outside}
          hideOutsideTag
          links="text"
        />
      ))}
    </div>
  );
}

/**
 * Renders a `plan` or `ask_run` card in the chat thread.
 */
export function PlanCard({
  card,
  chatId,
  messageId,
  outside = false,
}: {
  card: Extract<CardView, { type: "plan" | "ask_run" }>;
  chatId: string;
  messageId: string;
  outside?: boolean;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const { data: flows } = useRunnerQuery("flows.list", {});
  const [acting, setActing] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);

  const flowIds = useMemo(() => new Set(flows?.map((flow) => flow.id)), [flows]);

  const act = async (cardAction: "start" | "change_plan" | "run" | "not_now") => {
    if (acting) return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: cardAction });
      if (result.ok) {
        setPermissionOff(false);
      } else if (result.error.reason === "permission_off") {
        setPermissionOff(true);
      } else {
        toast(result.error.message);
      }
    } finally {
      setActing(false);
    }
  };

  const deletedLabel = t("chat.deletedFlow");

  if (card.type === "ask_run") {
    const isDeleted = card.state === "flow_deleted" || (flows !== undefined && !flowIds.has(card.flowId));
    const displayName = isDeleted ? deletedLabel : card.name;
    const showButtons = card.state === "open" && !isDeleted;

    return (
      <article className={styles.card}>
        <SafeText text={t("chat.askRun", { flow: displayName })} links="text" className={styles.intro} />
        {!isDeleted && <ValueList values={card.values} outside={outside} />}
        {outside && (
          <div data-outside-tag="true">
            <Badge tone="wait" icon="alert">
              {t("text.outsideTag")}
            </Badge>
          </div>
        )}
        {permissionOff && (
          <div role="alert" className={styles.permissionNotice}>
            <span>{t("chat.permissionOff")}</span>
            <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
          </div>
        )}
        {showButtons && (
          <div className={styles.actions}>
            <Button variant="primary" disabled={acting} onClick={() => void act("run")}>
              {t("common.run")}
            </Button>
            <Button variant="secondary" disabled={acting} onClick={() => void act("not_now")}>
              {t("chat.notNow")}
            </Button>
          </div>
        )}
        <PermissionDialog
          open={permissionOpen}
          onClose={() => setPermissionOpen(false)}
          onGranted={() => setPermissionOff(false)}
        />
      </article>
    );
  }

  const anyMissing = flows !== undefined && card.items.some((item) => !flowIds.has(item.flowId));
  const isDeleted = card.state === "flow_deleted" || anyMissing;
  const intro =
    card.mode === "chain"
      ? t("chat.planChain")
      : card.items.length === 2
        ? t("chat.planTogetherBoth")
        : t("chat.planTogetherMany", { count: card.items.length });

  const itemNames = card.items.map((item) => {
    const itemDeleted =
      (flows !== undefined && !flowIds.has(item.flowId)) || (card.state === "flow_deleted" && !anyMissing);
    return itemDeleted ? deletedLabel : item.name;
  });
  const showButtons = card.state === "open" && !isDeleted;
  const seenFlows = new Map<string, number>();

  return (
    <article className={styles.card}>
      <p className={styles.intro}>{intro}</p>
      <ol className={styles.list}>
        {card.items.map((item, index) => {
          const count = (seenFlows.get(item.flowId) ?? 0) + 1;
          seenFlows.set(item.flowId, count);
          const itemKey = `${item.flowId}#${count}`;
          const name = itemNames[index] ?? deletedLabel;
          const previousName = index > 0 ? (itemNames[index - 1] ?? deletedLabel) : "";
          const lineText =
            card.mode === "chain" && index > 0
              ? t("chat.planStartsAfter", { flow: name, previous: previousName })
              : name;
          return (
            <li key={itemKey} className={styles.item}>
              <SafeText text={lineText} links="text" />
              {!isDeleted && <ValueList values={item.values} outside={outside} />}
            </li>
          );
        })}
      </ol>
      {outside && (
        <div data-outside-tag="true">
          <Badge tone="wait" icon="alert">
            {t("text.outsideTag")}
          </Badge>
        </div>
      )}
      {permissionOff && (
        <div role="alert" className={styles.permissionNotice}>
          <span>{t("chat.permissionOff")}</span>
          <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
        </div>
      )}
      {showButtons && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={acting} onClick={() => void act("start")}>
            {t("chat.start")}
          </Button>
          <Button variant="secondary" disabled={acting} onClick={() => void act("change_plan")}>
            {t("chat.change")}
          </Button>
        </div>
      )}
      <PermissionDialog
        open={permissionOpen}
        onClose={() => setPermissionOpen(false)}
        onGranted={() => setPermissionOff(false)}
      />
    </article>
  );
}
