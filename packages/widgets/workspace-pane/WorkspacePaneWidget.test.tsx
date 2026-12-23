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

  it("renders empty state, mixed note + document tabs, edits notes, quotes passages, closes tabs, and passes axe", async () => {
    const selectedItems: string[] = [];
    const closedItems: string[] = [];
    const titleEdits: Array<[string, string]> = [];
    const bodyEdits: Array<[string, string]> = [];
    const quotes: Array<[string, string, string]> = [];
    const translations: Array<[string, string]> = [];
    const navCalls: string[] = [];
    let created = 0;
    let closed = 0;

    const actions: WorkspacePaneActions = {
      selectItem: (id) => selectedItems.push(id),
      closeItem: (id) => closedItems.push(id),
      createNote: () => {
        created++;
      },
      updateNoteTitle: (id, title) => titleEdits.push([id, title]),
      updateNoteContent: (id, html) => bodyEdits.push([id, html]),
      quoteIntoNote: (itemId, quote) =>
        quotes.push([itemId, quote.label, quote.text]),
      selectDocumentTranslation: (itemId, tr) =>
        translations.push([itemId, tr]),
      navigateDocumentPrev: (itemId) => navCalls.push(`prev:${itemId}`),
      navigateDocumentNext: (itemId) => navCalls.push(`next:${itemId}`),
      selectDocumentReference: (itemId, ref) =>
        navCalls.push(`ref:${itemId}:${ref}`),
      closeWorkspace: () => {
        closed++;
      },
    };

    const emptyState: WorkspacePaneContract = {
      items: [],
      activeItemId: null,
      saveState: "saved",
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

    const screen = await render(wrap(emptyState));

    await userEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(created).toBe(1);

    const mixedState: WorkspacePaneContract = {
      activeItemId: "n1",
      saveState: "saved",
      items: [
        {
          kind: "note",
          id: "n1",
          title: "Matthew 5 Notes",
          contentHtml: "<p>Salt of the earth.</p>",
        },
        {
          kind: "document",
          id: "d1",
          title: "Psalm 23",
          eyebrow: "Scripture",
          subtitle: "WEB",
          blocks: [
            {
              kind: "paragraph",
              label: "1",
              text: "The LORD is my shepherd: I shall lack nothing.",
            },
          ],
          translations: [
            { key: "WEB", label: "WEB" },
            { key: "KJV", label: "KJV" },
          ],
          activeTranslation: "WEB",
          prevLabel: "Psalm 22",
          nextLabel: "Psalm 24",
          crossReferences: [{ key: "John.10.11", label: "John 10:11" }],
        },
      ],
    };

    await screen.rerender(wrap(mixedState));

    await expect.element(screen.getByText("Salt of the earth.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Matthew 5 Notes" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Psalm 23" }))
      .toHaveAttribute("aria-pressed", "false");

    for (const [saveState, expectedText] of [
      ["saving", "Saving..."],
      ["unsaved", "Editing..."],
      ["error", "Save failed"],
    ] as const) {
      await screen.rerender(
        wrap({
          ...mixedState,
          activeItemId: "unknown-fallback",
          saveState,
          items: mixedState.items.slice(0, 1),
        }),
      );
      await expect.element(screen.getByText(expectedText)).toBeVisible();
    }

    // Switch to primary text tab and quote a verse
    await screen.rerender(
      wrap({
        ...mixedState,
        activeItemId: "d1",
      }),
    );
    await expect
      .element(
        screen.getByText(/The LORD is my shepherd: I shall lack nothing\./u),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "WEB" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "KJV" }))
      .toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByRole("button", { name: "KJV" }));
    expect(translations).toEqual([["d1", "KJV"]]);
    await userEvent.click(screen.getByRole("button", { name: "Psalm 22" }));
    await userEvent.click(screen.getByRole("button", { name: "Psalm 24" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Cross-references (1)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "John 10:11" }));
    expect(navCalls).toEqual(["prev:d1", "next:d1", "ref:d1:John.10.11"]);

    // Single translation hides translation switcher group
    await screen.rerender(
      wrap({
        ...mixedState,
        activeItemId: "d1",
        items: [
          {
            kind: "document",
            id: "d1",
            title: "Psalm 23",
            blocks: [{ kind: "paragraph", text: "Single translation text." }],
            translations: [{ key: "WEB", label: "WEB" }],
            activeTranslation: "WEB",
          },
        ],
      }),
    );
    expect(
      screen.getByRole("group", { name: "Translations" }).query(),
    ).toBeNull();

    // Loading & error document states
    await screen.rerender(
      wrap({
        ...mixedState,
        activeItemId: "d1",
        items: [
          {
            kind: "document",
            id: "d1",
            title: "Psalm 23",
            isLoading: true,
            blocks: [],
          },
        ],
      }),
    );
    await expect.element(screen.getByText("Loading passage...")).toBeVisible();

    await screen.rerender(
      wrap({
        ...mixedState,
        activeItemId: "d1",
        items: [
          {
            kind: "document",
            id: "d1",
            title: "Psalm 23",
            errorMessage: "Failed to load",
            blocks: [],
          },
        ],
      }),
    );
    await expect.element(screen.getByText("Failed to load")).toBeVisible();

    await screen.rerender(
      wrap({
        ...mixedState,
        activeItemId: "d1",
      }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Quote into note Psalm 23, 1" }),
    );
    expect(quotes).toEqual([
      ["d1", "Psalm 23, 1", "The LORD is my shepherd: I shall lack nothing."],
    ]);

    await userEvent.click(
      screen.getByRole("button", { name: "Remove Psalm 23" }),
    );
    expect(closedItems).toEqual(["d1"]);

    // Back to note tab for editing
    await screen.rerender(wrap(mixedState));
    await userEvent.click(screen.getByRole("button", { name: "Psalm 23" }));
    expect(selectedItems).toEqual(["d1"]);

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

  it("omits prev/next navigation without callbacks and renders blocks alongside non-empty error state", async () => {
    const state: WorkspacePaneContract = {
      activeItemId: "d-err",
      saveState: "saved",
      items: [
        {
          kind: "document",
          id: "d-err",
          title: "Partial Doc",
          errorMessage: "Stale warning",
          blocks: [{ kind: "paragraph", text: "Rendered fallback block." }],
          prevLabel: "Prev label",
          nextLabel: "Next label",
        },
      ],
    };

    const screen = await render(
      <TukeStyleProvider>
        <WorkspacePaneContext value={state}>
          <WorkspacePaneActionsContext
            value={{
              selectItem: () => {},
              createNote: () => {},
              updateNoteTitle: () => {},
              updateNoteContent: () => {},
              closeWorkspace: () => {},
            }}
          >
            <WorkspacePaneWidget />
          </WorkspacePaneActionsContext>
        </WorkspacePaneContext>
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByText("Rendered fallback block."))
      .toBeVisible();
    expect(
      screen.getByRole("button", { name: "Prev label" }).query(),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Next label" }).query(),
    ).toBeNull();
  });
});
