import type { Agent, AgentState, Model } from "@flowdriven/contracts";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TranslationKey } from "../../i18n/t";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useMediaQuery } from "../../shell/Drawer";
import { useLanguage } from "../../shell/language";
import { Icon, type IconName } from "../../ui/icons";
import { Menu, type MenuGroup, type MenuItem } from "../../ui/Menu";
import { ToneIcon } from "../../ui/StatusBadge";
import type { Tone } from "../../ui/status";
import styles from "./ModelPicker.module.css";

const PHONE_QUERY = "(max-width: 480px)";

export const V1_AGENT_NAMES: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
};

export const V1_MODEL_NAMES: Record<string, string> = {
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "gpt-6.1-terra": "GPT-6.1 Terra",
  "gpt-6-luna": "GPT-6 Luna",
};

export function agentDisplayName(agentId: string, agents?: readonly Agent[]): string {
  return agents?.find((agent) => agent.id === agentId)?.name ?? V1_AGENT_NAMES[agentId] ?? agentId;
}

export function modelDisplayName(
  agentId: string,
  modelId: string,
  agents?: readonly Agent[],
  loadedModels?: Readonly<Record<string, readonly Model[]>>,
): string {
  const fromLoaded = loadedModels?.[agentId]?.find((model) => model.id === modelId)?.name;
  if (fromLoaded) return fromLoaded;
  const fromAgent = agents
    ?.find((agent) => agent.id === agentId)
    ?.models?.find((model) => model.id === modelId)?.name;
  if (fromAgent) return fromAgent;
  return V1_MODEL_NAMES[modelId] ?? modelId;
}

function agentPickerStatus(
  state: AgentState,
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): { icon: IconName; tone: Tone; words: string } {
  switch (state) {
    case "ready":
      return { icon: "check", tone: "ok", words: t("agentState.ready") };
    case "not_installed":
      return { icon: "circle-slash", tone: "neutral", words: t("agentState.not_installed") };
    case "needs_login":
      return { icon: "key", tone: "wait", words: t("chat.agentNeedsSignIn") };
    case "installing":
      return { icon: "ring", tone: "info", words: t("welcome.installing") };
    case "waiting_login":
      return { icon: "ring", tone: "wait", words: t("common.waitingForSignInProgress") };
    case "unknown":
      return { icon: "dash", tone: "neutral", words: t("agentState.unknown") };
  }
}

function modelNoteWords(
  note: Model["note"],
  t: (key: TranslationKey, params?: Record<string, string | number>) => string,
): string {
  switch (note) {
    case "mostCapable":
      return t("agents.mostCapable");
    case "fastCapable":
      return t("agents.fastCapable");
    case "fastest":
      return t("agents.fastest");
    case "allRound":
      return t("agents.allRound");
    case "carefulCoding":
      return t("agents.carefulCoding");
  }
}

