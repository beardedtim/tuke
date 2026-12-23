import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type AssistantDeskActions,
  AssistantDeskActionsContext,
  AssistantDeskContext,
  type AssistantDeskContract,
  AssistantDeskFeature,
  useAssistantDesk,
  useAssistantDeskActions,
} from "./AssistantDeskFeature";

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

function makeBaseContract(): AssistantDeskContract {
  return {
    activeSessionId: "ses-1",
    activeSessionTitle: "Sermon on the Mount",
    isLoadingSessions: false,
    isCreatingSession: false,
    isStreaming: false,
    streamStatusLabel: null,
    errorMessage: null,
    isWorkspaceOpen: true,
    noteSaveState: "saved",
    activeWorkspaceItemId: "note-1",
    sessions: [
      {
        id: "ses-1",
        title: "Sermon on the Mount",
        preview: "Salt and light reflection",
        lastUsedLabel: "Just now",
        noteCount: 1,
      },
      {
        id: "ses-2",
        title: "Abiding in John 15",
        preview: "Remain in me",
        lastUsedLabel: "Yesterday",
        noteCount: 1,
      },
    ],
    messages: [
      {
        id: "m-1",
        role: "assistant",
        content: "Opened your study note.",
        openedNotes: [{ id: "note-1", title: "Matthew 5 Notes" }],
      },
    ],
    workspaceItems: [
      {
        kind: "note",
        id: "note-1",
        title: "Matthew 5 Notes",
        contentHtml: "<p>Blessed are the peacemakers.</p>",
      },
    ],
  };
}

function makeNoopActions(
  overrides: Partial<AssistantDeskActions> = {},
): AssistantDeskActions {
  return {
    selectSession: () => {},
    createSession: () => {},
    sendMessage: () => {},
    stopStreaming: () => {},
    openWorkspaceItem: () => {},
    toggleWorkspace: () => {},
    closeWorkspace: () => {},
    createNote: () => {},
    updateNoteTitle: () => {},
    updateNoteContent: () => {},
    openJournals: () => {},
    openLibrary: () => {},
    openAdmin: () => {},
    ...overrides,
  };
}

function renderMobileDesk(actions: AssistantDeskActions) {
  return render(
    <TukeStyleProvider>
      <AssistantDeskContext value={makeBaseContract()}>
        <AssistantDeskActionsContext value={actions}>
          <AssistantDeskFeature />
        </AssistantDeskActionsContext>
      </AssistantDeskContext>
    </TukeStyleProvider>,
  );
}

