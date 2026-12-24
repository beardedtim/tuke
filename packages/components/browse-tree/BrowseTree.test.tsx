import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { BrowseTree, type BrowseTreeNode } from "./BrowseTree";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

const SAMPLE_NODES: readonly BrowseTreeNode[] = [
  {
    kind: "branch",
    id: "group-a",
    label: "Group A",
    count: 2,
    isExpanded: true,
    hasMore: true,
    children: [
      {
        kind: "branch",
        id: "sub-a",
        label: "Subgroup A",
        count: 0,
        isExpanded: false,
        children: [],
      },
      {
        kind: "leaf",
        id: "leaf-1",
        label: "Entry 1",
        detail: "Subtitle 1",
        isActive: true,
      },
    ],
  },
  {
    kind: "branch",
    id: "group-b",
    label: "Group B",
    isExpanded: true,
    isLoading: true,
    children: [],
  },
  {
    kind: "branch",
    id: "group-c",
    label: "Group C",
    isExpanded: true,
    errorMessage: "Failed to load group.",
    children: [],
  },
  {
    kind: "branch",
    id: "group-d",
    label: "Group D",
    isExpanded: true,
    children: [],
  },
  {
    kind: "branch",
    id: "group-e",
    label: "Group E",
    isExpanded: true,
    isLoadingMore: true,
    hasMore: true,
    errorMessage: "Could not load next page.",
    children: [
      {
        kind: "leaf",
        id: "leaf-2",
        label: "Entry 2",
        isActive: false,
      },
    ],
  },
  {
    kind: "leaf",
    id: "root-leaf",
    label: "Root Entry",
    isActive: false,
  },
];

