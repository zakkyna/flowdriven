import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { t } from "../../i18n/t";
import { renderAppBoth } from "../../test/render";

test("TC-j20-05 empty chat offers starters from flows in both languages", async () => {
  await renderAppBoth(
    "#/chat/c-empty",
    { scenario: "story-v2", permission: "on" },
    async ({ client, language }) => {
      expect(await screen.findByText(t("chat.emptyTitle", {}, language))).toBeTruthy();
      expect(screen.getByText(t("chat.emptyDescription", {}, language))).toBeTruthy();
      expect(screen.getByRole("textbox")).toBeTruthy();
      expect(
        await screen.findByRole("button", {
          name: `Claude Code · Sonnet 5.5, ${t("agentState.ready", {}, language)}`,
        }),
      ).toBeTruthy();
      const chainLabel = t(
        "chat.runFlowThen",
        { flow: "Build APK and upload it", next: "fill my timesheet" },
        language,
      );
      expect(screen.getByRole("button", { name: chainLabel })).toBeTruthy();
      expect(
        screen.getByRole("button", { name: t("chat.runFlow", { flow: "Weekly supplier report" }, language) }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: t("common.makeNewFlow", {}, language) })).toBeTruthy();
      expect(screen.getByRole("button", { name: t("chat.needsMe", {}, language) })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: chainLabel }));
      await waitFor(() =>
        expect(client.calls.filter((call) => call.operation === "chats.send")).toEqual([
          { operation: "chats.send", input: { chatId: "c-empty", starter: 0 } },
        ]),
      );
    },
  );
  await renderAppBoth("#/chat", { scenario: "empty", permission: "on" }, async ({ language }) => {
    expect(await screen.findByText(t("chat.emptyTitle", {}, language))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("common.makeNewFlow", {}, language) })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("chat.needsMe", {}, language) })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(Run|Jalankan) / })).toBeNull();
  });
});
