import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import { useRunnerClient } from "../runner/runner-context";
import { useRoute } from "./route";

export function StartRoute({ children }: { children: ReactNode }): ReactElement | null {
  const client = useRunnerClient();
  const [route] = useRoute();
  const start = route.screen === "start" || (route.screen === "chat" && !route.chatId);
  const [resolved, setResolved] = useState(!start);
  useEffect(() => {
    if (!start) {
      setResolved(true);
      return;
    }
    let active = true;
    setResolved(false);
    void (async () => {
      const settings = await client.call("settings.get", {});
      if (!active) return;
      if (settings.agentPermission === "unset" || !settings.mainAgent) window.location.hash = "#/welcome";
      else {
        const chats = await client.call("chats.list", {});
        if (!active) return;
        const chatId = chats[0]?.id ?? (await client.call("chats.create", {})).chatId;
        if (active) window.location.hash = `#/chat/${encodeURIComponent(chatId)}`;
      }
      if (active) setResolved(true);
    })();
    return () => {
      active = false;
    };
  }, [client, start]);
  return resolved && !start ? <>{children}</> : null;
}
