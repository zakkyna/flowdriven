import type { Agent } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { listLanguages } from "../../i18n/languages";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { AgentCard } from "./AgentCard";

export function Welcome(): ReactElement {
  const { language, setLanguage, t } = useLanguage();
  const agents = useRunnerQuery("agents.list", {});
  const settings = useRunnerQuery("settings.get", {});
  const action = useRunnerAction();
  const [selectedAgent, setSelectedAgent] = useState<string>();
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [installAgent, setInstallAgent] = useState<Agent | undefined>();
  const [scanMessage, setScanMessage] = useState<string>();
  const readyAgents = agents.data?.filter((agent) => agent.state === "ready") ?? [];
  const ready = readyAgents.length > 0 && settings.data?.agentPermission === "on";

  async function startChat(): Promise<void> {
    const agent = readyAgents.find((item) => item.id === selectedAgent) ?? readyAgents[0];
    if (!agent) return;
    if (!settings.data?.mainAgent && agent.defaultModel) {
      const saved = await action("settings.update", {
        patch: { mainAgent: { agent: agent.id, model: agent.defaultModel } },
      });
      if (!saved.ok) return;
    }
    const created = await action("chats.create", {});
    if (created.ok) window.location.hash = `#/chat/${encodeURIComponent(created.data.chatId)}`;
  }

  async function changeLanguage(code: string): Promise<void> {
    setLanguage(code);
    setSavingLanguage(true);
    const result = await action("settings.update", { patch: { language: code } });
    setSavingLanguage(false);
    if (!result.ok) setLanguage(language);
  }

  async function scanAgain(): Promise<void> {
    const result = await action("agents.rescan", {});
    if (!result.ok) return;
    const newlyFound = result.data.found.flatMap((id) => {
      const agent = result.data.agents.find((item) => item.id === id);
      return agent ? [agent] : [];
    });
    const main = settings.data?.mainAgent;
    setScanMessage(
      main
        ? t("welcome.scanComplete", {
            n: result.data.agents.filter((a) => a.state !== "not_installed").length,
          })
        : newlyFound.length
          ? t("welcome.agentsFound", {
              names: newlyFound.map((a) => a.name).join(` ${t("welcome.and")} `),
              name: newlyFound[0]?.name ?? "",
            })
          : t("welcome.nothingNewFound"),
    );
  }

  return (
    <section data-screen="welcome" data-screen-ready={agents.loading ? "false" : "true"}>
      <div role="radiogroup" aria-label={t("settings.language")}>
        {listLanguages().map((item) => (
          <label key={item.code}>
            <input
              type="radio"
              name="language"
              value={item.code}
              checked={language === item.code}
              disabled={savingLanguage}
              onChange={() => void changeLanguage(item.code)}
            />
            {item.name}
          </label>
        ))}
      </div>
      <h1 tabIndex={-1}>{t("welcome.title")}</h1>
      {ready ? (
        <>
          <h2>{t("welcome.ready")}</h2>
          <button type="button" onClick={() => void startChat()}>
            {t("welcome.startChatting")}
          </button>
        </>
      ) : (
        <>
          <p>
            {[
              t("welcome.introduction"),
              ...(agents.data?.every((agent) => agent.state === "not_installed")
                ? [t("welcome.noneFound")]
                : []),
            ].join(" ")}
          </p>
          <h2>{t("welcome.getStarted")}</h2>
          <p>{t("welcome.permissionExplanation")}</p>
          {scanMessage && <p role="status">{scanMessage}</p>}
          <div>
            {agents.data?.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                t={t}
                onSetUp={() => {
                  setSelectedAgent(agent.id);
                  void action("agents.setUp", { agentId: agent.id });
                }}
                onSignIn={() => void action("agents.signIn", { agentId: agent.id })}
                onInstall={() => setInstallAgent(agent)}
              />
            ))}
          </div>
          <button type="button" onClick={() => void scanAgain()}>
            {t("welcome.scanAgain")}
          </button>
          {installAgent && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={t("welcome.installNameYourself", { name: installAgent.name })}
            >
              <h2>{t("welcome.installNameYourself", { name: installAgent.name })}</h2>
              <ol>
                <li>{t("welcome.openTerminal")}</li>
                <li>{t("welcome.runThisCommand")}</li>
                <li>{t("welcome.returnAndScan")}</li>
              </ol>
              {installAgent.installCommand && (
                <pre>
                  <code>{installAgent.installCommand}</code>
                </pre>
              )}
              <button type="button" onClick={() => setInstallAgent(undefined)}>
                {t("common.close")}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
