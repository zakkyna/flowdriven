import { CONTRACT_VERSION, isRunnerError } from "@flowdriven/contracts";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { TranslationKey } from "../i18n/t";
import { quit } from "../shell";
import { useLanguage } from "../shell/language";
import { Button } from "../ui/Button";
import { useRunnerClient } from "./runner-context";

function errorKey(error: unknown): TranslationKey {
  const reason = isRunnerError(error) ? error.reason : undefined;
  switch (reason) {
    case "data_folder_locked":
      return "startup.locked";
    case "store_newer":
      return "startup.newer";
    case "backup_failed":
      return "startup.backup";
    case "migration_failed":
      return "startup.migration";
    case "engine_restart_limit":
      return "startup.restart";
    default:
      return "startup.mismatch";
  }
}
export function VersionGate({ children }: { children: ReactNode }): ReactElement | null {
  const client = useRunnerClient();
  const { t } = useLanguage();
  const [state, setState] = useState<"loading" | "ready" | TranslationKey>("loading");
  const check = useRef<{
    client: typeof client;
    result: ReturnType<typeof client.call<"runner.info">>;
  } | null>(null);
  useEffect(() => {
    let active = true;
    if (!check.current || check.current.client !== client)
      check.current = { client, result: client.call("runner.info", {}) };
    void check.current.result.then(
      (info) => {
        if (active) setState(info.contractVersion === CONTRACT_VERSION ? "ready" : "startup.mismatch");
      },
      (error: unknown) => {
        if (active) setState(errorKey(error));
      },
    );
    return () => {
      active = false;
    };
  }, [client]);
  if (state === "loading") return null;
  if (state === "ready") return <>{children}</>;
  const messages = {
    "startup.mismatch": t("startup.mismatch"),
    "startup.locked": t("startup.locked"),
    "startup.newer": t("startup.newer"),
    "startup.backup": t("startup.backup"),
    "startup.migration": t("startup.migration"),
    "startup.restart": t("startup.restart"),
  };
  return (
    <main>
      <p>{messages[state as keyof typeof messages]}</p>
      <Button onClick={quit}>{t("startup.quit")}</Button>
    </main>
  );
}
