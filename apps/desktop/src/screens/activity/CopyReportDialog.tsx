import { type ReactElement, useRef, useState } from "react";
import { useLanguage } from "../../shell/language";
import { Dialog } from "../../ui/Dialog";
import { useToast } from "../../ui/Toast";

export function CopyReportDialog({ text, onClose }: { text: string; onClose: () => void }): ReactElement {
  const { t } = useLanguage();
  const toast = useToast();
  const ref = useRef<HTMLPreElement>(null);
  const [failed, setFailed] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast(t("rail.copied"));
    } catch {
      setFailed(true);
      const selection = window.getSelection();
      if (ref.current && selection) {
        const range = document.createRange();
        range.selectNodeContents(ref.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  }
  return (
    <Dialog
      title={t("activity.copyReport")}
      confirmLabel={t("rail.copy")}
      onConfirm={() => void copy()}
      onCancel={onClose}
    >
      <pre ref={ref} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {text}
      </pre>
      {failed && <p role="status">{t("rail.copyHint")}</p>}
    </Dialog>
  );
}
