import type { CardView, MessageView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { AgentNeededCard } from "./AgentNeededCard";
import styles from "./Chat.module.css";
import { DecisionCard } from "./DecisionCard";
import { Form } from "./Form";
import { InputsForm } from "./InputsForm";
import { Lines } from "./Lines";
import { MessageChips } from "./MessageChips";
import { StatusCard } from "./StatusCard";
import { StopCard } from "./StopCard";

function UnhandledCard({ card }: { card: CardView }): ReactElement | null {
  const { t } = useLanguage();
  if (card.type === "choose") {
    return (
      <div className={styles.card}>
        <p>{t("chat.choose")}</p>
        <ul>
          {card.options.map((option) => (
            <li key={option.value}>{option.label}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (card.type === "turn_failed") {
    return (
      <div className={styles.card}>
        <p>{t("status.failed")}</p>
        {card.agentName && <p>{card.agentName}</p>}
      </div>
    );
  }
  if ("name" in card) {
    return (
      <div className={styles.card}>
        <p>{card.name}</p>
        {card.type === "repeat_offer" && <p>{card.afterName}</p>}
      </div>
    );
  }
  if ("draft" in card) {
    return (
      <div className={styles.card}>
        <p>{card.draft.name}</p>
      </div>
    );
  }
  if (card.type === "plan") {
    return (
      <div className={styles.card}>
        <ul>
          {card.items.map((item) => (
            <li key={item.flowId}>{item.name}</li>
          ))}
        </ul>
      </div>
    );
  }
  if (card.type === "runs") {
    return (
      <div className={styles.card}>
        <ul>
          {card.runs.map((run) => (
            <li key={run.id}>{run.flowName}</li>
          ))}
        </ul>
      </div>
    );
  }
  return null;
}

export function Cards({
  message,
  chatId,
  now,
  zone,
  chatLanguage,
  showChips = false,
}: {
  message: MessageView;
  chatId: string;
  now?: () => number;
  zone?: string;
  chatLanguage: string;
  showChips?: boolean;
}): ReactElement | null {
  const card = message.card;
  const header =
    message.line || message.text ? (
      <div>
        {message.line && (
          <Lines line={message.line} language={message.language ?? chatLanguage} outside={message.outside} />
        )}
        {message.text && <SafeText text={message.text} outside={message.outside} links="text" />}
      </div>
    ) : null;

  const body =
    card?.type === "inputs_ask" ? (
      <InputsForm card={card} chatId={chatId} messageId={message.id} chatLanguage={chatLanguage} />
    ) : card?.type === "form" ? (
      <Form card={card} chatId={chatId} messageId={message.id} zone={zone} />
    ) : card?.type === "stop" ? (
      <StopCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "status" ? (
      <StatusCard card={card} />
    ) : card?.type === "agent_needed" ? (
      <AgentNeededCard card={card} />
    ) : card?.type === "decision" ? (
      <DecisionCard card={card} now={now} zone={zone} />
    ) : card ? (
      <UnhandledCard card={card} />
    ) : null;

  const chips =
    showChips && message.chips?.length && card?.type !== "inputs_ask" && card?.type !== "turn_failed" ? (
      <MessageChips chatId={chatId} messageId={message.id} chips={message.chips} />
    ) : null;

  if (!header && !body && !chips) return null;
  if (!header && !chips && body) return body;
  if (!body && !chips && header) return header;
  if (!header && !body && chips) return chips;
  return (
    <div>
      {header}
      {body}
      {chips}
    </div>
  );
}
