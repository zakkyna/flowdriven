import type { ChatView } from "@flowdriven/contracts";
import type { ReactElement, ReactNode } from "react";
import { type TranslationKey, t as translate } from "../../i18n/t";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import styles from "./Chat.module.css";

export function EmptyChat({ chat, children }: { chat: ChatView; children: ReactNode }): ReactElement {
  const { t, language } = useLanguage();
  const action = useRunnerAction();
  return (
    <div className={styles.hero}>
      <div className={styles.heroMark}>
        <Icon name="mark" size={52} />
      </div>
      <h2>{t("chat.emptyTitle")}</h2>
      <p>{t("chat.emptyDescription")}</p>
      {children}
      <div className={styles.chips}>
        {chat.starters?.map((starter) => (
          <Button
            key={starter.index}
            icon={starter.code === "status" ? "inbox" : starter.code === "make_flow" ? "plus" : "runs"}
            onClick={() => void action("chats.send", { chatId: chat.chat.id, starter: starter.index })}
          >
            {translate(starter.label.key as TranslationKey, starter.label.params, language)}
          </Button>
        ))}
      </div>
    </div>
  );
}
