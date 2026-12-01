import type { ReactElement } from "react";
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
  const { data, loading, error, reload } = useRunnerQuery("chats.get", { chatId });
  const { data: runs } = useRunnerQuery("runs.list", {});
  const { data: agents } = useRunnerQuery("agents.list", {});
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
  const composer = (
    <Composer
      key={chatId}
      chatId={chatId}
      initialText={data.composerText}
      flowName={active?.flowName}
      trailing={
        <ModelPicker chatId={chatId} agentId={data.chat.agent} modelId={data.chat.model} agents={agents} />
      }
    />
  );
  const empty = !data.messages.some((message) => message.kind !== "note");
  return (
    <Page screen="chat" ready title={data.chat.title}>
      <div className={styles.chat}>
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
