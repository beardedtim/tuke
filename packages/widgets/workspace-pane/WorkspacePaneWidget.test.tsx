import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  useWorkspacePane,
  useWorkspacePaneActions,
  type WorkspacePaneActions,
  WorkspacePaneActionsContext,
  WorkspacePaneContext,
  type WorkspacePaneContract,
  WorkspacePaneWidget,
} from "./WorkspacePaneWidget";

describe("WorkspacePaneWidget", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useWorkspacePane())).rejects.toThrow(
      "useWorkspacePane must be used inside a <WorkspacePaneContext> provider",
    );
    await expect(renderHook(() => useWorkspacePaneActions())).rejects.toThrow(
      "useWorkspacePaneActions must be used inside a <WorkspacePaneActionsContext> provider",
    );
  });

  it("renders empty state, switches note tabs, edits note via TipTap, closes workspace, and passes axe", async () => {
    const selectedNotes: string[] = [];
    const titleEdits: Array<[string, string]> = [];
    const bodyEdits: Array<[string, string]> = [];
    let created = 0;
    let closed = 0;

    const actions: WorkspacePaneActions = {
      selectNote: (id) => selectedNotes.push(id),
      createNote: () => {
        created++;
      },
      updateNoteTitle: (id, title) => titleEdits.push([id, title]),
      updateNoteContent: (id, html) => bodyEdits.push([id, html]),
      closeWorkspace: () => {
        closed++;
      },
    };

    const emptyState: WorkspacePaneContract = {
      notes: [],
      activeNoteId: null,
      saveState: "saved",
    };

    const screen = await render(
      <TukeStyleProvider>
        <WorkspacePaneContext value={emptyState}>
          <WorkspacePaneActionsContext value={actions}>
            <WorkspacePaneWidget />
          </WorkspacePaneActionsContext>
        </WorkspacePaneContext>
      </TukeStyleProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(created).toBe(1);

    const multiNoteState: WorkspacePaneContract = {
      activeNoteId: "n1",
      saveState: "saved",
      notes: [
        {
          id: "n1",
          title: "Matthew 5 Notes",
          contentHtml: "<p>Salt of the earth.</p>",
        },
        {
          id: "n2",
          title: "Hospitality Practice",
          contentHtml: "<p>Wednesday dinner.</p>",
        },
      ],
    };

    const wrap = (state: WorkspacePaneContract) => (
      <TukeStyleProvider>
        <WorkspacePaneContext value={state}>
          <WorkspacePaneActionsContext value={actions}>
            <WorkspacePaneWidget />
          </WorkspacePaneActionsContext>
        </WorkspacePaneContext>
      </TukeStyleProvider>
    );

    await screen.rerender(wrap(multiNoteState));

    await expect.element(screen.getByText("Salt of the earth.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Matthew 5 Notes" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Hospitality Practice" }))
      .toHaveAttribute("aria-pressed", "false");

    for (const [saveState, expectedText] of [
      ["saving", "Saving..."],
      ["unsaved", "Editing..."],
      ["error", "Save failed"],
    ] as const) {
      await screen.rerender(
        wrap({
          ...multiNoteState,
          activeNoteId: "unknown-fallback",
          saveState,
          notes: multiNoteState.notes.slice(0, 1),
        }),
      );
      await expect.element(screen.getByText(expectedText)).toBeVisible();
      expect(
        screen.container.querySelectorAll(
          'button[aria-pressed][class*="chakra-button"]:not([aria-label])',
        ).length,
      ).toBe(0);
    }

    await screen.rerender(
      wrap({
        ...multiNoteState,
        activeNoteId: "n2",
      }),
    );
    await expect.element(screen.getByText("Wednesday dinner.")).toBeVisible();

    await screen.rerender(wrap(multiNoteState));

    await userEvent.click(
      screen.getByRole("button", { name: "Hospitality Practice" }),
    );
    expect(selectedNotes).toEqual(["n2"]);

    const noteTitle = screen.getByRole("textbox", { name: "Note title" });
    await userEvent.clear(noteTitle);
    await userEvent.type(noteTitle, "Updated Matthew 5");
    expect(titleEdits.length).toBeGreaterThan(0);

    const noteBody = screen.getByRole("textbox", { name: "Note body" });
    await userEvent.click(noteBody);
    await userEvent.type(noteBody, " Extra line.");
    expect(bodyEdits.length).toBeGreaterThan(0);

    await userEvent.click(
      screen.getByRole("button", { name: "Close workspace" }),
    );
    expect(closed).toBe(1);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
