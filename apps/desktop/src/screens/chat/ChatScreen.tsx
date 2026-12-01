import type { ReactElement } from "react";
import { useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Page } from "../../ui/Page";
import { ScreenState } from "../../ui/ScreenState";
import styles from "./Chat.module.css";
import { Composer } from "./Composer";
import { EmptyChat } from "./EmptyChat";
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
    <Composer key={chatId} chatId={chatId} initialText={data.composerText} flowName={active?.flowName} />
  );
  return (
    <Page screen="chat" ready title={data.chat.title}>
      <div className={styles.chat}>
        {data.messages.length === 0 ? (
          <EmptyChat chat={data}>{composer}</EmptyChat>
        ) : (
          <>
            <Thread chat={data} now={now} zone={zone} />
            {composer}
          </>
        )}
      </div>
    </Page>
  );
}
