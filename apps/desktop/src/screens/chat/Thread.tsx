import type { ChatView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { SafeText } from "../../text/SafeText";
import { Icon } from "../../ui/icons";
import { Cards } from "./Cards";
import styles from "./Chat.module.css";
import { Lines } from "./Lines";

export function Thread({
  chat,
  now,
  zone,
}: {
  chat: ChatView;
  now?: () => number;
  zone?: string;
}): ReactElement {
  return (
    <div role="log" className={styles.thread}>
      {chat.messages.map((message) => {
        if (message.kind === "card" || message.kind === "result") {
          return <Cards key={message.id} message={message} chatId={chat.chat.id} now={now} zone={zone} />;
        }
        const person = message.role === "person";
        return (
          <div key={message.id} className={person ? styles.person : styles.agent}>
            {!person && (
              <span className={styles.avatar}>
                <Icon name="mark" size={20} />
              </span>
            )}
            <div className={person ? styles.bubble : styles.content}>
              {message.line ? (
                <Lines
                  line={message.line}
                  language={message.language ?? chat.chat.language}
                  outside={message.outside}
                />
              ) : message.text !== undefined ? (
                <SafeText text={message.text} outside={message.outside} links="clickable" />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
