import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import {
  ReadingArticle,
  type ReadingArticleBlock,
  type ReadingArticleQuote,
} from "./ReadingArticle";

describe("ReadingArticle", () => {
  it("renders all block types, toggles inline footnotes, triggers quotes, references, navigation, and passes axe", async () => {
    const quotes: ReadingArticleQuote[] = [];
    const selectedRefs: string[] = [];
    const selectedRelated: string[] = [];
    let prevClicks = 0;
    let nextClicks = 0;

    const blocks: readonly ReadingArticleBlock[] = [
      { kind: "heading", level: 2, text: "Opening Heading" },
      { kind: "heading", level: 3, text: "Subheading Level Three" },
      { kind: "heading", level: 4, text: "Detail Heading" },
      {
        kind: "paragraph",
        label: "1",
        text: "First paragraph with a footnote.",
        noteRefs: [1, 99],
      },
      {
        kind: "line-group",
        label: "2",
        lines: ["Line one of stanza", "Line two indented"],
        accent: true,
        noteRefs: [2],
      },
      {
        kind: "blockquote",
        text: "A quoted excerpt inside the article.",
        noteRefs: [1],
      },
      { kind: "list", items: ["First point", "Second point"] },
      {
        kind: "table",
        rows: [
          ["Column A", "Column B"],
          ["Value 1", "Value 2"],
        ],
      },
    ];

    const screen = await render(
      <TukeStyleProvider>
        <ReadingArticle
          eyebrow="Collection Name"
          title="Sample Document"
          subtitle="Author Name"
          headerControls={<span>Controls slot</span>}
          blocks={blocks}
          footnotes={["Footnote one explanation.", "Footnote two explanation."]}
          references={[{ key: "ref-1", label: "Ref 1", detail: "12" }]}
          referencesLabel="Cross links"
          relatedItems={[
            { key: "rel-1", label: "Related Title", detail: "Related author" },
          ]}
          relatedItemsLabel="Cited in"
          prevLabel="Previous section"
          nextLabel="Next section"
          onPrev={() => {
            prevClicks++;
          }}
          onNext={() => {
            nextClicks++;
          }}
          onSelectReference={(key) => selectedRefs.push(key)}
          onSelectRelatedItem={(key) => selectedRelated.push(key)}
          onQuoteBlock={(quote) => quotes.push(quote)}
        />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("Collection Name")).toBeVisible();
    await expect
      .element(screen.getByRole("article", { name: "Sample Document" }))
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", { level: 2, name: "Sample Document" }),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", { level: 2, name: "Opening Heading" }),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", {
          level: 3,
          name: "Subheading Level Three",
        }),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByRole("heading", { level: 4, name: "Detail Heading" }),
      )
      .toBeVisible();
    await expect.element(screen.getByText("Controls slot")).toBeVisible();
    await expect.element(screen.getByText("First point")).toBeVisible();
    await expect.element(screen.getByText("Value 2")).toBeVisible();

    // Footnote toggle on paragraph (verifies aria-expanded and exact [1] marker)
    expect(screen.container.textContent).not.toContain(
      "Footnote one explanation.",
    );
    const fnButtons = screen.getByRole("button", { name: "Footnote 1" });
    const fnStyle = getComputedStyle(fnButtons.nth(0).element());
    expect(fnStyle.minWidth).toBe("24px");
    expect(fnStyle.minHeight).toBe("32px");
    await expect
      .element(fnButtons.nth(0))
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.click(fnButtons.nth(0));
    await expect
      .element(fnButtons.nth(0))
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByText(/\[1\]\s*Footnote one explanation\./u))
      .toBeVisible();
    await userEvent.click(fnButtons.nth(0));
    await expect
      .element(fnButtons.nth(0))
      .toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain(
      "Footnote one explanation.",
    );

    // Footnote toggle on line-group
    await userEvent.click(screen.getByRole("button", { name: "Footnote 2" }));
    await expect
      .element(screen.getByText(/\[2\]\s*Footnote two explanation\./u))
      .toBeVisible();

    // Out-of-range noteRef (99) is ignored
    expect(
      screen.getByRole("button", { name: "Footnote 99" }).query(),
    ).toBeNull();

    // Quote buttons
    await userEvent.click(
      screen.getByRole("button", { name: "Quote Sample Document, 1" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Quote Sample Document, 2" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Quote Sample Document" }),
    );
    expect(quotes).toEqual([
      {
        label: "Sample Document, 1",
        text: "First paragraph with a footnote.",
      },
      {
        label: "Sample Document, 2",
        text: "Line one of stanza\nLine two indented",
      },
      {
        label: "Sample Document",
        text: "A quoted excerpt inside the article.",
      },
    ]);

    // References disclosure (verifies aria-expanded and detail-less fallback)
    const refsToggle = screen.getByRole("button", { name: "Cross links (2)" });
    await expect.element(refsToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(refsToggle);
    await expect.element(refsToggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: "Ref 1 (12)" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Related Title/u }),
    );
    expect(selectedRefs).toEqual(["ref-1"]);
    expect(selectedRelated).toEqual(["rel-1"]);

    // Prev / Next navigation
    await userEvent.click(
      screen.getByRole("button", { name: "Previous section" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Next section" }));
    expect(prevClicks).toBe(1);
    expect(nextClicks).toBe(1);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);

    // Minimal article with default labels and no optional props or callbacks
    await screen.rerender(
      <TukeStyleProvider>
        <ReadingArticle
          key="minimal"
          title="Minimal Document"
          blocks={[
            { kind: "paragraph", text: "Plain paragraph without label." },
            { kind: "line-group", lines: ["Simple line"] },
            { kind: "blockquote", text: "Plain quote." },
          ]}
          references={[{ key: "r-plain", label: "Plain Ref" }]}
          relatedItems={[{ key: "i-plain", label: "Plain Related" }]}
        />
      </TukeStyleProvider>,
    );
    await expect
      .element(screen.getByText("Plain paragraph without label."))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Related references (2)" }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Plain Ref" }))
      .toBeVisible();
    await expect.element(screen.getByText("Related items")).toBeVisible();
    expect(
      screen.getByRole("navigation", { name: "Section navigation" }).query(),
    ).toBeNull();
  });

  it("omits empty reference disclosures, empty noteRefs, and nav buttons without callbacks", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <ReadingArticle
          title="Bare Document"
          blocks={[
            { kind: "paragraph", text: "No notes here.", noteRefs: [] },
            { kind: "blockquote", text: "Bare quote.", noteRefs: [] },
          ]}
          footnotes={[]}
          references={[]}
          relatedItems={[]}
          prevLabel="Prev without callback"
          nextLabel="Next without callback"
        />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("No notes here.")).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Related references/u }).query(),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Prev without callback" }).query(),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Next without callback" }).query(),
    ).toBeNull();
    expect(screen.container.querySelectorAll("button").length).toBe(0);

    // References only (no relatedItems) omits related items heading
    await screen.rerender(
      <TukeStyleProvider>
        <ReadingArticle
          title="Refs Only"
          blocks={[{ kind: "paragraph", text: "Body." }]}
          references={[{ key: "r1", label: "Ref One" }]}
          relatedItems={[]}
        />
      </TukeStyleProvider>,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Related references (1)" }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Ref One" }))
      .toBeVisible();
    expect(screen.getByText("Related items").query()).toBeNull();

    // Related items only (no references) omits references heading
    await screen.rerender(
      <TukeStyleProvider>
        <ReadingArticle
          title="Related Only"
          blocks={[{ kind: "paragraph", text: "Body." }]}
          references={[]}
          relatedItems={[{ key: "c1", label: "Classic One" }]}
        />
      </TukeStyleProvider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Classic One" }))
      .toBeVisible();
    expect(screen.getByText("References").query()).toBeNull();
  });
});