export function ModelPicker({
  chatId,
  agentId,
  modelId,
  agents: agentsProp,
}: {
  chatId: string;
  agentId: string;
  modelId: string;
  agents?: readonly Agent[];
}): ReactElement {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const agentsQuery = useRunnerQuery("agents.list", {}, { skip: agentsProp !== undefined });
  const sourceAgents = agentsProp ?? agentsQuery.data;
  const baseAgents = useMemo(() => sourceAgents ?? [], [sourceAgents]);

  const [overrideAgents, setOverrideAgents] = useState<
    { source: readonly Agent[] | undefined; list: readonly Agent[] } | undefined
  >(undefined);
  const [modelsByAgent, setModelsByAgent] = useState<Record<string, readonly Model[]>>({});
  const [open, setOpen] = useState(false);
  const fetchedRef = useRef<Set<string>>(new Set());

  const agents = overrideAgents && overrideAgents.source === sourceAgents ? overrideAgents.list : baseAgents;

  useEffect(() => {
    if (!open) return;
    let active = true;
    for (const agent of agents) {
      if (agent.state !== "ready" || agent.chats === false || fetchedRef.current.has(agent.id)) continue;
      fetchedRef.current.add(agent.id);
      void action("agents.models", { agentId: agent.id }).then((result) => {
        if (!active || !result.ok) return;
        setModelsByAgent((prev) => ({ ...prev, [agent.id]: result.data }));
      });
    }
    return () => {
      active = false;
    };
  }, [action, agents, open]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (nextOpen) {
        fetchedRef.current = new Set();
        void action("agents.list", {}).then((result) => {
          if (result.ok) setOverrideAgents({ source: sourceAgents, list: result.data });
        });
      } else {
        fetchedRef.current.clear();
      }
    },
    [action, sourceAgents],
  );

  const selectedAgent = agents.find((agent) => agent.id === agentId);
  const selectedState: AgentState = selectedAgent?.state ?? "ready";
  const selectedAgentName = agentDisplayName(agentId, agents);
  const selectedModelName = modelDisplayName(agentId, modelId, agents, modelsByAgent);
  const selectedStatus = agentPickerStatus(selectedState, t);
  const accessibleName = `${selectedAgentName} · ${selectedModelName}, ${selectedStatus.words}`;
  const visibleModelText = isPhone ? selectedModelName : `${selectedAgentName} · ${selectedModelName}`;

  const triggerLabel = (
    <>
      {selectedState === "ready" && <span className={styles.dot} data-ready="true" aria-hidden="true" />}
      <span className={styles.agentModel}>{visibleModelText}</span>
      {selectedState !== "ready" && (
        <span className={styles.stateWords}>
          <ToneIcon icon={selectedStatus.icon} tone={selectedStatus.tone} size={14} />
          <span>{selectedStatus.words}</span>
        </span>
      )}
    </>
  );

  const groups: MenuGroup[] = useMemo(
    () =>
      agents.map((agent) => {
        const status =
          agent.chats === false
            ? { icon: "circle-slash" as const, tone: "neutral" as const, words: t("chat.runsFlowsOnly") }
            : agentPickerStatus(agent.state, t);
        let items: MenuItem[] = [];
        if (agent.chats === false) {
          items = [];
        } else if (agent.state === "ready") {
          const models = modelsByAgent[agent.id] ?? agent.models ?? [];
          items = models.map((model) => {
            const checked = agentId === agent.id && modelId === model.id;
            return {
              id: `${agent.id}:${model.id}`,
              role: "menuitemradio",
              checked,
              onSelect: () => {
                if (agentId !== agent.id || modelId !== model.id) {
                  void action("chats.setAgent", { chatId, agent: agent.id, model: model.id });
                }
              },
              label: (
                <>
                  <span className={styles.checkSlot} aria-hidden="true">
                    {checked && <Icon name="check" size={16} />}
                  </span>
                  <span className={styles.modelRow}>
                    <span className={styles.modelName}>{model.name}</span>
                    {model.isDefault && (
                      <>
                        {" "}
                        <span className={styles.defaultMark} data-tag="default">
                          {t("chat.modelDefault")}
                        </span>
                      </>
                    )}
                  </span>{" "}
                  <small className={styles.modelNote}>{modelNoteWords(model.note, t)}</small>
                </>
              ),
            };
          });
        } else if (agent.state === "not_installed") {
          items = [
            {
              id: `${agent.id}:set-up`,
              role: "menuitem",
              label: t("chat.setUpAgent", { name: agent.name }),
              onSelect: () => {
                void action("agents.setUp", { agentId: agent.id });
              },
            },
          ];
        } else if (agent.state === "needs_login") {
          items = [
            {
              id: `${agent.id}:sign-in`,
              role: "menuitem",
              label: t("chat.signInAgent", { name: agent.name }),
              onSelect: () => {
                void action("agents.signIn", { agentId: agent.id });
              },
            },
          ];
        }

        return {
          id: agent.id,
          label: <strong className={styles.agentTitle}>{agent.name}</strong>,
          trailing: (
            <span className={styles.groupStatus}>
              <ToneIcon icon={status.icon} tone={status.tone} size={14} />
              <span>{status.words}</span>
            </span>
          ),
          items,
        };
      }),
    [action, agentId, agents, chatId, modelId, modelsByAgent, t],
  );

  const footerItems: MenuItem[] = useMemo(
    () => [
      {
        id: "manage-agents",
        role: "menuitem",
        label: t("chat.manageAgents"),
        keepFocusOnClose: false,
        onSelect: () => {
          navigate({ screen: "settings" });
        },
      },
    ],
    [navigate, t],
  );

  return (
    <Menu
      label={triggerLabel}
      ariaLabel={accessibleName}
      triggerClassName={styles.trigger}
      groupHeadingClassName={styles.groupHeading}
      itemClassName={styles.option}
      groups={groups}
      footerItems={footerItems}
      onOpenChange={handleOpenChange}
    />
  );
}
