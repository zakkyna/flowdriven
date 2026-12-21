import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "../../test/render";

test("TC-j21-14 schedule fields and answer choices", async () => {
  for (const state of ["new", "manual", "incomplete", "complete", "no-inputs"] as const) {
    renderApp("#/flows/example.fill-timesheet", {
      scenario: "story-v2",
      setup(client) {
        const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
        if (!flow) throw new Error("fixture missing");
        if (state === "new") flow.summary.state = "new";
        flow.summary.schedule = {
          type:
            state === "incomplete" || state === "complete" || state === "no-inputs" ? "weekdays" : "manual",
          ...(state === "incomplete" || state === "complete" || state === "no-inputs"
            ? { time: "17:00" }
            : {}),
          whenItsTime: "ask",
          needsAnswers: state !== "no-inputs",
          canUseLast: state === "complete",
        };
      },
    });
    const section = (await screen.findByRole("heading", { name: "Schedule" })).closest(
      "section",
    ) as HTMLElement;
    const when = within(section).getByLabelText("When") as HTMLSelectElement;
    if (state === "new") expect(when.closest("fieldset")?.disabled).toBe(true);
    if (state === "manual") {
      expect(within(section).queryByLabelText("When it's time")).toBeNull();
      fireEvent.change(when, { target: { value: "after" } });
      await waitFor(() =>
        expect(
          within(within(section).getByLabelText("After flow")).getAllByRole("option").length,
        ).toBeGreaterThan(0),
      );
      const options = within(within(section).getByLabelText("After flow")).getAllByRole("option");
      expect(options.some((option) => option.textContent === "Fill timesheet")).toBe(false);
      expect(options.some((option) => option.textContent === "Weekly supplier report")).toBe(true);
    }
    if (state === "incomplete" || state === "complete") {
      const timing = within(section).getByLabelText("When it's time");
      expect(within(timing).getByRole("option", { name: "Ask me in the chat" })).toBeTruthy();
      expect(
        (within(timing).getByRole("option", { name: "Use my last answers" }) as HTMLOptionElement).disabled,
      ).toBe(state === "incomplete");
      if (state === "incomplete")
        expect(within(section).getByText("Use my last answers works after the first run.")).toBeTruthy();
    }
    if (state === "no-inputs") expect(within(section).queryByLabelText("When it's time")).toBeNull();
    cleanup();
  }
});

test.each([false, true])("TC-j21-18 save a schedule with done run %s", async (done) => {
  const { client } = renderApp("#/flows/example.fill-timesheet", {
    scenario: "story-v2",
    setup(client) {
      client.state.runs = client.state.runs.filter((run) => run.flowId !== "example.fill-timesheet");
      if (done) {
        const completed = client.state.runs.find((run) => run.state === "done");
        if (!completed) throw new Error("completed fixture missing");
        client.state.runs.push({
          ...completed,
          id: "timesheet-done",
          flowId: "example.fill-timesheet",
          flowName: "Fill timesheet",
        });
      }
    },
  });
  const section = (await screen.findByRole("heading", { name: "Schedule" })).closest(
    "section",
  ) as HTMLElement;
  fireEvent.change(within(section).getByLabelText("When"), { target: { value: "weekdays" } });
  fireEvent.click(within(section).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(client.calls.filter((call) => call.operation === "flows.setSchedule")).toHaveLength(1),
  );
  expect(client.calls.filter((call) => call.operation === "flows.start")).toHaveLength(0);
  expect(within(section).queryByText(/runs it once now|This flow has not run yet/)).toBeNull();
  await waitFor(() =>
    expect(within(section).getByText(/^Next:/).textContent).not.toContain("Only when I start it"),
  );
  const flow = client.state.flows.find((item) => item.summary.id === "example.fill-timesheet");
  expect(client.calls.filter((call) => call.operation === "flows.setSchedule")).toEqual([
    {
      operation: "flows.setSchedule",
      input: {
        flowId: "example.fill-timesheet",
        hash: flow?.hash,
        schedule: { type: "weekdays", time: "08:00", whenItsTime: "ask" },
      },
    },
  ]);
});
