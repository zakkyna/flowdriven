import type { Agent, CardView, MessageView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { AgentNeededCard } from "./AgentNeededCard";
import { ChangeCard } from "./ChangeCard";
import styles from "./Chat.module.css";
import { ConfirmCard } from "./ConfirmCard";
import { DecisionCard } from "./DecisionCard";
import { DraftCard } from "./DraftCard";
import { Form } from "./Form";
import { InputsForm } from "./InputsForm";
import { Lines } from "./Lines";
import { MessageChips } from "./MessageChips";
import { PlanCard } from "./PlanCard";
import { RunCardGroup } from "./RunCard";
import { RunOfferCard } from "./RunOfferCard";
import { ScheduleCard } from "./ScheduleCard";
import { StatusCard } from "./StatusCard";
import { StopCard } from "./StopCard";
import { TurnFailedCard } from "./TurnFailedCard";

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
  return null;
}

export function Cards({
  message,
  chatId,
  now,
  zone,
  chatLanguage,
  agents,
  showChips = false,
  improving = false,
}: {
  message: MessageView;
  chatId: string;
  now?: () => number;
  zone?: string;
  chatLanguage: string;
  agents?: readonly Agent[];
  showChips?: boolean;
  improving?: boolean;
}): ReactElement | null {
  const card = message.card;
  const header =
    message.line || message.text ? (
      <div>
        {message.line && (
          <Lines
            line={message.line}
            language={message.language ?? chatLanguage}
            outside={message.outside}
            agents={agents}
            message={message}
          />
        )}
        {message.text && <SafeText text={message.text} outside={message.outside} links="text" />}
      </div>
    ) : null;

  const body =
    card?.type === "inputs_ask" ? (
      <InputsForm card={card} chatId={chatId} messageId={message.id} chatLanguage={chatLanguage} />
    ) : card?.type === "form" ? (
      <Form card={card} chatId={chatId} messageId={message.id} zone={zone} now={now} />
    ) : card?.type === "plan" || card?.type === "ask_run" ? (
      <PlanCard card={card} chatId={chatId} messageId={message.id} outside={message.outside} />
    ) : card?.type === "runs" ? (
      <RunCardGroup runs={card.runs} agents={agents} />
    ) : card?.type === "stop" ? (
      <StopCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "status" ? (
      <StatusCard card={card} />
    ) : card?.type === "agent_needed" ? (
      <AgentNeededCard card={card} />
    ) : card?.type === "decision" ? (
      <DecisionCard card={card} now={now} zone={zone} />
    ) : card?.type === "draft" ? (
      <DraftCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "change" ? (
      <ChangeCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "schedule" ? (
      <ScheduleCard card={card} chatId={chatId} messageId={message.id} outside={message.outside} />
    ) : card?.type === "turn_failed" && card.failure === "not_understood" && improving ? (
      <TurnFailedCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "confirm" ? (
      <ConfirmCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "run_offer" ? (
      <RunOfferCard card={card} chatId={chatId} messageId={message.id} />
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
