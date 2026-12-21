import type { ReactElement } from "react";
import { useLanguage } from "../shell/language";
import { Button } from "./Button";
import { Page } from "./Page";
export function ScreenState({
  screen,
  title,
  description,
  loading,
  error,
  reload,
}: {
  screen: string;
  title: string;
  description?: string;
  loading: boolean;
  error: { message: string } | undefined;
  reload: () => void;
}): ReactElement {
  const { t } = useLanguage();
  return (
    <Page screen={screen} ready={false} title={title} description={description}>
      {loading ? (
        <p role="status">Loading</p>
      ) : (
        <>
          <p role="alert">{error?.message}</p>
          <Button variant="quiet" onClick={reload}>
            {t("welcome.tryAgain")}
          </Button>
        </>
      )}
    </Page>
  );
}
