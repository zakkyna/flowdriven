import type { ParseContext } from "../inputs/types.ts";
import type { Store, WaitingQuestion } from "../storage.ts";

/** Finds the single open waiting question for a flow, if any. */
export function findOpenQuestion(store: Store, flowId: string): WaitingQuestion | undefined {
  return store.listQuestions().find((question) => question.flowId === flowId && question.state === "open");
}

/** Moves a waiting question's chat to the top by updating its timestamp. */
export function touchQuestionChat(store: Store, chatId: string, at: string): boolean {
  const chat = store.getChat(chatId);
  if (!chat) return false;
  store.putChat({ ...chat, updatedAt: at });
  return true;
}

/** Posts a line with an open chip in a requesting chat pointing to the existing open question chat. */
export function postAlreadyWaiting(
  store: Store,
  input: {
    chatId: string;
    openChatId: string;
    flowName: string;
    at: string;
    newId: (prefix: string) => string;
  },
): boolean {
  if (input.chatId === input.openChatId) return false;
  const currentChat = store.getChat(input.chatId);
  if (!currentChat) return false;
  store.putMessage({
    id: input.newId("msg"),
    chatId: currentChat.id,
    seq: (store.listMessages(currentChat.id).at(-1)?.seq ?? 0) + 1,
    at: input.at,
    role: "flowdriven",
    kind: "line",
    outside: false,
    language: currentChat.language,
    line: { key: "chat.alreadyWaiting", params: { flow: input.flowName } },
    chips: [{ kind: "open", label: { key: "activity.answerInChat" }, chatId: input.openChatId }],
  });
  return true;
}

/** Resolves the start source when an open waiting question is answered. */
export function answerSource(question: WaitingQuestion): WaitingQuestion["source"] {
  return question.source === "schedule" || question.source === "try_next"
    ? "proactive"
    : question.pendingStart.source;
}

/** Builds the date/time parse context anchored to the question's recorded slot and injected zone. */
export function questionParseContext(
  question: WaitingQuestion | undefined,
  now: Date,
  zone: string,
): ParseContext {
  const slotAt = question?.slot?.at ?? question?.pendingStart.request.slotAt;
  return {
    now,
    zone,
    ...(typeof slotAt === "string" ? { slot: new Date(slotAt) } : {}),
  };
}

/** Returns the notification identifier associated with a waiting question. */
export function questionNoticeId(questionId: string): string {
  return `question:${questionId}`;
}

/** Closes open waiting questions for a deleted flow, marks their cards deleted, and returns notice ids to clear. */
export function closeQuestionsForDeletedFlow(store: Store, flowId: string, at: string): string[] {
  const clearedNotices: string[] = [];
  for (const question of store
    .listQuestions()
    .filter((item) => item.flowId === flowId && item.state === "open")) {
    store.putQuestion({ ...question, state: "closed", closedReason: "flow_deleted", updatedAt: at });
    const message = store.getMessage(question.messageId);
    if (message?.card?.state === "open") {
      store.putMessage({
        ...message,
        card: { ...message.card, state: "flow_deleted" },
      });
    }
    if (question.proactive) clearedNotices.push(questionNoticeId(question.id));
  }
  return clearedNotices;
}
