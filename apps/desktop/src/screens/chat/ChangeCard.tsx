import type { CardView, ChipView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { TouchList } from "./DraftCard";
import { MessageChips } from "./MessageChips";
import { neverList } from "./neverList";
import styles from "./PlanCard.module.css";

export function ChangeCard({
  card,
  chatId,
  messageId,
  chips,
}: {
  card: Extract<CardView, { type: "change" }>;
  chatId: string;
  messageId: string;
  chips?: ChipView[];
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const { data: flow } = useRunnerQuery(
    "flows.get",
    { flowId: card.draft.flowId ?? "" },
    { skip: !card.draft.flowId || card.state === "flow_deleted" },
  );
  const act = async (value: "save_change" | "cancel_change") => {
    if (acting) return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: value });
      if (!result.ok) toast(result.error.message);
      else if (value === "save_change") toast(t("notify.changeSaved"));
    } finally {
      setActing(false);
    }
  };
  const seen = new Map<string, number>();
  return (
    <article className={styles.card}>
      <div>
        <strong>
          <SafeText
            text={t("chat.changeTitle", {
              name: card.state === "flow_deleted" ? t("chat.deletedFlow") : card.draft.name,
            })}
            links="text"
          />
        </strong>
      </div>
      {(card.draft.changes ?? []).map((entry) => {
        const name = `${entry.sign}:${entry.text}`;
        const count = (seen.get(name) ?? 0) + 1;
        seen.set(name, count);
        const step = card.draft.steps.find(
          (item) =>
            item.title === entry.text &&
            item.asksFirst &&
            !flow?.steps.some((old) => old.title === item.title),
        );
        const touch = card.draft.lists.asksFirst.find(
          (item) => item.sentence === entry.text && !flow?.lists.asksFirst.includes(item.id),
        );
        const suffix =
          card.state === "open" && flow && entry.sign === "+" && (step || touch)
            ? ` (${step || touch?.effect === "send" ? t("chat.asksFirstSend") : t("chat.asksFirstShort")})`
            : "";
        return (
          <div className={styles.intro} key={`${name}:${count}`}>
            <SafeText text={`${entry.sign} ${entry.text}${suffix}`} links="text" />
          </div>
        );
      })}
      {card.draft.outside && (
        <div data-outside-tag="true">
          <Badge tone="wait" icon="alert">
            {t("text.outsideTag")}
          </Badge>
        </div>
      )}
      <TouchList
        heading="common.doesOnItsOwn"
        touches={card.draft.lists.onItsOwn}
        icon="check"
        tone="ok"
        isNew={(touch) => card.state === "open" && !!flow && !flow.touches.some((old) => old.id === touch.id)}
      />
      <TouchList
        heading="common.asksYouFirst"
        touches={card.draft.lists.asksFirst}
        checkedSteps={card.draft.steps}
        icon="hand"
        tone="wait"
        isNew={(touch) => card.state === "open" && !!flow && !flow.touches.some((old) => old.id === touch.id)}
      />
      <TouchList
        heading="common.neverDoes"
        touches={neverList(
          [...card.draft.lists.onItsOwn, ...card.draft.lists.asksFirst, ...card.draft.lists.never],
          t,
        )}
        icon="stop"
        tone="bad"
        isNew={(touch) =>
          !touch.id.startsWith("never-") &&
          card.state === "open" &&
          !!flow &&
          !flow.touches.some((old) => old.id === touch.id)
        }
      />
      {card.state === "open" && card.draft.state === "drafted" && chips?.length ? (
        <MessageChips chatId={chatId} messageId={messageId} chips={chips} disabled={acting} />
      ) : null}
      {card.state === "answered" && card.answer && (
        <Badge tone="ok" icon="check">
          {card.answer.action === "save_change" ? t("chat.saveChange") : t("common.cancel")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={acting} onClick={() => void act("save_change")}>
            {t("chat.saveChange")}
          </Button>
          <Button variant="secondary" disabled={acting} onClick={() => void act("cancel_change")}>
            {t("common.cancel")}
          </Button>
        </div>
      )}
    </article>
  );
}