describe("AssistantDeskFeature", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useAssistantDesk())).rejects.toThrow(
      "useAssistantDesk must be used inside an <AssistantDeskContext> provider",
    );
    await expect(renderHook(() => useAssistantDeskActions())).rejects.toThrow(
      "useAssistantDeskActions must be used inside an <AssistantDeskActionsContext> provider",
    );
  });

  it("renders the 3-pane desktop layout without API status clutter, wires actions including System health, and passes axe", async () => {
    await page.viewport(1280, 800);

    const calls: string[] = [];
    function Harness() {
      const [workspaceOpen, setWorkspaceOpen] = useState(true);
      const state: AssistantDeskContract = {
        ...makeBaseContract(),
        isWorkspaceOpen: workspaceOpen,
      };
      const actions: AssistantDeskActions = {
        selectSession: (id) => calls.push(`select:${id}`),
        createSession: () => calls.push("createSession"),
        sendMessage: (text) => calls.push(`send:${text}`),
        stopStreaming: () => calls.push("stop"),
        openWorkspaceItem: (id) => {
          calls.push(`openNote:${id}`);
          setWorkspaceOpen(true);
        },
        toggleWorkspace: () => setWorkspaceOpen((v) => !v),
        closeWorkspace: () => setWorkspaceOpen(false),
        createNote: () => calls.push("createNote"),
        updateNoteTitle: (id, title) => calls.push(`title:${id}:${title}`),
        updateNoteContent: (id) => calls.push(`content:${id}`),
        openJournals: () => calls.push("openJournals"),
        openLibrary: () => calls.push("openLibrary"),
        openAdmin: () => calls.push("openAdmin"),
      };

      return (
        <TukeStyleProvider>
          <AssistantDeskContext value={state}>
            <AssistantDeskActionsContext value={actions}>
              <AssistantDeskFeature />
            </AssistantDeskActionsContext>
          </AssistantDeskContext>
        </TukeStyleProvider>
      );
    }

    const screen = await render(<Harness />);

    await expect
      .element(screen.getByRole("heading", { name: "tuke" }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("API:");
    await expect
      .element(screen.getByText("Blessed are the peacemakers."))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    expect(calls).toContain("openAdmin");

    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    expect(calls).toContain("openJournals");

    await userEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(calls).toContain("openLibrary");

    await userEvent.click(
      screen.getByRole("button", { name: /Abiding in John 15/u }),
    );
    expect(calls).toContain("select:ses-2");

    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(calls).toContain("createSession");

    await userEvent.click(screen.getByRole("button", { name: "New note" }));
    expect(calls).toContain("createNote");

    const titleBox = screen.getByRole("textbox", { name: "Note title" });
    await userEvent.type(titleBox, "!");
    expect(calls.some((c) => c.startsWith("title:note-1:"))).toBe(true);

    const bodyBox = screen.getByRole("textbox", { name: "Note body" });
    await userEvent.click(bodyBox);
    await userEvent.type(bodyBox, " Amen.");
    expect(calls).toContain("content:note-1");

    await userEvent.click(
      screen.getByRole("button", { name: "Close workspace" }),
    );
    const reopenBtn = screen.getByRole("button", {
      name: "Open workspace (1)",
    });
    await expect.element(reopenBtn).toBeVisible();
    await userEvent.click(reopenBtn);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);

    // Resizing viewport live switches from desktop 3-pane to mobile header with Sessions button
    await page.viewport(390, 844);
    await expect
      .element(screen.getByRole("button", { name: "Sessions" }))
      .toBeVisible();
  });

  it("renders mobile sessions drawer with System health and Journals entries on narrow viewports", async () => {
    await page.viewport(390, 844);

    const selected: string[] = [];
    let openedAdmin = 0;
    let openedJournals = 0;
    const screen = await renderMobileDesk(
      makeNoopActions({
        selectSession: (id) => selected.push(id),
        openJournals: () => {
          openedJournals++;
        },
        openAdmin: () => {
          openedAdmin++;
        },
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    expect(openedAdmin).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    expect(openedJournals).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Abiding in John 15/u }),
    );
    expect(selected).toEqual(["ses-2"]);
  });

  it("renders mobile workspace drawer on narrow viewports and passes axe", async () => {
    await page.viewport(390, 844);

    const screen = await renderMobileDesk(makeNoopActions());

    await userEvent.click(
      screen.getByRole("button", { name: "Open note: Matthew 5 Notes" }),
    );
    await expect
      .element(screen.getByText("Blessed are the peacemakers."))
      .toBeVisible();
    await expect
      .poll(() => {
        const dialog = document.querySelector('[role="dialog"]');
        return dialog ? Number(getComputedStyle(dialog).opacity) : 0;
      })
      .toBe(1);

    const results = await axe.run(document.body);
    expect(results.violations).toEqual([]);

    await userEvent.click(
      screen.getByRole("button", { name: "Close workspace" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Open workspace (1)" }),
    );
    await expect
      .element(screen.getByText("Blessed are the peacemakers."))
      .toBeVisible();
  });

  it("forwards workspace document actions (quote, translation, navigation, reference, close)", async () => {
    await page.viewport(1280, 800);

    const calls: string[] = [];
    const state: AssistantDeskContract = {
      ...makeBaseContract(),
      activeWorkspaceItemId: "doc-1",
      workspaceItems: [
        {
          kind: "document",
          id: "doc-1",
          title: "Romans 8",
          subtitle: "BSB",
          blocks: [
            {
              kind: "paragraph",
              label: "1",
              text: "There is now no condemnation.",
            },
          ],
          translations: [
            { key: "BSB", label: "BSB" },
            { key: "ASV", label: "ASV" },
          ],
          activeTranslation: "BSB",
          crossReferences: [{ key: "Gal.4.6", label: "Galatians 4:6" }],
          prevLabel: "Romans 7",
          nextLabel: "Romans 9",
        },
      ],
    };

    const actions = makeNoopActions({
      closeWorkspaceItem: (id) => calls.push(`close:${id}`),
      quoteIntoActiveNote: (id, q) => calls.push(`quote:${id}:${q.label}`),
      selectDocumentTranslation: (id, tr) => calls.push(`tr:${id}:${tr}`),
      navigateDocumentPrev: (id) => calls.push(`prev:${id}`),
      navigateDocumentNext: (id) => calls.push(`next:${id}`),
      selectDocumentReference: (id, ref) => calls.push(`ref:${id}:${ref}`),
    });

    const screen = await render(
      <TukeStyleProvider>
        <AssistantDeskContext value={state}>
          <AssistantDeskActionsContext value={actions}>
            <AssistantDeskFeature />
          </AssistantDeskActionsContext>
        </AssistantDeskContext>
      </TukeStyleProvider>,
    );

    for (const label of [
      "ASV",
      "Romans 7",
      "Romans 9",
      "Cross-references (1)",
      "Galatians 4:6",
      "Quote into note Romans 8, 1",
      "Remove Romans 8",
    ]) {
      await userEvent.click(screen.getByRole("button", { name: label }));
    }

    expect(calls).toEqual([
      "tr:doc-1:ASV",
      "prev:doc-1",
      "next:doc-1",
      "ref:doc-1:Gal.4.6",
      "quote:doc-1:Romans 8, 1",
      "close:doc-1",
    ]);
  });
});
