import type { TouchView } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { useLanguage } from "../shell/language";
import { SafeText } from "../text/SafeText";
import styles from "./TouchLine.module.css";

export function TouchLine({ touch, sentence }: { touch: TouchView; sentence?: string }): ReactElement {
  const { t } = useLanguage();
  const kinds = {
    read: t("touchEffect.read"),
    local_write: t("touchEffect.local_write"),
    run_command: t("touchEffect.run_command"),
    change: t("touchEffect.change"),
    send: t("touchEffect.send"),
    post: t("touchEffect.post"),
    pay: t("touchEffect.pay"),
    delete: t("touchEffect.delete"),
    merge: t("touchEffect.merge"),
  };
  return (
    <span className={styles.line}>
      <strong className={styles.kind}>
        <SafeText text={kinds[touch.effect]} links="text" />
      </strong>{" "}
      <SafeText text={sentence ?? (touch.sentence || touch.id)} links="text" />
      {touch.place && (
        <span className={styles.place}>
          <SafeText text={touch.place.value} links="text" />
        </span>
      )}
    </span>
  );
}
