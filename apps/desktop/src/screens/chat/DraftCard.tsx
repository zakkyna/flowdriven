import type { CardView, Effect, InputView, TouchView } from "@flowdriven/contracts";
import { type ReactElement, useId, useState } from "react";
import type { TranslationKey } from "../../i18n/t";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import { Badge, ToneIcon } from "../../ui/StatusBadge";
import { useToast } from "../../ui/Toast";
import styles from "./DraftCard.module.css";
import { scheduleWords } from "./scheduleWords";

const neverEffectOrder: readonly Effect[] = ["send", "post", "pay", "delete", "merge"];

function neverEffectLabel(effect: Effect, t: (key: TranslationKey) => string): string | undefined {
  switch (effect) {
    case "send":
      return t("chat.neverSend");
    case "post":
      return t("chat.neverPost");
    case "pay":
      return t("chat.neverPay");
    case "delete":
      return t("chat.neverDelete");
    case "merge":
      return t("chat.neverMerge");
    default:
      return undefined;
  }
}

function InputNeedItem({ input }: { input: InputView }): ReactElement {
  const { t } = useLanguage();
  let detail: string;
  if (input.default) {
    const defaultValue =
      input.default.kind === "today"
        ? t("schedule.today")
        : input.default.kind === "now"
          ? t("schedule.nextFreeTime")
          : input.default.value;
    detail = t("flows.default", { value: defaultValue });
  } else if (input.remembered !== undefined) {
    detail = `${t("flows.rememberedAnswer")} ${input.remembered}`;
  } else if (input.required) {
    detail = t("flows.requiredInput");
  } else {
    detail = t("flows.optional");
  }
  return (
    <li className={styles.listItem}>
      <SafeText text={`${input.label}: ${detail}`} links="text" />
    </li>
  );
}

function renderNeverSentence(touch: TouchView, t: (key: TranslationKey) => string): string {
  if (touch.sentence.trim().length > 0) return touch.sentence;
  return neverEffectLabel(touch.effect, t) ?? touch.id;
}

