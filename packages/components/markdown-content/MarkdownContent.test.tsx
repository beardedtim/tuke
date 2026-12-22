import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { MarkdownContent } from "./MarkdownContent";

describe("MarkdownContent", () => {
  it("renders headings, inline formatting, lists, blockquotes, code, tables, and safe external links while stripping unsafe HTML/URLs and passing axe", async () => {
    const markdown = [
      "## Study Notes",
      "",
      "Read **Psalm 23** and *reflect* on ~~hurry~~ `stillness`.\nNext line after soft break.",
      "",
      "- First point",
      "- Second point",
      "",
      "> The Lord is my shepherd.",
      "",
      "```ts",
      "const verse = 'Psalm 23:1';",
      "```",
      "",
      "| Passage | Theme |",
      "| --- | --- |",
      "| John 15 | Abiding |",
      "",
      "Reference: [Bible Gateway](https://www.biblegateway.com/) and [Blocked](javascript:alert(1)).",
      "",
      "<script>window.__xss = true;</script>",
    ].join("\n");

    const screen = await render(
      <TukeStyleProvider>
        <div data-testid="markdown-root">
          <MarkdownContent content={markdown} />
        </div>
      </TukeStyleProvider>,
    );

    const root = screen.getByTestId("markdown-root").element();

    await expect
      .element(screen.getByRole("heading", { level: 2, name: "Study Notes" }))
      .toBeVisible();
    expect(root.querySelector("strong")?.textContent).toBe("Psalm 23");
    expect(root.querySelector("em")?.textContent).toBe("reflect");
    expect(root.querySelector("del")?.textContent).toBe("hurry");
    expect(root.querySelector("p code")?.textContent).toBe("stillness");
    expect(root.querySelector("p br")).not.toBeNull();
    expect(root.querySelectorAll("ul li")).toHaveLength(2);
    expect(root.querySelector("blockquote")?.textContent).toContain(
      "The Lord is my shepherd.",
    );
    expect(root.querySelector("pre code")?.textContent).toContain(
      "const verse = 'Psalm 23:1';",
    );
    expect(root.querySelectorAll("table th")).toHaveLength(2);
    expect(root.querySelectorAll("table td")).toHaveLength(2);

    const safeLink = screen.getByRole("link", { name: "Bible Gateway" });
    await expect
      .element(safeLink)
      .toHaveAttribute("href", "https://www.biblegateway.com/");
    await expect.element(safeLink).toHaveAttribute("target", "_blank");
    await expect
      .element(safeLink)
      .toHaveAttribute("rel", "noopener noreferrer");

    // Unsafe javascript: URL is neutralized to a non-link span
    expect(root.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(root.querySelectorAll("a")).toHaveLength(1);
    expect(root.textContent).toContain("Blocked");

    // Raw HTML script tags are escaped, never mounted as executable elements
    expect(root.querySelector("script")).toBeNull();

    // Vertical spacing between blocks is preserved on paragraphs following another block
    const contentBox = root.firstElementChild;
    const followingParagraphs =
      contentBox?.querySelectorAll(":scope > * + p") ?? [];
    expect(followingParagraphs.length).toBeGreaterThanOrEqual(2);
    for (const paragraph of followingParagraphs) {
      expect(
        Number.parseFloat(getComputedStyle(paragraph).marginTop),
      ).toBeGreaterThan(0);
    }

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
