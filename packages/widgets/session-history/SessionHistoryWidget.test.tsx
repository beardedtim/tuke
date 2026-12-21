import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type SessionHistoryActions,
  SessionHistoryActionsContext,
  SessionHistoryContext,
  type SessionHistoryContract,
  SessionHistoryWidget,
  useSessionHistory,
  useSessionHistoryActions,
} from "./SessionHistoryWidget";

describe("SessionHistoryWidget", () => {
  it("throws descriptive errors when rendered outside SessionHistoryContext or SessionHistoryActionsContext", async () => {
    await expect(renderHook(() => useSessionHistory())).rejects.toThrow(
      "useSessionHistory must be used inside a <SessionHistoryContext> provider",
    );
    await expect(renderHook(() => useSessionHistoryActions())).rejects.toThrow(
      "useSessionHistoryActions must be used inside a <SessionHistoryActionsContext> provider",
    );
  });

  it("renders loading and empty states cleanly", async () => {
    const actions: SessionHistoryActions = {
      selectSession: () => {},
      createSession: () => {},
    };
    const loadingState: SessionHistoryContract = {
      items: [],
      activeSessionId: null,
      isLoading: true,
      isCreating: false,
    };

    const wrapHistory = (state: SessionHistoryContract) => (
      <TukeStyleProvider>
        <SessionHistoryContext value={state}>
          <SessionHistoryActionsContext value={actions}>
            <SessionHistoryWidget />
          </SessionHistoryActionsContext>
        </SessionHistoryContext>
      </TukeStyleProvider>
    );

    const screen = await render(wrapHistory(loadingState));

    await expect.element(screen.getByText("Loading sessions...")).toBeVisible();

    await screen.rerender(wrapHistory({ ...loadingState, isLoading: false }));

    await expect
      .element(screen.getByText("No sessions yet. Start a new session above."))
      .toBeVisible();

    await screen.rerender(
      wrapHistory({
        items: [
          {
            id: "ses-existing",
            title: "Existing Session",
            preview: "Preview",
            lastUsedLabel: "1m ago",
            noteCount: 0,
          },
        ],
        activeSessionId: "ses-existing",
        isLoading: true,
        isCreating: false,
      }),
    );
    await expect.element(screen.getByText("Existing Session")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Loading sessions...");
  });

  it("renders reverse-chronological items, marks active session, triggers create/select actions, and passes axe", async () => {
    const selected: string[] = [];
    let createdCount = 0;

    const state: SessionHistoryContract = {
      activeSessionId: "ses-1",
      isLoading: false,
      isCreating: false,
      items: [
        {
          id: "ses-1",
          title: "Sermon on the Mount",
          preview: "Salt and light notes",
          lastUsedLabel: "2m ago",
          noteCount: 2,
        },
        {
          id: "ses-2",
          title: "John 15 Reflection",
          preview: "Remain in the vine",
          lastUsedLabel: "Yesterday",
          noteCount: 1,
        },
        {
          id: "ses-3",
          title: "Quiet Prayer",
          preview: "No notes attached",
          lastUsedLabel: "3d ago",
          noteCount: 0,
        },
      ],
    };

    const actions: SessionHistoryActions = {
      selectSession: (id) => selected.push(id),
      createSession: () => {
        createdCount++;
      },
    };

    const screen = await render(
      <TukeStyleProvider>
        <SessionHistoryContext value={state}>
          <SessionHistoryActionsContext value={actions}>
            <SessionHistoryWidget />
          </SessionHistoryActionsContext>
        </SessionHistoryContext>
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("2 notes")).toBeVisible();
    await expect.element(screen.getByText("1 note")).toBeVisible();
    expect(screen.container.textContent).not.toContain("0 notes");

    const activeBtn = screen.getByRole("button", {
      name: /Sermon on the Mount/u,
    });
    const inactiveBtn = screen.getByRole("button", {
      name: /John 15 Reflection/u,
    });
    await expect.element(activeBtn).toHaveAttribute("aria-current", "true");
    expect(inactiveBtn.element().getAttribute("aria-current")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(createdCount).toBe(1);

    await userEvent.click(
      screen.getByRole("button", { name: /John 15 Reflection/u }),
    );
    expect(selected).toEqual(["ses-2"]);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
