import type { Agent } from "@flowdriven/contracts";
import { type ReactElement, useState } from "react";
import { listLanguages } from "../../i18n/languages";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/icons";
import { RadioGroup } from "../../ui/RadioGroup";
import { AgentCard } from "./AgentCard";
import styles from "./Welcome.module.css";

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
    <section
      className={styles.welcome}
      data-screen="welcome"
      data-screen-ready={agents.loading ? "false" : "true"}
    >
      <Icon name="mark" size={48} />
      <RadioGroup
        label={t("settings.language")}
        options={listLanguages().map((item) => ({
          value: item.code,
          label: item.name,
          disabled: savingLanguage,
        }))}
        value={language}
        onChange={(code) => void changeLanguage(code)}
        orientation="horizontal"
        className={styles.languages}
      />
      <h1 tabIndex={-1}>{t("welcome.title")}</h1>
      <p>
        {[
          t("welcome.introduction"),
          ...(agents.data?.every((agent) => agent.state === "not_installed") ? [t("welcome.noneFound")] : []),
        ].join(" ")}
      </p>
      {ready ? (
        <div className={styles.panel}>
          <h2>{t("welcome.ready")}</h2>
          <Button variant="primary" onClick={() => void startChat()}>
            {t("welcome.startChatting")}
          </Button>
        </div>
      ) : (
        <>
          <div className={styles.panel}>
            <h2>{t("welcome.getStarted")}</h2>
            <p>{t("welcome.permissionExplanation")}</p>
          </div>
          {scanMessage && <p role="status">{scanMessage}</p>}
          <div className={styles.grid}>
            {agents.data?.map((agent) => (
              <AgentCard
                key={agent.id}
                agent={agent}
                t={t}
                onSetUp={() => {
                  setSelectedAgent(agent.id);
                  void action("agents.setUp", { agentId: agent.id });
                }}
                onSignIn={() => {
                  setSelectedAgent(agent.id);
                  void action("agents.signIn", { agentId: agent.id });
                }}
                onInstall={() => setInstallAgent(agent)}
              />
            ))}
          </div>
          <Button variant="quiet" onClick={() => void scanAgain()}>
            {t("welcome.scanAgain")}
          </Button>
          {installAgent && (
            <div className={styles.dialog}>
              <Dialog
                title={t("welcome.installNameYourself", { name: installAgent.name })}
                confirmLabel={t("common.close")}
                onConfirm={() => setInstallAgent(undefined)}
                onCancel={() => setInstallAgent(undefined)}
              >
                <ol>
                  <li>{t("welcome.openTerminal")}</li>
                  <li>{t("welcome.runThisCommand")}</li>
                  <li>{t("welcome.returnAndScan")}</li>
                </ol>
                {installAgent.installCommand && (
                  <pre className={styles.command}>
                    <code>{installAgent.installCommand}</code>
                  </pre>
                )}
              </Dialog>
            </div>
          )}
        </>
      )}
    </section>
  );
}
