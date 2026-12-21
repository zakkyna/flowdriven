import type { CardView, FieldProblem } from "@flowdriven/contracts";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { TranslationKey } from "../../i18n/t";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/icons";
import { useToast } from "../../ui/Toast";
import { PermissionDialog } from "../settings/PermissionDialog";
import styles from "./Form.module.css";
import { problemLine } from "./inputsAsk";
import { valueWords } from "./values";

type FormCard = Extract<CardView, { type: "form" }>;
type FormField = FormCard["fields"][number];

function initialFieldValue(field: FormField): string {
  const raw = field.value ?? "";
  if (field.type === "choice" && raw && field.choices) {
    if (field.choices.some((choice) => choice.key === raw)) return raw;
    const byLabel = field.choices.find((choice) => choice.label === raw);
    if (byLabel) return byLabel.key;
  }
  return raw;
}

export function Form({
  card,
  chatId,
  messageId,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  now = Date.now,
}: {
  card: FormCard;
  chatId: string;
  messageId: string;
  zone?: string;
  now?: () => number;
}): ReactElement {
  const { language, t } = useLanguage();
  const action = useRunnerAction();
  const toast = useToast();
  const id = useId();
  const controls = useRef<Record<string, HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null>>(
    {},
  );
  const [values, setValues] = useState(() =>
    Object.fromEntries(card.fields.map((f) => [f.inputId, initialFieldValue(f)])),
  );
  const [edited, setEdited] = useState<string[]>([]);
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [permissionOff, setPermissionOff] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const open = card.state === "open";
  const initialFocus = useRef(
    open ? card.fields.find((f) => f.required && !initialFieldValue(f).trim())?.inputId : undefined,
  );
  const focusProblem = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (initialFocus.current) controls.current[initialFocus.current]?.focus();
  }, []);

  useEffect(() => {
    if (busy || !focusProblem.current) return;
    if (problems.length > 0) controls.current[focusProblem.current]?.focus();
    focusProblem.current = undefined;
  }, [busy, problems]);

  const showProblems = (items: FieldProblem[]) => {
    const first = card.fields.find((f) => items.some((p) => p.inputId === f.inputId));
    focusProblem.current = first?.inputId;
    setProblems(items);
  };

  const submit = async () => {
    if (busy || !open) return;
    const missing: FieldProblem[] = card.fields
      .filter((f) => f.required && !values[f.inputId]?.trim())
      .map((f) => ({ inputId: f.inputId, problem: "empty" }));
    if (missing.length) {
      showProblems(missing);
      return;
    }
    setBusy(true);
    try {
      const result = await action("chats.act", {
        chatId,
        messageId,
        action: "submit_form",
        values: { fields: values },
      });
      if (result.ok) {
        setPermissionOff(false);
        if (result.data.fields?.length) showProblems(result.data.fields);
        else setProblems([]);
      } else if (result.error.reason === "permission_off") {
        setPermissionOff(true);
      } else {
        toast(result.error.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (busy || !open) return;
    setBusy(true);
    try {
      const result = await action("chats.act", { chatId, messageId, action: "cancel_question" });
      if (!result.ok) toast(result.error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={styles.card}>
      <h3>{card.name}</h3>
      <p className={styles.instructions}>{t("chat.formInstructions")}</p>
      <fieldset disabled={!open || busy}>
        {card.fields.map((field, index) => {
          const fieldId = `${id}-${index}`;
          const problem = problems.find((p) => p.inputId === field.inputId);
          const line = problem && problemLine({ ...field, ...problem });
          const value = values[field.inputId] ?? "";
          const shownWords = (raw: string) => {
            if (field.type === "date") return valueWords({ type: "date", value: raw }, language, zone, now());
            const duration = field.type === "duration" && /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(raw);
            if (!duration || !(duration[1] || duration[2])) return undefined;
            const minutes = Number(duration[1] ?? 0) * 60 + Number(duration[2] ?? 0);
            return valueWords({ type: "duration", value: minutes }, language, zone, now());
          };
          const formatted = shownWords(value);
          const initial = initialFieldValue(field);
          // The same value typed again, as it was sent or as it was shown, is still the outside one.
          const showOutside =
            field.outside === true && (value === initial || (value !== "" && value === shownWords(initial)));
          const shownValue = !edited.includes(field.inputId) ? (formatted ?? value) : value;
          const common = {
            disabled: !open || busy,
            id: fieldId,
            value: shownValue,
            "aria-invalid": problem ? true : undefined,
            "aria-describedby":
              [problem ? `${fieldId}-error` : undefined, showOutside ? `${fieldId}-outside` : undefined]
                .filter(Boolean)
                .join(" ") || undefined,
            placeholder: field.example ? t("inputs.formExample", { example: field.example }) : undefined,
            onChange: (
              event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
            ) => {
              setEdited((old) => (old.includes(field.inputId) ? old : [...old, field.inputId]));
              setValues((old) => ({ ...old, [field.inputId]: event.target.value }));
            },
          };
          return (
            <div className={styles.field} key={field.inputId}>
              <label htmlFor={fieldId}>
                {field.required ? field.label : t("chat.optionalLabel", { label: field.label })}
              </label>
              {field.type === "choice" ? (
                <select
                  {...common}
                  ref={(el) => {
                    controls.current[field.inputId] = el;
                  }}
                >
                  <option value="">{t("chat.choose")}</option>
                  {field.choices?.map((choice) => (
                    <option key={choice.key} value={choice.key}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              ) : field.type === "longtext" ? (
                <textarea
                  rows={3}
                  {...common}
                  ref={(el) => {
                    controls.current[field.inputId] = el;
                  }}
                />
              ) : (
                <input
                  {...common}
                  type="text"
                  ref={(el) => {
                    controls.current[field.inputId] = el;
                  }}
                />
              )}
              {line && (
                <p className={styles.error} id={`${fieldId}-error`}>
                  <Icon name="alert" />
                  {t(line.key as TranslationKey, line.params)}
                </p>
              )}
              {showOutside && (
                <p className={styles.note} id={`${fieldId}-outside`}>
                  {t("chat.formOutside")}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>
      {permissionOff && (
        <div role="alert" className={styles.notice}>
          <span>{t("chat.permissionOff")}</span>
          <Button onClick={() => setPermissionOpen(true)}>{t("chat.turnOnPermission")}</Button>
        </div>
      )}
      {open && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={busy} onClick={() => void submit()}>
            {t("chat.start")}
          </Button>
          <Button disabled={busy} onClick={() => void cancel()}>
            {t("common.cancel")}
          </Button>
        </div>
      )}
      <PermissionDialog
        open={permissionOpen}
        onClose={() => setPermissionOpen(false)}
        onGranted={() => setPermissionOff(false)}
      />
    </article>
  );
}
