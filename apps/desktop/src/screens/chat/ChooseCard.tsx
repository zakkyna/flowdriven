import type { CardView } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
import styles from "./PlanCard.module.css";

export function ChooseCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "choose" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const [acting, setActing] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const choose = async (option: string) => {
    if (acting || card.state !== "open") return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: "choose", values: { option } });
      if (!result.ok) toast(result.error.message);
      else setChosen(option);
    } finally {
      setActing(false);
    }
  };
  return (
    <article className={styles.card}>
      <p className={styles.intro}>{t("chat.choose")}</p>
      {card.state === "answered" || chosen ? (
        <p className={styles.intro}>
          {card.options.find((option) => !chosen || option.value === chosen)?.label}
        </p>
      ) : (
        <div className={styles.actions}>
          {card.options.map((option) => (
            <Button
              key={option.value}
              disabled={acting || card.state !== "open"}
              onClick={() => void choose(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      )}
    </article>
  );
}
