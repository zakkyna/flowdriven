import { type ReactElement, useState } from "react";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Page } from "../../ui/Page";
import { useToast } from "../../ui/Toast";
import { agentDisplayName } from "../chat/ModelPicker";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./SkillsScreen.module.css";

export function SkillsScreen({ zone }: { zone?: string }): ReactElement {
  const { t, language } = useLanguage();
  const skills = useRunnerQuery("skills.list", {});
  const agents = useRunnerQuery("agents.list", {});
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const toast = useToast();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  async function makeFlow(skillId: string) {
    setBusy(skillId);
    const result = await action("skills.makeFlow", { skillId });
    setBusy(null);
    if (result.ok) navigate({ screen: "chat", chatId: result.data.chatId });
    else if (result.error.code === "not_allowed" && result.error.reason === "permission_off") {
      toast(t("chat.permissionOff"), {
        action: { label: t("chat.turnOnPermission"), onAction: () => setPermissionOpen(true) },
      });
    } else toast(result.error.message);
  }
  return (
    <Page
      screen="skills"
      ready={!skills.loading && !skills.error}
      title={t("rail.skills")}
      description={t("skills.introduction")}
    >
      {skills.error && <p role="alert">{skills.error.message}</p>}
      {skills.data?.map((skill) => {
        const open = expanded === skill.id;
        const date = skill.lastUsedAt
          ? new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
              weekday: "short",
              day: "numeric",
              month: "short",
              timeZone: zone,
            })
              .format(new Date(skill.lastUsedAt))
              .replace(",", "")
          : "-";
        const usage = t("skills.usage", {
          names: skill.usedBy.map((flow) => flow.name).join(", ") || t("skills.noFlows"),
          time: date,
        }).split(" · ");
        return (
          <article className={styles.card} key={skill.id}>
            <div className={styles.row}>
              <div className={styles.info}>
                <h2>{skill.name}</h2>
                <p className={`${styles.about} ${open ? styles.open : ""}`}>{skill.about}</p>
                <p className={styles.muted}>
                  {skill.origin === "agent"
                    ? agentDisplayName(skill.agentId ?? "", agents.data)
                    : skill.origin === "flowdriven"
                      ? t("skills.bundled")
                      : t("skills.moreSkills")}
                </p>
                <p className={styles.usage}>
                  {usage.map((part) => (
                    <span key={part}>{part}</span>
                  ))}
                </p>
              </div>
              <div className={styles.actions}>
                <Button
                  aria-label={t("skills.makeAFlowFromName", { name: skill.name })}
                  disabled={busy !== null}
                  onClick={() => void makeFlow(skill.id)}
                >
                  {t("skills.makeAFlow")}
                </Button>
                <Button
                  aria-label={
                    open
                      ? t("skills.collapseName", { name: skill.name })
                      : t("skills.expandName", { name: skill.name })
                  }
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : skill.id)}
                >
                  {open ? t("skills.collapse") : t("skills.expand")}
                </Button>
              </div>
            </div>
          </article>
        );
      })}
      <PermissionDialog open={permissionOpen} onClose={() => setPermissionOpen(false)} />
    </Page>
  );
}