export function TouchList({
  heading,
  touches,
  icon,
  tone,
  isNew,
  checkedSteps = [],
}: {
  heading: TranslationKey;
  touches: readonly TouchView[];
  icon: "check" | "hand" | "stop";
  tone: "ok" | "wait" | "bad";
  isNew?: (touch: TouchView) => boolean;
  checkedSteps?: readonly { title: string; checkedByYou?: boolean }[];
}): ReactElement {
  const { t } = useLanguage();
  const seenChecked = new Map<string, number>();
  return (
    <section className={styles.section}>
      <h4 className={styles.sectionHeading}>
        <ToneIcon icon={icon} tone={tone} size={14} />
        <span>{t(heading)}</span>
      </h4>
      {touches.length || checkedSteps.some((step) => step.checkedByYou) ? (
        <ul className={styles.list}>
          {checkedSteps.map((step) => {
            if (!step.checkedByYou) return null;
            const count = (seenChecked.get(step.title) ?? 0) + 1;
            seenChecked.set(step.title, count);
            return (
              <li key={`${step.title}#${count}`} className={styles.listItem}>
                <SafeText text={t("chat.youCheckResult", { step: step.title })} links="text" />
              </li>
            );
          })}
          {touches.map((touch) => {
            const sentence = renderNeverSentence(touch, t);
            const path = touch.place?.kind === "folder" ? touch.place.value : undefined;
            const text = path && !sentence.includes(path) ? `${sentence} ${path}` : sentence;
            return (
              <li key={touch.id} className={styles.listItem}>
                <SafeText text={text} links="text" />
                {isNew?.(touch) && <span>{t("status.new")}</span>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={styles.emptyLine}>{t("chat.nothing")}</p>
      )}
    </section>
  );
}

/**
 * Renders a `draft` card in the chat thread.
 */
export function DraftCard({
  card,
  chatId,
  messageId,
}: {
  card: Extract<CardView, { type: "draft" }>;
  chatId: string;
  messageId: string;
}): ReactElement {
  const { draft } = card;
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const baseId = useId();
  const [acting, setActing] = useState(false);

  const isSaved = card.state === "answered" && card.answer?.action === "save_flow";
  const isReplaced = draft.state === "replaced" || card.state === "replaced";
  const canAct = card.state === "open" && draft.state === "drafted" && !acting;

  const act = async (cardAction: "save_flow" | "change_draft") => {
    if (!canAct) return;
    setActing(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: cardAction });
      if (!result.ok) {
        toast(result.error.message);
      }
    } finally {
      setActing(false);
    }
  };

  const explicitNever = draft.lists.never.filter((touch) => touch.sentence.trim().length > 0);
  const effectNever = [...draft.lists.never]
    .filter((touch) => touch.sentence.trim().length === 0)
    .sort((a, b) => {
      const indexA = neverEffectOrder.indexOf(a.effect);
      const indexB = neverEffectOrder.indexOf(b.effect);
      return (indexA === -1 ? 99 : indexA) - (indexB === -1 ? 99 : indexB);
    });
  const orderedNever = [...explicitNever, ...effectNever];

  const headingIds = {
    does: `${baseId}-does`,
    needs: `${baseId}-needs`,
  };
  const seenSteps = new Map<string, number>();
  const seenAssumptions = new Map<string, number>();

  return (
    <article className={styles.card} title={draft.state === "saved" ? t("chat.draftSaved") : undefined}>
      <div className={styles.header}>
        <h3 className={styles.title}>
          <SafeText text={draft.name} links="text" />
        </h3>
        {isSaved && (
          <Badge tone="ok" icon="check">
            {t("flows.saveFlow")}
          </Badge>
        )}
        {isReplaced && (
          <Badge tone="neutral" icon="undo">
            {t("chat.draftReplacedStatus")}
          </Badge>
        )}
      </div>

      {draft.madeFromSkill && (
        <div className={styles.origin}>
          <SafeText text={t("chat.skillSource", { name: draft.madeFromSkill.name })} links="text" />
        </div>
      )}

      {draft.outside && (
        <div className={styles.outsideNotice} data-outside-tag="true">
          <Badge tone="wait" icon="alert">
            {t("text.outsideTag")}
          </Badge>
        </div>
      )}

      <section className={styles.section} aria-labelledby={headingIds.does}>
        <h4 id={headingIds.does} className={styles.sectionHeading}>
          {t("common.whatItDoes")}
        </h4>
        <ol className={styles.steps}>
          {draft.steps.map((step) => {
            const count = (seenSteps.get(step.title) ?? 0) + 1;
            seenSteps.set(step.title, count);
            return (
              <li key={`${step.title}#${count}`} className={styles.listItem}>
                <SafeText text={step.title} links="text" />
              </li>
            );
          })}
        </ol>
      </section>

      <section className={styles.section} aria-labelledby={headingIds.needs}>
        <h4 id={headingIds.needs} className={styles.sectionHeading}>
          {t("common.whatItNeeds")}
        </h4>
        {draft.inputs.length > 0 ? (
          <ul className={styles.list}>
            {draft.inputs.map((input) => (
              <InputNeedItem key={input.id} input={input} />
            ))}
          </ul>
        ) : (
          <p className={styles.emptyLine}>{t("common.noRestrictions")}</p>
        )}
      </section>

      <div className={styles.metaRow}>
        <Icon name={draft.result === "chat" ? "mark" : "post"} size={14} />
        <span>{draft.result === "chat" ? t("common.resultChat") : t("common.resultReport")}</span>
      </div>
      <div className={styles.metaRow}>
        <Icon name="clock" size={14} />
        <SafeText
          text={t("chat.runsSchedule", { schedule: scheduleWords(draft.schedule, language) })}
          links="text"
        />
      </div>

      {draft.assumptions.length > 0 && (
        <ul className={styles.list}>
          {draft.assumptions.map((assumption) => {
            const count = (seenAssumptions.get(assumption) ?? 0) + 1;
            seenAssumptions.set(assumption, count);
            return (
              <li key={`${assumption}#${count}`} className={styles.listItem}>
                <SafeText text={assumption} links="text" />
              </li>
            );
          })}
        </ul>
      )}

      <TouchList heading="common.doesOnItsOwn" touches={draft.lists.onItsOwn} icon="check" tone="ok" />
      <TouchList
        heading="common.asksYouFirst"
        touches={draft.lists.asksFirst}
        checkedSteps={draft.steps}
        icon="hand"
        tone="wait"
      />
      <TouchList heading="common.neverDoes" touches={orderedNever} icon="stop" tone="bad" />

      {card.state === "answered" && card.answer?.action === "change_draft" && (
        <Badge tone="ok" icon="check">
          {t("chat.changeSomething")}
        </Badge>
      )}
      {card.state === "open" && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={!canAct} onClick={() => void act("save_flow")}>
            {t("flows.saveFlow")}
          </Button>
          <Button variant="secondary" disabled={!canAct} onClick={() => void act("change_draft")}>
            {t("chat.changeSomething")}
          </Button>
        </div>
      )}
    </article>
  );
}
