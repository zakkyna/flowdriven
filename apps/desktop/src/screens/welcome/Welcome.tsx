import { type ReactElement, useState } from "react";
import { listLanguages } from "../../i18n/languages";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";

export function Welcome(): ReactElement {
  const { language, setLanguage, t } = useLanguage();
  const agents = useRunnerQuery("agents.list", {});
  const settings = useRunnerQuery("settings.get", {});
  const action = useRunnerAction();
  const [selectedAgent, setSelectedAgent] = useState<string>();
  const [savingLanguage, setSavingLanguage] = useState(false);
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
          <div>
            {agents.data?.map((agent) => (
              <article key={agent.id} aria-label={agent.name}>
                <h3>{agent.name}</h3>
                <p>{agent.maker}</p>
                <p>{t(agent.id === "codex" ? "agents.accountCodex" : "agents.accountClaude")}</p>
                <p>{t(agent.risk === "gray" ? "agents.riskGray" : "agents.riskOfficial")}</p>
                <p>{t(`agentState.${agent.state}`)}</p>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAgent(agent.id);
                    void action("agents.setUp", { agentId: agent.id });
                  }}
                >
                  {t("common.setUpName", { name: agent.name })}
                </button>
                {agent.id === "claude-code" && (
                  <a href="#welcome-install">{t("welcome.installItYourself")}</a>
                )}
              </article>
            ))}
          </div>
          <button type="button" onClick={() => {}}>
            {t("welcome.scanAgain")}
          </button>
        </>
      )}
    </section>
  );
}
