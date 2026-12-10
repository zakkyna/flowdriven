import type { Payload, Place } from "@flowdriven/contracts";
import type { ReactElement } from "react";
import { useLanguage } from "../../shell/language";
import { SafeText } from "../../text/SafeText";
import { formatUsd } from "../../ui/format";
import styles from "./DecisionCard.module.css";

function formatPlaceDisplay(place: Place): { raw: string; ascii?: string } {
  const raw = place.value;
  try {
    const parsed = new URL(raw);
    if (parsed.hostname.includes("xn--") && parsed.href !== raw) {
      return { raw, ascii: parsed.href };
    }
  } catch {
    /* Non-URL places render as a single string. */
  }
  return { raw };
}

function PayloadField({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      <SafeText text={value} links="text" />
    </div>
  );
}

/**
 * Renders a held approval payload in full with SafeText (non-clickable links and visible hidden characters).
 */
export function HeldPayload({
  payload,
  outside = false,
  place,
}: {
  payload: Payload;
  outside?: boolean;
  place?: Place;
}): ReactElement | null {
  const { t } = useLanguage();
  const placeInfo = place ? formatPlaceDisplay(place) : undefined;
  const hasPlaceAscii = Boolean(placeInfo?.ascii);

  if (payload.kind === "choice" && !payload.question && !outside && !hasPlaceAscii) {
    return null;
  }

  return (
    <div className={styles.payload}>
      {outside && (
        <div className={styles.outsideBanner} data-outside-tag="true">
          {t("text.outsideTag")}
        </div>
      )}
      {placeInfo && !placeInfo.ascii && (place?.kind === "site" || place?.kind === "address") && (
        <SafeText text={placeInfo.raw} links="text" />
      )}
      {placeInfo?.ascii && (
        <div className={styles.field}>
          <SafeText text={placeInfo.raw} links="text" />
          <SafeText text={placeInfo.ascii} links="text" />
        </div>
      )}
      {payload.kind === "email" && (
        <>
          <PayloadField label={t("activity.to")} value={payload.to.join(", ")} />
          {payload.cc && payload.cc.length > 0 && (
            <PayloadField label={t("decision.cc")} value={payload.cc.join(", ")} />
          )}
          {payload.bcc && payload.bcc.length > 0 && (
            <PayloadField label={t("decision.bcc")} value={payload.bcc.join(", ")} />
          )}
          <PayloadField label={t("activity.subject")} value={payload.subject} />
          {payload.attachments && payload.attachments.length > 0 && (
            <PayloadField label={t("decision.attachments")} value={payload.attachments.join(", ")} />
          )}
          <SafeText text={payload.body} links="text" />
        </>
      )}
      {payload.kind === "post" && (
        <>
          <PayloadField label={t("decision.platform")} value={payload.platform} />
          <SafeText text={payload.text} links="text" />
          {payload.media.length > 0 && (
            <PayloadField label={t("decision.media")} value={payload.media.join(", ")} />
          )}
        </>
      )}
      {payload.kind === "diff" &&
        payload.files.map((file) => (
          <div className={styles.diffFile} key={file.path}>
            <SafeText text={file.path} links="text" className={styles.fieldLabel} />
            <SafeText text={file.patch} links="text" className={styles.diffPatch} />
          </div>
        ))}
      {payload.kind === "amount" && (
        <>
          <p className={styles.amountValue}>{formatUsd(payload.amountUsd)}</p>
          <SafeText text={payload.description} links="text" />
        </>
      )}
      {payload.kind === "text" && <SafeText text={payload.text} links="text" />}
      {payload.kind === "choice" && payload.question && <SafeText text={payload.question} links="text" />}
    </div>
  );
}
