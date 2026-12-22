import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type ConversationPaneActions,
  ConversationPaneActionsContext,
  ConversationPaneContext,
  type ConversationPaneContract,
  ConversationPaneWidget,
  useConversationPane,
  useConversationPaneActions,
} from "./ConversationPaneWidget";

describe("ConversationPaneWidget", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useConversationPane())).rejects.toThrow(
      "useConversationPane must be used inside a <ConversationPaneContext> provider",
    );
    await expect(
      renderHook(() => useConversationPaneActions()),
    ).rejects.toThrow(
      "useConversationPaneActions must be used inside a <ConversationPaneActionsContext> provider",
    );
  });

  it("renders starter prompts when empty, submits composer messages, opens workspace notes, stops streaming, and passes axe", async () => {
    const sent: string[] = [];
    const openedNotes: string[] = [];
    let stopped = 0;
    let toggled = 0;

    const actions: ConversationPaneActions = {
      sendMessage: (content) => sent.push(content),
      stopStreaming: () => {
        stopped++;
      },
      openWorkspaceNote: (id) => openedNotes.push(id),
      toggleWorkspace: () => {
        toggled++;
      },
    };

    const emptyState: ConversationPaneContract = {
      sessionTitle: "New study session",
      messages: [],
      isStreaming: false,
      statusLabel: null,
      errorMessage: null,
      totalNoteCount: 0,
      isWorkspaceOpen: false,
    };

    const screen = await render(
      <TukeStyleProvider>
        <ConversationPaneContext value={emptyState}>
          <ConversationPaneActionsContext value={actions}>
            <ConversationPaneWidget />
          </ConversationPaneActionsContext>
        </ConversationPaneContext>
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("button", { name: "Open workspace" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Send" }))
      .toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", {
        name: "Draft a study note on Psalm 23 stillness",
      }),
    );
    expect(sent).toEqual(["Draft a study note on Psalm 23 stillness"]);

    const populatedState: ConversationPaneContract = {
      sessionTitle: "Abiding in John 15",
      isStreaming: false,
      statusLabel: "Stale status hidden when not streaming",
      errorMessage: "Temporary network hiccup",
      totalNoteCount: 1,
      isWorkspaceOpen: false,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "Open my **John 15** word study\nFocus on verse 4",
          openedNotes: [],
        },
        {
          id: "m2",
          role: "assistant",
          content: "Here is your *word study* note.\n\n- Abide\n- Bear fruit",
          openedNotes: [{ id: "note-1", title: "Word Study: Meno" }],
        },
        {
          id: "m-empty",
          role: "assistant",
          content: "",
          openedNotes: [],
          isStreaming: false,
        },
      ],
    };

    await screen.rerender(
      <TukeStyleProvider>
        <ConversationPaneContext value={populatedState}>
          <ConversationPaneActionsContext value={actions}>
            <ConversationPaneWidget />
          </ConversationPaneActionsContext>
        </ConversationPaneContext>
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Temporary network hiccup");
    await expect.element(screen.getByText("You")).toBeVisible();
    await expect.element(screen.getByText("tuke").first()).toBeVisible();
    expect(screen.container.querySelector("strong")?.textContent).toBe(
      "John 15",
    );
    expect(screen.container.querySelector("p br")).not.toBeNull();
    expect(screen.container.querySelector("em")?.textContent).toBe(
      "word study",
    );
    expect(screen.container.querySelectorAll("ul li")).toHaveLength(2);
    expect(screen.container.textContent).not.toContain("Preparing reply...");
    expect(screen.container.textContent).not.toContain(
      "Stale status hidden when not streaming",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Open workspace (1)" }),
    );
    expect(toggled).toBe(1);

    await userEvent.click(
      screen.getByRole("button", { name: "Open note: Word Study: Meno" }),
    );
    expect(openedNotes).toEqual(["note-1"]);

    const composer = screen.getByRole("textbox", { name: "Message tuke" });
    await userEvent.type(composer, "   ");
    await expect
      .element(screen.getByRole("button", { name: "Send" }))
      .toBeDisabled();
    await userEvent.clear(composer);
    await userEvent.type(composer, "First line{Shift>}{Enter}{/Shift}Second");
    await userEvent.keyboard("{Enter}");
    expect(sent[1]).toBe("First line\nSecond");

    // Pressing Enter on blank composer does not send
    await userEvent.click(composer);
    await userEvent.keyboard("{Enter}");
    expect(sent.length).toBe(2);

    // Streaming state exposes Stop button, status label, and "Preparing reply..." placeholder
    await screen.rerender(
      <TukeStyleProvider>
        <ConversationPaneContext
          value={{
            ...populatedState,
            isStreaming: true,
            statusLabel: "Updating note...",
            isWorkspaceOpen: true,
            messages: [
              ...populatedState.messages,
              {
                id: "m3",
                role: "assistant",
                content: "",
                openedNotes: [],
                isStreaming: true,
              },
            ],
          }}
        >
          <ConversationPaneActionsContext value={actions}>
            <ConversationPaneWidget />
          </ConversationPaneActionsContext>
        </ConversationPaneContext>
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("Updating note...")).toBeVisible();
    await expect.element(screen.getByText("Preparing reply...")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Hide workspace" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stopped).toBe(1);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
