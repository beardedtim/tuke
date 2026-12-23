import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { OutlineTree, type OutlineTreeItem } from "./OutlineTree";

describe("OutlineTree", () => {
  it("renders empty state, expands/collapses parent branches, supports keyboard navigation, and passes axe", async () => {
    const selected: string[] = [];

    const screen = await render(
      <TukeStyleProvider>
        <OutlineTree
          items={[]}
          activeItemId={null}
          onSelectItem={(id) => selected.push(id)}
        />
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("navigation", { name: "Contents" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("No sections available."))
      .toBeVisible();

    const items: readonly OutlineTreeItem[] = [
      { id: "part-1", parentId: null, label: "Part One", depth: 0 },
      {
        id: "ch-1",
        parentId: "part-1",
        label: "Chapter One",
        depth: 1,
        badge: "Notes",
      },
      {
        id: "sec-1",
        parentId: "ch-1",
        label: "Section One",
        depth: 5,
      },
      { id: "part-2", parentId: null, label: "Part Two", depth: 0 },
    ];

    await screen.rerender(
      <TukeStyleProvider>
        <OutlineTree
          title="Table of contents"
          items={items}
          activeItemId="ch-1"
          onSelectItem={(id) => selected.push(id)}
        />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("Chapter One")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /^Chapter One/u }))
      .toHaveAttribute("aria-current", "true");

    // Collapse Part One (hides both child and grandchild)
    const toggleBtn = screen.getByRole("button", { name: "Toggle Part One" });
    await expect.element(toggleBtn).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggleBtn);
    await expect.element(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("Chapter One");
    expect(screen.container.textContent).not.toContain("Section One");

    // Re-expand Part One
    await userEvent.click(toggleBtn);
    await expect.element(screen.getByText("Chapter One")).toBeVisible();

    // Select Part Two
    const partTwoBtn = screen.getByRole("button", { name: "Part Two" });
    await userEvent.click(partTwoBtn);
    expect(selected).toEqual(["part-2"]);

    // Keyboard navigation wraps with ArrowDown / ArrowUp and ignores other keys
    const partOneBtn = screen.getByRole("button", { name: "Part One" });
    (partOneBtn.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toContain("Part One");
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement?.textContent).toContain("Part Two");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Part One");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Chapter One");
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement?.textContent).toContain("Part One");

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
