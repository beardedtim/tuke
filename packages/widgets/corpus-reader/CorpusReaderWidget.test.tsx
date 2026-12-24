import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type CorpusReaderActions,
  CorpusReaderActionsContext,
  CorpusReaderContext,
  type CorpusReaderContract,
  CorpusReaderWidget,
  useCorpusReader,
  useCorpusReaderActions,
} from "./CorpusReaderWidget";

function makeBaseState(
  overrides: Partial<CorpusReaderContract> = {},
): CorpusReaderContract {
  return {
    document: {
      id: "doc-1",
      eyebrow: "Augustine of Hippo",
      title: "Confessions, Book I, Chapter 1",
      subtitle: "Patristic",
      blocks: [
        {
          kind: "paragraph",
          label: "1",
          text: "Thou hast made us for thyself, O Lord, and our heart is restless until it finds its rest in thee.",
          noteRefs: [1],
        },
      ],
      footnotes: ["Psalm 145:3 is echoed in the opening invocation."],
      crossReferences: [
        { key: "Ps.145.3", label: "Psalm 145:3", detail: "10" },
      ],
      citingClassics: [
        {
          key: "ccel:proslogium:ch-2",
          label: "Proslogium",
          detail: "Anselm of Canterbury",
        },
      ],
      prevLabel: "Preface",
      nextLabel: "Chapter 2",
      translations: [
        { key: "WEB", label: "WEB" },
        { key: "KJV", label: "KJV" },
      ],
      activeTranslation: "WEB",
    },
    outline: [
      { id: "book-1", parentId: null, label: "Book I", depth: 0 },
      { id: "book-1-ch-1", parentId: "book-1", label: "Chapter 1", depth: 1 },
    ],
    activeOutlineId: "book-1-ch-1",
    isLoading: false,
    errorMessage: null,
    canOpenInSession: true,
    ...overrides,
  };
}

function makeNoopActions(
  overrides: Partial<CorpusReaderActions> = {},
): CorpusReaderActions {
  return {
    selectOutlineItem: () => {},
    selectTranslation: () => {},
    selectCrossReference: () => {},
    selectCitingClassic: () => {},
    goPrev: () => {},
    goNext: () => {},
    ...overrides,
  };
}

