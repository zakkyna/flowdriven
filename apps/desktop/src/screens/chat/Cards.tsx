import type { Agent, MessageView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { SafeText } from "../../text/SafeText";
import { AgentNeededCard } from "./AgentNeededCard";
import { ChangeCard } from "./ChangeCard";
import { ChooseCard } from "./ChooseCard";
import { ConfirmCard } from "./ConfirmCard";
import { DecisionCard } from "./DecisionCard";
import { DraftCard } from "./DraftCard";
import { Form } from "./Form";
import { InputsForm } from "./InputsForm";
import { Lines } from "./Lines";
import { MessageChips } from "./MessageChips";
import { PlanCard } from "./PlanCard";
import { RepeatOfferCard } from "./RepeatOfferCard";
import { RunCardGroup } from "./RunCard";
import { RunOfferCard } from "./RunOfferCard";
import { ScheduleCard } from "./ScheduleCard";
import { StatusCard } from "./StatusCard";
import { StopCard } from "./StopCard";
import { TurnFailedCard } from "./TurnFailedCard";
import { UnscheduleCard } from "./UnscheduleCard";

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
            messageValues={message.values}
            message={message}
            now={now}
            zone={zone}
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
      <DraftCard card={card} chatId={chatId} messageId={message.id} chips={message.chips} />
    ) : card?.type === "change" ? (
      <ChangeCard card={card} chatId={chatId} messageId={message.id} chips={message.chips} />
    ) : card?.type === "schedule" ? (
      <ScheduleCard card={card} chatId={chatId} messageId={message.id} outside={message.outside} />
    ) : card?.type === "turn_failed" ? (
      <TurnFailedCard
        card={card}
        chatId={chatId}
        messageId={message.id}
        improving={improving}
        now={now}
        chips={showChips ? message.chips : undefined}
      />
    ) : card?.type === "confirm" ? (
      <ConfirmCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "run_offer" ? (
      <RunOfferCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "unschedule" ? (
      <UnscheduleCard card={card} chatId={chatId} messageId={message.id} outside={message.outside} />
    ) : card?.type === "choose" ? (
      <ChooseCard card={card} chatId={chatId} messageId={message.id} />
    ) : card?.type === "repeat_offer" ? (
      <RepeatOfferCard card={card} chatId={chatId} messageId={message.id} />
    ) : null;

  const chips =
    showChips &&
    message.chips?.length &&
    card?.type !== "inputs_ask" &&
    card?.type !== "turn_failed" &&
    card?.type !== "draft" &&
    card?.type !== "change" ? (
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