describe("BrowseTree", () => {
  it("renders loading and empty root states with default and custom labels", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Directory"
          nodes={[]}
          isLoading
          loadingLabel="Fetching items..."
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("navigation", { name: "Directory" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Fetching items...");

    await screen.rerender(
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Directory"
          nodes={[]}
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
      </TukeStyleProvider>,
    );
    await expect
      .element(screen.getByText("Nothing to browse yet."))
      .toBeVisible();

    await screen.rerender(
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Directory"
          nodes={[]}
          emptyLabel="Directory is empty."
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
      </TukeStyleProvider>,
    );
    await expect.element(screen.getByText("Directory is empty.")).toBeVisible();

    await screen.rerender(
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Directory"
          nodes={[
            {
              kind: "leaf",
              id: "solo",
              label: "Solo item",
              isActive: false,
            },
          ]}
          isLoading
          loadingLabel="Still fetching..."
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
      </TukeStyleProvider>,
    );
    await expect.element(screen.getByText("Solo item")).toBeVisible();
    expect(screen.getByText("Still fetching...").query()).toBeNull();
  });

  it("handles nested disclosure branches, paging, retry, active leaves, keyboard navigation, and axe in light and dark themes", async () => {
    const scrollSpy = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {});
    const toggled: string[] = [];
    const selected: string[] = [];
    const loadedMore: string[] = [];
    const retried: string[] = [];

    const directoryTree = (
      activeLeafId: string | null = "leaf-1",
      extra?: {
        loadingLabel?: string;
        emptyBranchLabel?: string;
      },
    ) => (
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Sibling"
          nodes={[
            {
              kind: "leaf",
              id: "leaf-1",
              label: "Sibling Entry",
              isActive: false,
            },
          ]}
          activeLeafId={null}
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
        <BrowseTree
          ariaLabel="Directory"
          nodes={SAMPLE_NODES}
          activeLeafId={activeLeafId}
          {...(extra?.loadingLabel ? { loadingLabel: extra.loadingLabel } : {})}
          {...(extra?.emptyBranchLabel
            ? { emptyBranchLabel: extra.emptyBranchLabel }
            : {})}
          onToggleBranch={(id) => toggled.push(id)}
          onSelectLeaf={(id) => selected.push(id)}
          onLoadMoreBranch={(id) => loadedMore.push(id)}
          onRetryBranch={(id) => retried.push(id)}
        />
      </TukeStyleProvider>
    );

    const screen = await render(directoryTree(null));
    expect(scrollSpy).not.toHaveBeenCalled();

    // Active leaf scrolls only the matching tree scope into view, once per activeLeafId change
    await screen.rerender(directoryTree("leaf-1"));
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    const entry1El = screen
      .getByRole("button", { name: /Entry 1 Subtitle 1/u })
      .element();
    expect(scrollSpy.mock.instances[0]).toBe(entry1El);

    await screen.rerender(directoryTree("leaf-1"));
    expect(scrollSpy).toHaveBeenCalledTimes(1);

    const groupAButton = screen.getByRole("button", { name: /Group A/u });
    const subgroupAButton = screen.getByRole("button", {
      name: /Subgroup A/u,
    });
    const entry1Button = screen.getByRole("button", {
      name: /Entry 1 Subtitle 1/u,
    });
    const entry2Button = screen.getByRole("button", { name: "Entry 2" });
    const groupBButton = screen.getByRole("button", { name: "Group B" });
    const groupDButton = screen.getByRole("button", { name: "Group D" });
    const groupEButton = screen.getByRole("button", { name: "Group E" });
    const loadMoreButton = screen.getByRole("button", { name: "Load more" });
    const rootLeafButton = screen.getByRole("button", { name: "Root Entry" });

    // Attributes & visual markers: parentId, root-branch, chevron expansion, counts
    expect(groupAButton.element().getAttribute("data-tree-parent-id")).toBe("");
    expect(subgroupAButton.element().getAttribute("data-tree-parent-id")).toBe(
      "group-a",
    );
    expect(rootLeafButton.element().getAttribute("data-tree-parent-id")).toBe(
      "",
    );
    expect(
      groupAButton
        .element()
        .querySelector("[data-root-branch]")
        ?.getAttribute("data-root-branch"),
    ).toBe("true");
    expect(
      subgroupAButton
        .element()
        .querySelector("[data-root-branch]")
        ?.getAttribute("data-root-branch"),
    ).toBe("false");
    expect(
      groupAButton
        .element()
        .querySelector("[data-expanded]")
        ?.getAttribute("data-expanded"),
    ).toBe("true");
    expect(
      subgroupAButton
        .element()
        .querySelector("[data-expanded]")
        ?.getAttribute("data-expanded"),
    ).toBe("false");
    expect(groupAButton.element().textContent).toContain("2");
    expect(subgroupAButton.element().textContent).toContain("0");
    expect(groupBButton.element().querySelectorAll("span")).toHaveLength(2);

    await expect.element(groupAButton).toHaveAttribute("aria-expanded", "true");
    const groupAControls = groupAButton.element().getAttribute("aria-controls");
    expect(groupAControls).toBeTruthy();
    expect(document.getElementById(groupAControls ?? "")?.tagName).toBe("UL");
    await expect
      .element(subgroupAButton)
      .toHaveAttribute("aria-expanded", "false");
    expect(subgroupAButton.element().getAttribute("aria-controls")).toBeNull();
    await expect.element(entry1Button).toHaveAttribute("aria-current", "true");
    expect(entry2Button.element().getAttribute("aria-current")).toBeNull();

    // Branch states: initial loading, initial error + retry, empty branch, inline error + loading more disabled
    await expect.element(screen.getByText("Loading...")).toBeVisible();
    await expect
      .element(screen.getByText("Failed to load group."))
      .toBeVisible();
    await expect.element(screen.getByText("No items available.")).toBeVisible();
    await expect
      .element(screen.getByText("Could not load next page."))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Loading more..." }))
      .toBeDisabled();

    // Mouse clicks on branch, leaf, load more, and both Retry buttons
    await userEvent.click(groupAButton);
    expect(toggled).toEqual(["group-a"]);
    await userEvent.click(entry1Button);
    expect(selected).toEqual(["leaf-1"]);
    await userEvent.click(loadMoreButton);
    expect(loadedMore).toEqual(["group-a"]);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }).nth(0));
    await userEvent.click(screen.getByRole("button", { name: "Retry" }).nth(1));
    expect(retried).toEqual(["group-c", "group-e"]);

    const dispatchKey = (el: HTMLElement, key: string) => {
      el.focus();
      const evt = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(evt);
      return evt;
    };

    // Stray keydown on <nav> itself is ignored
    const navEl = screen
      .getByRole("navigation", { name: "Directory" })
      .element() as HTMLElement;
    expect(dispatchKey(navEl, "ArrowDown").defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(navEl);

    expect(
      dispatchKey(groupAButton.element() as HTMLButtonElement, "Escape")
        .defaultPrevented,
    ).toBe(false);

    // Leaf ArrowRight is a no-op; root leaf ArrowLeft is a no-op
    expect(
      dispatchKey(entry1Button.element() as HTMLButtonElement, "ArrowRight")
        .defaultPrevented,
    ).toBe(false);
    expect(
      dispatchKey(rootLeafButton.element() as HTMLButtonElement, "ArrowLeft")
        .defaultPrevented,
    ).toBe(false);

    // Expanded branch ArrowRight focuses first child; empty expanded branch stays focused
    const rightExpanded = dispatchKey(
      groupAButton.element() as HTMLButtonElement,
      "ArrowRight",
    );
    expect(rightExpanded.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(subgroupAButton.element());

    const rightEmpty = dispatchKey(
      groupDButton.element() as HTMLButtonElement,
      "ArrowRight",
    );
    expect(rightEmpty.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupDButton.element());

    // Collapsed branch ArrowRight calls onToggleBranch
    const rightCollapsed = dispatchKey(
      subgroupAButton.element() as HTMLButtonElement,
      "ArrowRight",
    );
    expect(rightCollapsed.defaultPrevented).toBe(true);
    expect(toggled.at(-1)).toBe("sub-a");

    // Child ArrowLeft focuses parent branch (both group-a and group-e, plus Load more without nodeId)
    const leftChild = dispatchKey(
      subgroupAButton.element() as HTMLButtonElement,
      "ArrowLeft",
    );
    expect(leftChild.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupAButton.element());

    const leftEntry2 = dispatchKey(
      entry2Button.element() as HTMLButtonElement,
      "ArrowLeft",
    );
    expect(leftEntry2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupEButton.element());

    const leftLoadMore = dispatchKey(
      loadMoreButton.element() as HTMLButtonElement,
      "ArrowLeft",
    );
    expect(leftLoadMore.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupAButton.element());

    // Expanded branch ArrowLeft calls onToggleBranch
    const leftExpanded = dispatchKey(
      groupAButton.element() as HTMLButtonElement,
      "ArrowLeft",
    );
    expect(leftExpanded.defaultPrevented).toBe(true);
    expect(toggled.at(-1)).toBe("group-a");

    // ArrowDown / ArrowUp move linearly and clamp at boundaries with defaultPrevented
    const downEvt = dispatchKey(
      groupAButton.element() as HTMLButtonElement,
      "ArrowDown",
    );
    expect(downEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(subgroupAButton.element());

    const upEvt = dispatchKey(
      subgroupAButton.element() as HTMLButtonElement,
      "ArrowUp",
    );
    expect(upEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupAButton.element());

    const upClamped = dispatchKey(
      groupAButton.element() as HTMLButtonElement,
      "ArrowUp",
    );
    expect(upClamped.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupAButton.element());

    // ArrowDown from group-e Retry skips disabled "Loading more..." and lands on Root Entry
    const groupERetryBtn = screen
      .getByRole("button", { name: "Retry" })
      .nth(1)
      .element() as HTMLButtonElement;
    expect(dispatchKey(groupERetryBtn, "ArrowDown").defaultPrevented).toBe(
      true,
    );
    expect(document.activeElement).toBe(rootLeafButton.element());

    // End and Home jump to boundaries
    const endEvt = dispatchKey(
      groupAButton.element() as HTMLButtonElement,
      "End",
    );
    expect(endEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(rootLeafButton.element());

    const downClamped = dispatchKey(
      rootLeafButton.element() as HTMLButtonElement,
      "ArrowDown",
    );
    expect(downClamped.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(rootLeafButton.element());

    const homeEvt = dispatchKey(
      rootLeafButton.element() as HTMLButtonElement,
      "Home",
    );
    expect(homeEvt.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(groupAButton.element());

    // Light theme axe audit
    const lightResults = await axe.run(screen.container);
    expect(lightResults.violations).toEqual([]);

    // Dark theme axe audit (fresh dark mount avoids mid-transition computed colors)
    await screen.unmount();
    window.localStorage.setItem("theme", "dark");
    const darkScreen = await render(
      directoryTree("leaf-1", {
        loadingLabel: "Pulling entries...",
        emptyBranchLabel: "Branch is empty.",
      }),
    );
    await expect
      .element(darkScreen.getByText("Pulling entries..."))
      .toBeVisible();
    await expect
      .element(darkScreen.getByText("Branch is empty."))
      .toBeVisible();
    const darkResults = await axe.run(darkScreen.container);
    expect(darkResults.violations).toEqual([]);
  });

  it("omits Retry and Load more buttons when optional callbacks are absent", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <BrowseTree
          ariaLabel="Simple directory"
          nodes={[
            {
              kind: "branch",
              id: "err",
              label: "Broken",
              isExpanded: true,
              errorMessage: "Oops",
              children: [],
            },
            {
              kind: "branch",
              id: "paged",
              label: "Paged",
              isExpanded: true,
              hasMore: true,
              errorMessage: "Next failed",
              children: [
                { kind: "leaf", id: "l1", label: "One", isActive: false },
              ],
            },
          ]}
          onToggleBranch={() => {}}
          onSelectLeaf={() => {}}
        />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("Oops")).toBeVisible();
    await expect.element(screen.getByText("Next failed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" }).query()).toBeNull();
    expect(
      screen.getByRole("button", { name: "Load more" }).query(),
    ).toBeNull();
  });
});
