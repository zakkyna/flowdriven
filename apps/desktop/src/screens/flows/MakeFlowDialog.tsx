import { type ReactElement, useState } from "react";
import { useRoute } from "../../nav/route";
import { useRunnerAction } from "../../runner/runner-context";
import { useLanguage } from "../../shell/language";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { useToast } from "../../ui/Toast";

export function MakeFlowDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): ReactElement | null {
  const { t } = useLanguage();
  const action = useRunnerAction();
  const [, navigate] = useRoute();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  const make = async () => {
    if (busy) return;
    setBusy(true);
    const result = await action("chats.create", { subject: { kind: "make" } });
    setBusy(false);
    if (!result.ok) {
      toast(result.error.message);
      return;
    }
    onClose();
    navigate({ screen: "chat", chatId: result.data.chatId });
  };
  return (
    <Dialog
      title={t("common.makeNewFlow")}
      confirmLabel={t("flows.describeItInChat")}
      confirmDisabled={busy}
      onConfirm={() => void make()}
      onCancel={onClose}
    >
      <p>{t("flows.chooseHowToStart")}</p>
      <Button
        disabled={busy}
        onClick={() => {
          onClose();
          navigate({ screen: "skills" });
        }}
      >
        {t("flows.fromASkill")}
      </Button>
    </Dialog>
  );
}
