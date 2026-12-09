import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Badge } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import styles from "./PlanCard.module.css";

export function ChangeCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "change" }>;
  chatId: string;
  messageId: string;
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
  const saved =
    card.draft.state === "saved" || (card.state === "answered" && card.answer?.action === "save_change");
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
      {(
        [
          ["common.doesOnItsOwn", card.draft.lists.onItsOwn],
          ["common.asksYouFirst", card.draft.lists.asksFirst],
          ["common.neverDoes", card.draft.lists.never],
        ] as const
      ).map(([heading, touches]) => (
        <section key={heading}>
          <h4>{t(heading)}</h4>
          <ul>
            {touches.map((touch) => (
              <li key={touch.id}>
                <SafeText
                  text={
                    touch.sentence ||
                    (
                      {
                        send: t("chat.neverSend"),
                        post: t("chat.neverPost"),
                        pay: t("chat.neverPay"),
                        delete: t("chat.neverDelete"),
                        merge: t("chat.neverMerge"),
                      } as Record<string, string>
                    )[touch.effect] ||
                    touch.id
                  }
                  links="text"
                />
                {card.state === "open" && flow && !flow.touches.some((old) => old.id === touch.id) && (
                  <span>{t("status.new")}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {saved && <p>{t("chat.draftSaved")}</p>}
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
