import type { ReactElement } from "react";
import { useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Page } from "../../ui/Page";
import { ScreenState } from "../../ui/ScreenState";
import { Thread } from "./Thread";

export function ChatScreen({ chatId }: { chatId: string }): ReactElement {
  const { t } = useLanguage();
  const { data, loading, error, reload } = useRunnerQuery("chats.get", { chatId });
  if (!data)
    return (
      <ScreenState screen="chat" title={t("rail.chats")} loading={loading} error={error} reload={reload} />
    );
  return (
    <Page screen="chat" ready title={data.chat.title}>
      <Thread chat={data} />
    </Page>
  );
}
