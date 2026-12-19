import { type ReactElement, useState } from "react";
import { useRoute } from "../../nav/route";
import { useRunnerAction, useRunnerQuery } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/icons";
import { Page } from "../../ui/Page";
import { StatusBadge, ToneIcon } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import { TouchLine } from "../../ui/TouchLine";
import draftStyles from "../chat/DraftCard.module.css";
import { neverList } from "../chat/neverList";
import { PermissionDialog } from "../settings/PermissionDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import styles from "./FlowPage.module.css";
import { ScheduleSection } from "./ScheduleSection";

export function FlowPage({ flowId, zone }: { flowId: string; zone?: string }): ReactElement {
  const { t, language } = useLanguage();
  const [, navigate] = useRoute();
  const action = useRunnerAction();
  const toast = useToast();
  const flowQuery = useRunnerQuery("flows.get", { flowId });
  const rules = useRunnerQuery("rules.list", { flowId });
  const readiness = useRunnerQuery("readiness.check", { flowId });
  const runs = useRunnerQuery("runs.list", { flowId, limit: 5 });
  const settings = useRunnerQuery("settings.get", {});
  const agents = useRunnerQuery("agents.list", {});
  const [confirm, setConfirm] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const flow = flowQuery.data;
  const checkedSteps =
    flow?.steps.filter((step) =>
      flow.manifest.steps
        .find((item) => item.id === step.id)
        ?.checks.some((check) => check.type === "user" && check.required),
    ) ?? [];
  const main = agents.data?.find((agent) => agent.id === settings.data?.mainAgent?.agent);
  async function improve() {
    if (busy) return;
    setBusy(true);
    const result = await action("chats.create", { subject: { kind: "improve", flowId } });
    setBusy(false);
    if (result.ok) navigate({ screen: "chat", chatId: result.data.chatId });
    else toast(result.error.message);
  }
  async function start() {
    const result = await action("flows.start", { flowId, source: "flows" });
    if (!result.ok) return toast(result.error.message);
    if (result.data.outcome === "started")
      toast(t("flows.startedNotice", { name: flow?.summary.name ?? "" }));
    else if (result.data.outcome === "asked" || result.data.outcome === "needs_confirmation")
      navigate({ screen: "chat", chatId: result.data.chatId });
    else if (result.data.outcome === "refused" && result.data.reason === "permission_off")
      toast(t("chat.permissionOff"), {
        action: { label: t("chat.turnOnPermission"), onAction: () => setPermissionOpen(true) },
      });
  }
  async function remove() {
    const result = await action("flows.delete", { flowId });
    if (result.ok) navigate({ screen: "flows" });
    else
      setDeleteError(result.error.reason === "flow_running" ? t("flows.flowRunning") : result.error.message);
  }
  const headerActions = flow && (
    <div className={styles.actions}>
      <Button
        variant="primary"
        disabled={flow.summary.live === "running"}
        onClick={() =>
          flow.summary.live === "needs_you"
            ? navigate({ screen: "activity" })
            : flow.summary.state !== "confirmed"
              ? setConfirm(true)
              : void start()
        }
      >
        {t(
          flow.summary.live === "running"
            ? "flows.running"
            : flow.summary.live === "needs_you"
              ? "flows.showWaiting"
              : flow.summary.state !== "confirmed"
                ? "flows.confirmFirst"
                : "common.run",
        )}
      </Button>
      <Button onClick={() => void improve()} disabled={busy}>
        {t("flows.improveWithChat")}
      </Button>
      <div className={styles.menu}>
        <Button aria-label={t("flows.moreActions")} aria-expanded={menu} onClick={() => setMenu(!menu)}>
          ⋯
        </Button>
        {menu && (
          <div className={styles.menuItems}>
            <Button
              variant="text"
              onClick={() => {
                setMenu(false);
                setDeleteError("");
                setDeleting(true);
              }}
            >
              {t("common.delete")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
  return (
    <Page
      screen="flow"
      identity={flowId}
      title={flow?.summary.name ?? (flowQuery.error ? t("flows.flowNotFound") : t("rail.flows"))}
      ready={!flowQuery.loading}
      size="wide"
    >
      {flowQuery.error && (
        <>
          <p>
            {flowQuery.error.code === "not_found" ? t("flows.notFoundDescription") : flowQuery.error.message}
          </p>
          <Button onClick={() => navigate({ screen: "flows" })}>{t("common.goToFlows")}</Button>
        </>
      )}
      {flow && (
        <div className={styles.page}>
          <div className={styles.overview}>
            <span className={styles.tile}>
              <Icon name="flows" size={24} />
            </span>
            {headerActions}
          </div>
          <div className={styles.description}>
            <SafeText text={flow.description || flow.summary.summary} links="text" />
          </div>
          {flow.summary.madeFromSkill && (
            <p>
              {t("flows.skillSource")}{" "}
              <a href="#/skills">
                <SafeText text={flow.summary.madeFromSkill.name} links="text" />
              </a>
            </p>
          )}
          {flow.summary.state !== "confirmed" && (
            <div className={styles.banner}>
              <span>{t(flow.summary.state === "changed" ? "status.changed" : "flows.confirmReminder")}</span>
              <Button onClick={() => setConfirm(true)}>{t("common.confirm")}</Button>
            </div>
          )}
          {flow.summary.state === "changed" &&
            flow.changes?.some((change) => change.code === "skill_changed" && change.skill) && (
              <section className={styles.section}>
                <h2>{t("flows.whatChanged")}</h2>
                {flow.changes
                  .filter((change) => change.code === "skill_changed" && change.skill)
                  .map((change) => (
                    <p key={change.skill}>
                      <SafeText text={t("flows.skillChanged", { skill: change.skill ?? "" })} links="text" />
                    </p>
                  ))}
              </section>
            )}
          <section className={styles.section}>
            <h2>{t("common.whatItDoes")}</h2>
            <ol className={styles.steps}>
              {flow.steps.map((step, index) => (
                <li key={step.id}>
                  <span className={styles.node}>{index + 1}</span>
                  <span>
                    <SafeText text={step.title} links="text" />
                    {step.asksFirst && (
                      <span className={styles.askTag}>
                        <Icon name="hand" />
                        {t("common.asksYouFirst")}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </section>
          <section className={styles.section}>
            <h2>{t("common.whatItNeeds")}</h2>
            {flow.inputs.length ? (
              <ul className={styles.inputs}>
                {flow.inputs.map((input) => (
                  <li key={input.id}>
                    <strong>
                      <SafeText text={input.label} links="text" />
                    </strong>
                    <span>
                      {input.line === "remembers"
                        ? `${t("flows.rememberedAnswer")} ${input.remembered ?? ""}`
                        : input.line === "default"
                          ? t("flows.default", {
                              value:
                                input.default?.kind === "today"
                                  ? t("schedule.today")
                                  : input.default?.kind === "value"
                                    ? input.default.value
                                    : "",
                            })
                          : t(input.line === "asks" ? "flows.requiredInput" : "flows.optional")}
                      {input.example && ` ${t("flows.example")} ${input.example}`}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t(checkedSteps.length ? "chat.runsWithResultCheck" : "common.noRestrictions")}</p>
            )}
            <p className={styles.result}>
              <Icon name={flow.result.kind === "chat" ? "send" : "post"} />
              {t(flow.result.kind === "chat" ? "common.resultChat" : "common.resultReport")}
            </p>
          </section>
          <div className={styles.columns}>
            {(
              [
                ["on_its_own", "common.doesOnItsOwn", "check", "ok"],
                ["asks_first", "common.asksYouFirst", "hand", "wait"],
                ["never", "common.neverDoes", "stop", "bad"],
              ] as const
            ).map(([list, label, icon, tone]) => (
              <section className={styles.card} key={list}>
                <h2>
                  <ToneIcon icon={icon} tone={tone} size={16} />
                  {t(label)}
                </h2>
                {(list === "never"
                  ? neverList(flow.touches, t)
                  : flow.touches.filter((touch) => touch.list === list)
                ).length ||
                (list === "asks_first" && checkedSteps.length > 0) ? (
                  <ul>
                    {list === "asks_first" &&
                      checkedSteps.map((step) => (
                        <li key={step.id}>
                          <SafeText text={t("chat.youCheckResult", { step: step.title })} links="text" />
                        </li>
                      ))}
                    {(list === "never"
                      ? neverList(flow.touches, t)
                      : flow.touches.filter((touch) => touch.list === list)
                    ).map((touch) => {
                      const rule = rules.data?.find((item) => item.id === touch.byRule);
                      const sentence =
                        touch.place?.kind === "folder"
                          ? touch.sentence.replace(
                              `the ${touch.place.label} folder`,
                              () => touch.place?.value ?? "",
                            )
                          : touch.sentence;
                      return (
                        <li key={touch.id}>
                          {list === "never" && touch.id.startsWith("never-") ? (
                            <SafeText text={touch.sentence} links="text" />
                          ) : (
                            <TouchLine
                              touch={touch}
                              sentence={rule ? t("flows.allowedRule", { sentence }) : sentence}
                            />
                          )}
                          {rule && (
                            <Button
                              variant="text"
                              onClick={() => void action("rules.revoke", { ruleId: rule.id })}
                            >
                              {t("common.askMeAgain")}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className={draftStyles.emptyLine}>{t("chat.nothing")}</p>
                )}
              </section>
            ))}
          </div>
          <ScheduleSection flow={flow} zone={zone} />
          {((settings.data && settings.data.agentPermission !== "on") ||
            (main && main.state !== "ready") ||
            readiness.data?.items.some((item) => item.state !== "ok")) && (
            <section className={styles.section}>
              <h2>{t("activity.needsYou")}</h2>
              {settings.data && settings.data.agentPermission !== "on" ? (
                <div className={styles.row}>
                  <span>{t("flows.aiAgent")}</span>
                  <Button onClick={() => navigate({ screen: "settings" })}>{t("chat.openSettings")}</Button>
                </div>
              ) : main && (main.state === "needs_login" || main.state === "not_installed") ? (
                <div className={styles.row}>
                  <span>{t("flows.aiAgent")}</span>
                  <Button
                    onClick={() =>
                      void action(main.state === "needs_login" ? "agents.signIn" : "agents.setUp", {
                        agentId: main.id,
                      })
                    }
                  >
                    {t(main.state === "needs_login" ? "chat.signInAgent" : "chat.setUpAgent", {
                      name: main.name,
                    })}
                  </Button>
                </div>
              ) : main && main.state !== "ready" ? (
                <div className={styles.row}>
                  <span>{t("flows.aiAgent")}</span>
                  <StatusBadge kind="agent" code={main.state} />
                </div>
              ) : null}
              {readiness.data?.items
                .filter((item) => item.state !== "ok")
                .map((item) => (
                  <div className={styles.row} key={item.requirementId}>
                    <span>
                      <SafeText text={item.detail ?? item.name} links="text" />
                    </span>
                    <Button
                      onClick={() =>
                        void action("readiness.install", { flowId, requirementId: item.requirementId })
                      }
                    >
                      {t(
                        item.state === "needs_login" ? "flows.signInRequirement" : "flows.installRequirement",
                        { name: item.name },
                      )}
                    </Button>
                  </div>
                ))}
            </section>
          )}
          <section className={styles.section}>
            <h2>{t("flows.recentActivity")}</h2>
            {runs.data?.length ? (
              <ul className={styles.activity}>
                {runs.data.map((run) => (
                  <li key={run.id}>
                    <StatusBadge kind="run" code={run.state} />
                    <time dateTime={run.startedAt}>
                      {new Intl.DateTimeFormat(language === "id" ? "id-ID" : "en-GB", {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: zone,
                      }).format(new Date(run.startedAt))}
                    </time>
                    <a href={`#/activity/${encodeURIComponent(run.id)}`}>{t("flows.viewActivity")}</a>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t("flows.noActivityYet")}</p>
            )}
          </section>
        </div>
      )}
      <PermissionDialog open={permissionOpen} onClose={() => setPermissionOpen(false)} />
      <ConfirmDialog open={confirm} flowId={flowId} onClose={() => setConfirm(false)} />
      {deleting && flow && (
        <Dialog
          title={t("flows.deleteName", { name: flow.summary.name })}
          confirmLabel={t("common.delete")}
          confirmVariant="danger"
          onCancel={() => setDeleting(false)}
          onConfirm={() => void remove()}
        >
          <p>{t("flows.deleteExplanation")}</p>
          {deleteError && <p role="alert">{deleteError}</p>}
        </Dialog>
      )}
    </Page>
  );
}
