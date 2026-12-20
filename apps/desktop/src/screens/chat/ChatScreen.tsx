import { type ReactElement, useLayoutEffect, useRef } from "react";
import { useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Page } from "../../ui/Page";
import { ScreenState } from "../../ui/ScreenState";
import styles from "./Chat.module.css";
import { Composer } from "./Composer";
import { EmptyChat } from "./EmptyChat";
import { ModelPicker } from "./ModelPicker";
import { Thread } from "./Thread";

export function ChatScreen({
  chatId,
  now,
  zone,
}: {
  chatId: string;
  now?: () => number;
  zone?: string;
}): ReactElement {
  const { t } = useLanguage();
  const chatRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const previous = useRef({ chatId: "", count: 0 });
  const restoreFocus = useRef(false);
  const { data, loading, error, reload } = useRunnerQuery("chats.get", { chatId });
  const { data: runs } = useRunnerQuery("runs.list", {});
  const { data: agents } = useRunnerQuery("agents.list", {});
  useLayoutEffect(() => {
    const body = chatRef.current?.closest<HTMLElement>('[data-scroll="top"]');
    if (!body || !data) return;
    const changedChat = previous.current.chatId !== chatId;
    const added = data.messages.length > previous.current.count;
    if (
      changedChat ||
      (added &&
        (atBottom.current ||
          data.messages.slice(previous.current.count).some((message) => message.role === "person")))
    ) {
      body.scrollTo({ top: body.scrollHeight });
      atBottom.current = true;
    }
    previous.current = { chatId, count: data.messages.length };
    const onScroll = () => {
      atBottom.current = body.scrollHeight - body.scrollTop - body.clientHeight <= 80;
    };
    body.addEventListener("scroll", onScroll);
    return () => body.removeEventListener("scroll", onScroll);
  }, [chatId, data]);
  if (!data)
    return (
      <ScreenState screen="chat" title={t("rail.chats")} loading={loading} error={error} reload={reload} />
    );
  const relevant = runs
    ?.filter((run) => run.chatId === chatId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const active =
    relevant?.find((run) => run.state === "running") ??
    relevant?.find((run) => run.state === "waiting_approval");
  const empty = !data.messages.some((message) => message.kind !== "note");
  const composer = (
    <Composer
      key={chatId}
      restoreFocus={restoreFocus}
      empty={empty}
      chatId={chatId}
      initialText={data.composerText}
      flowName={active?.flowName}
      trailing={
        <ModelPicker chatId={chatId} agentId={data.chat.agent} modelId={data.chat.model} agents={agents} />
      }
    />
  );
  return (
    <Page screen="chat" identity={chatId} ready title={data.chat.title || t("rail.newChat")} size="dock">
      <div ref={chatRef} className={styles.chat}>
        {empty ? (
          <EmptyChat chat={data} agents={agents}>
            {composer}
          </EmptyChat>
        ) : (
          <>
            <Thread chat={data} agents={agents} now={now} zone={zone} />
            {composer}
          </>
        )}
      </div>
    </Page>
  );
}
