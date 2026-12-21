import axe from "axe-core";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { RichTextEditor } from "./RichTextEditor";

function Harness({
  initialId = "doc-1",
  initialTitle = "Study Sheet",
  initialHtml = "<h2>First Section</h2><p>Initial body copy.</p>",
  initialReadOnly = false,
}: {
  readonly initialId?: string;
  readonly initialTitle?: string;
  readonly initialHtml?: string;
  readonly initialReadOnly?: boolean;
}) {
  const [docId, setDocId] = useState(initialId);
  const [title, setTitle] = useState(initialTitle);
  const [html, setHtml] = useState(initialHtml);
  const [readOnly, setReadOnly] = useState(initialReadOnly);
  const [changeEvents, setChangeEvents] = useState(0);

  return (
    <TukeStyleProvider>
      <button
        type="button"
        onClick={() => {
          setDocId("doc-2");
          setTitle("Second Document");
          setHtml("<p>Switched document body.</p>");
        }}
      >
        Switch document
      </button>
      <button
        type="button"
        onClick={() => {
          setHtml("<h2>First Section</h2><p>Streamed external update.</p>");
        }}
      >
        Stream external update
      </button>
      <button
        type="button"
        onClick={() => {
          setReadOnly((prev) => !prev);
        }}
      >
        Toggle readOnly
      </button>
      <RichTextEditor
        documentId={docId}
        title={title}
        contentHtml={html}
        statusText="Saved"
        readOnly={readOnly}
        onTitleChange={setTitle}
        onContentChange={(next) => {
          setChangeEvents((n) => n + 1);
          setHtml(next);
        }}
      />
      <output data-testid="html-out">{html}</output>
      <output data-testid="change-count">{changeEvents}</output>
    </TukeStyleProvider>
  );
}

describe("RichTextEditor", () => {
  it("renders initial HTML, edits title and body, exercises TipTap formatting & undo/redo, syncs external updates, and passes axe WCAG audit", async () => {
    const screen = await render(<Harness />);

    await expect.element(screen.getByText("Initial body copy.")).toBeVisible();
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(screen.getByTestId("change-count").element().textContent).toBe("0");

    const titleInput = screen.getByRole("textbox", { name: "Document title" });
    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, "Revised Study Sheet");
    await expect.element(titleInput).toHaveValue("Revised Study Sheet");

    const bodyTextbox = screen.getByRole("textbox", { name: "Document body" });
    await userEvent.click(bodyTextbox);
    await userEvent.type(bodyTextbox, " Added insight.");

    await expect
      .element(screen.getByTestId("html-out"))
      .toHaveTextContent(
        "<h2>First Section</h2><p>Initial body copy. Added insight.</p>",
      );

    // Exercise formatting controls and undo/redo
    for (const label of [
      "Bold",
      "Italic",
      "Heading 3",
      "Heading 2",
      "Blockquote",
      "Bullet list",
      "Numbered list",
    ]) {
      const btn = screen.getByRole("button", { name: label });
      await userEvent.click(btn);
      await expect.element(btn).toHaveAttribute("aria-pressed", "true");
    }

    const undoBtn = screen.getByRole("button", { name: "Undo" });
    await expect.element(undoBtn).toBeEnabled();
    await userEvent.click(undoBtn);

    const redoBtn = screen.getByRole("button", { name: "Redo" });
    await expect.element(redoBtn).toBeEnabled();
    await userEvent.click(redoBtn);

    // External streamed update replaces editor body without firing onContentChange
    const countBeforeExternal = Number(
      screen.getByTestId("change-count").element().textContent,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Stream external update" }),
    );
    await expect
      .element(screen.getByText("Streamed external update."))
      .toBeVisible();
    expect(
      Number(screen.getByTestId("change-count").element().textContent),
    ).toBe(countBeforeExternal);

    // Switching documentId swaps title and body without firing onContentChange
    await userEvent.click(
      screen.getByRole("button", { name: "Switch document" }),
    );
    await expect.element(titleInput).toHaveValue("Second Document");
    await expect
      .element(screen.getByText("Switched document body."))
      .toBeVisible();
    expect(
      Number(screen.getByTestId("change-count").element().textContent),
    ).toBe(countBeforeExternal);

    // Toggling readOnly disables toolbar formatting buttons without emitting an update
    await userEvent.click(
      screen.getByRole("button", { name: "Toggle readOnly" }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Bold" }))
      .toBeDisabled();
    expect(
      Number(screen.getByTestId("change-count").element().textContent),
    ).toBe(countBeforeExternal);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
