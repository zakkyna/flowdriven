import type { Agent, ChatView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Icon } from "../../ui/icons";
import { Cards } from "./Cards";
import styles from "./Chat.module.css";
import { Lines } from "./Lines";
import { MessageChips } from "./MessageChips";
import { agentDisplayName } from "./ModelPicker";

export function Thread({
  chat,
  agents,
  now,
  zone,
}: {
  chat: ChatView;
  agents?: readonly Agent[];
  now?: () => number;
  zone?: string;
}): ReactElement {
  const { t } = useLanguage();
  let newestNonPerson = -1;
  for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
    const message = chat.messages[i];
    if (message && message.role !== "person" && message.kind !== "note") {
      newestNonPerson = i;
      break;
    }
  }
  return (
    <div role="log" className={styles.thread}>
      {chat.messages.map((message, index) => {
        const showChips = index === newestNonPerson;
        if (message.kind === "card" || message.kind === "result") {
          return (
            <Cards
              key={message.id}
              message={message}
              chatId={chat.chat.id}
              chatLanguage={chat.chat.language}
              agents={agents}
              showChips={showChips}
              improving={chat.chat.subject?.kind === "improve"}
              now={now}
              zone={zone}
            />
          );
        }
        if (message.kind === "note") {
          return (
            <p key={message.id} role="note" className={styles.modelNote}>
              {message.line ? (
                <Lines
                  line={message.line}
                  language={message.language ?? chat.chat.language}
                  outside={message.outside}
                  agents={agents}
                  messageValues={message.values}
                  now={now}
                  zone={zone}
                />
              ) : message.text !== undefined ? (
                <SafeText text={message.text} outside={message.outside} links="clickable" />
              ) : null}
            </p>
          );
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
              {message.role === "agent" && (
                <div className={styles.speaker}>
                  {chat.chat.agent ? agentDisplayName(chat.chat.agent, agents) : t("text.speakerAgent")}
                </div>
              )}
              {message.line ? (
                <Lines
                  line={message.line}
                  language={message.language ?? chat.chat.language}
                  outside={message.outside}
                  agents={agents}
                  messageValues={message.values}
                  now={now}
                  zone={zone}
                />
              ) : message.text !== undefined ? (
                <SafeText text={message.text} outside={message.outside} links="clickable" />
              ) : null}
              {!person && showChips && message.chips?.length ? (
                <MessageChips chatId={chat.chat.id} messageId={message.id} chips={message.chips} />
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
