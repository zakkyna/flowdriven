import { isRunnerError, RunnerError } from "@flowdriven/contracts";
import { type ReactElement, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useRunnerClient } from "../runner/runner-context";
import { useLanguage } from "../shell/language";
import { ScreenState } from "../ui/ScreenState";
import { useRoute } from "./route";

function asRunnerError(error: unknown): RunnerError {
  return isRunnerError(error)
    ? error
    : new RunnerError("unavailable", error instanceof Error ? error.message : "Unknown error");
}

export function StartRoute({ children }: { children: ReactNode }): ReactElement | null {
  const client = useRunnerClient();
  const { t } = useLanguage();
  const [route] = useRoute();
  const start = route.screen === "start" || (route.screen === "chat" && !route.chatId);
  const [error, setError] = useState<RunnerError>();
  const [attempt, setAttempt] = useState(0);
  const statusRef = useRef<"idle" | "running" | "error" | "done">("idle");

  const retry = useCallback(() => {
    if (statusRef.current !== "error") return;
    statusRef.current = "running";
    setError(undefined);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!start) return;
    return client.subscribe((event) => {
      if (event.type === "changed" && statusRef.current === "error") retry();
    });
  }, [client, start, retry]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt triggers a start retry.
  useEffect(() => {
    if (!start) {
      statusRef.current = "idle";
      setError(undefined);
      return;
    }
    let active = true;
    statusRef.current = "running";
    setError(undefined);
    void (async () => {
      try {
        const settings = await client.call("settings.get", {});
        if (!active) return;
        if (settings.agentPermission === "unset" || !settings.mainAgent) {
          statusRef.current = "done";
          window.location.hash = "#/welcome";
        } else {
          const chats = await client.call("chats.list", {});
          if (!active) return;
          const chatId = chats[0]?.id ?? (await client.call("chats.create", {})).chatId;
          if (!active) return;
          statusRef.current = "done";
          window.location.hash = `#/chat/${encodeURIComponent(chatId)}`;
        }
      } catch (caught) {
        if (!active) return;
        statusRef.current = "error";
        setError(asRunnerError(caught));
      }
    })();
    return () => {
      active = false;
    };
  }, [client, start, attempt]);

  if (!start) return <>{children}</>;
  if (error)
    return (
      <ScreenState
        screen={route.screen}
        title={t("rail.chats")}
        loading={false}
        error={error}
        reload={retry}
      />
    );
  return null;
}
