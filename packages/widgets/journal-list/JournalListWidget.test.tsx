import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type JournalListActions,
  JournalListActionsContext,
  JournalListContext,
  type JournalListContract,
  JournalListWidget,
  useJournalList,
  useJournalListActions,
} from "./JournalListWidget";

describe("JournalListWidget", () => {
  it("throws descriptive errors when rendered outside JournalListContext or JournalListActionsContext", async () => {
    await expect(renderHook(() => useJournalList())).rejects.toThrow(
      "useJournalList must be used inside a <JournalListContext> provider",
    );
    await expect(renderHook(() => useJournalListActions())).rejects.toThrow(
      "useJournalListActions must be used inside a <JournalListActionsContext> provider",
    );
  });

  it("renders loading and empty states cleanly", async () => {
    const actions: JournalListActions = {
      selectJournal: () => {},
      createJournal: () => {},
    };
    const loadingState: JournalListContract = {
      items: [],
      activeJournalId: null,
      isLoading: true,
      isCreating: false,
    };

    const wrap = (state: JournalListContract) => (
      <TukeStyleProvider>
        <JournalListContext value={state}>
          <JournalListActionsContext value={actions}>
            <JournalListWidget />
          </JournalListActionsContext>
        </JournalListContext>
      </TukeStyleProvider>
    );

    const screen = await render(wrap(loadingState));
    await expect.element(screen.getByText("Loading journals...")).toBeVisible();

    await screen.rerender(wrap({ ...loadingState, isLoading: false }));
    await expect
      .element(
        screen.getByText("No journals yet. Create your first journal above."),
      )
      .toBeVisible();

    await screen.rerender(
      wrap({
        items: [
          {
            id: "jrn-1",
            title: "Blank Entry",
            subtitle: null,
            preview: "",
            updatedLabel: "Just now",
          },
        ],
        activeJournalId: "jrn-1",
        isLoading: true,
        isCreating: true,
      }),
    );
    await expect.element(screen.getByText("Blank Entry")).toBeVisible();
    await expect.element(screen.getByText("No entries yet.")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Loading journals...");
    await expect
      .element(screen.getByRole("button", { name: "New journal" }))
      .toBeDisabled();
  });

  it("renders journal items with optional subtitle, marks active item, triggers create/select actions, and passes axe", async () => {
    const selected: string[] = [];
    let createdCount = 0;

    const state: JournalListContract = {
      activeJournalId: "jrn-1",
      isLoading: false,
      isCreating: false,
      items: [
        {
          id: "jrn-1",
          title: "Rule of Life & Daily Examen",
          subtitle: "Winter rhythm of prayer, work, and hospitality",
          preview: "Begin before screens with Psalm 23.",
          updatedLabel: "2m ago",
        },
        {
          id: "jrn-2",
          title: "Matthew 5 Kingdom Practices",
          subtitle: null,
          preview: "Faithfulness in hidden tasks.",
          updatedLabel: "Yesterday",
        },
      ],
    };

    const actions: JournalListActions = {
      selectJournal: (id) => selected.push(id),
      createJournal: () => {
        createdCount += 1;
      },
    };

    const screen = await render(
      <TukeStyleProvider>
        <JournalListContext value={state}>
          <JournalListActionsContext value={actions}>
            <JournalListWidget />
          </JournalListActionsContext>
        </JournalListContext>
      </TukeStyleProvider>,
    );

    await expect
      .element(
        screen.getByText("Winter rhythm of prayer, work, and hospitality"),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("Faithfulness in hidden tasks."))
      .toBeVisible();

    expect(
      screen
        .getByRole("button", { name: /Rule of Life & Daily Examen/u })
        .element()
        .getAttribute("aria-current"),
    ).toBe("true");
    const secondItem = screen.getByRole("button", {
      name: /Matthew 5 Kingdom Practices/u,
    });
    expect(secondItem.element().getAttribute("aria-current")).toBeNull();

    await userEvent.click(secondItem);
    await userEvent.click(screen.getByRole("button", { name: "New journal" }));
    expect(selected).toEqual(["jrn-2"]);
    expect(createdCount).toBe(1);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