describe("CorpusReaderWidget", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useCorpusReader())).rejects.toThrow(
      "useCorpusReader must be used inside a <CorpusReaderContext> provider",
    );
    await expect(renderHook(() => useCorpusReaderActions())).rejects.toThrow(
      "useCorpusReaderActions must be used inside a <CorpusReaderActionsContext> provider",
    );
  });

  it("renders reader with desktop outline, translation switcher, open-in-session, and passes axe", async () => {
    await page.viewport(1280, 800);
    const calls: string[] = [];

    const actions = makeNoopActions({
      selectOutlineItem: (id) => calls.push(`outline:${id}`),
      selectTranslation: (tr) => calls.push(`tr:${tr}`),
      selectCrossReference: (ref) => calls.push(`xref:${ref}`),
      selectCitingClassic: (item) => calls.push(`classic:${item}`),
      goPrev: () => calls.push("prev"),
      goNext: () => calls.push("next"),
      openInSession: () => calls.push("openInSession"),
    });

    const wrap = (state: CorpusReaderContract) => (
      <TukeStyleProvider>
        <CorpusReaderContext value={state}>
          <CorpusReaderActionsContext value={actions}>
            <CorpusReaderWidget />
          </CorpusReaderActionsContext>
        </CorpusReaderContext>
      </TukeStyleProvider>
    );

    const screen = await render(wrap(makeBaseState()));

    await expect
      .element(
        screen.getByRole("heading", { name: "Confessions, Book I, Chapter 1" }),
      )
      .toBeVisible();
    const kjvBtn = screen.getByRole("button", { name: "KJV" });
    await expect.element(kjvBtn).toHaveAttribute("aria-pressed", "false");
    await expect
      .element(screen.getByRole("button", { name: "WEB" }))
      .toHaveAttribute("aria-pressed", "true");

    await userEvent.click(kjvBtn);
    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Book I" }));
    await userEvent.click(screen.getByRole("button", { name: "Preface" }));
    await userEvent.click(screen.getByRole("button", { name: "Chapter 2" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Cross-references (2)" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Psalm 145:3 (10)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: /Proslogium/u }));

    expect(calls).toEqual([
      "tr:KJV",
      "openInSession",
      "outline:book-1",
      "prev",
      "next",
      "xref:Ps.145.3",
      "classic:ccel:proslogium:ch-2",
    ]);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);

    await expect
      .element(screen.getByRole("navigation", { name: "Contents" }))
      .toBeVisible();

    const baseDoc = makeBaseState().document;
    // Inline error banner while document is present + canOpenInSession false + single-item outline + single translation
    await screen.rerender(
      wrap(
        makeBaseState({
          errorMessage: "Inline warning",
          canOpenInSession: false,
          outline: [
            {
              id: "only-unit",
              parentId: null,
              label: "Only section",
              depth: 0,
            },
          ],
          document: baseDoc
            ? {
                ...baseDoc,
                translations: [{ key: "WEB", label: "WEB" }],
              }
            : null,
        }),
      ),
    );
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Inline warning");
    expect(
      screen.getByRole("button", { name: "Open in session workspace" }).query(),
    ).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "Contents" }).query(),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Contents" }).query()).toBeNull();
    expect(
      screen.getByRole("group", { name: "Translations" }).query(),
    ).toBeNull();

    // Empty outline also omits Contents
    await screen.rerender(wrap(makeBaseState({ outline: [] })));
    expect(
      screen.getByRole("navigation", { name: "Contents" }).query(),
    ).toBeNull();

    // Empty, loading, and error states
    await screen.rerender(
      wrap(makeBaseState({ document: null, isLoading: true })),
    );
    await expect.element(screen.getByText("Loading passage...")).toBeVisible();

    await screen.rerender(
      wrap(makeBaseState({ document: null, errorMessage: "Not found" })),
    );
    await expect.element(screen.getByText("Not found")).toBeVisible();

    await screen.rerender(wrap(makeBaseState({ document: null })));
    await expect
      .element(screen.getByText("Select a passage or work to read"))
      .toBeVisible();
  });

  it("opens outline drawer on mobile viewports", async () => {
    await page.viewport(390, 844);
    const selected: string[] = [];

    const screen = await render(
      <TukeStyleProvider>
        <CorpusReaderContext value={makeBaseState()}>
          <CorpusReaderActionsContext
            value={makeNoopActions({
              selectOutlineItem: (id) => selected.push(id),
            })}
          >
            <CorpusReaderWidget />
          </CorpusReaderActionsContext>
        </CorpusReaderContext>
      </TukeStyleProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Contents" }));
    await userEvent.click(screen.getByRole("button", { name: "Book I" }));
    expect(selected).toEqual(["book-1"]);
    await expect.poll(() => screen.getByRole("dialog").query()).toBeNull();

    const renderMobileOutline = (outline: CorpusReaderContract["outline"]) => (
      <TukeStyleProvider>
        <CorpusReaderContext value={makeBaseState({ outline })}>
          <CorpusReaderActionsContext value={makeNoopActions()}>
            <CorpusReaderWidget />
          </CorpusReaderActionsContext>
        </CorpusReaderContext>
      </TukeStyleProvider>
    );

    // Single-section and empty outlines omit the mobile Contents trigger
    await screen.rerender(
      renderMobileOutline([
        { id: "single", parentId: null, label: "Only section", depth: 0 },
      ]),
    );
    expect(screen.getByRole("button", { name: "Contents" }).query()).toBeNull();

    await screen.rerender(renderMobileOutline([]));
    expect(screen.getByRole("button", { name: "Contents" }).query()).toBeNull();
  });
});
