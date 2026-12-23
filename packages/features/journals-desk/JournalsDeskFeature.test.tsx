import { TukeStyleProvider } from "@tuke/components";
import type { WorkspaceSaveState } from "@tuke/widgets";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type JournalsDeskActions,
  JournalsDeskActionsContext,
  JournalsDeskContext,
  type JournalsDeskContract,
  JournalsDeskFeature,
  useJournalsDesk,
  useJournalsDeskActions,
} from "./JournalsDeskFeature";

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

function makeBaseJournalsContract(): JournalsDeskContract {
  return {
    isLoading: false,
    isCreating: false,
    isDeleting: false,
    saveState: "saved",
    errorMessage: null,
    journals: [
      {
        id: "jrn-1",
        title: "Rule of Life & Daily Examen",
        subtitle: "Winter rhythm of prayer, work, and hospitality",
        preview: "Begin before screens with Psalm 23.",
        updatedLabel: "Just now",
      },
      {
        id: "jrn-2",
        title: "Matthew 5 Kingdom Practices",
        subtitle: null,
        preview: "Faithfulness in hidden tasks.",
        updatedLabel: "Yesterday",
      },
    ],
    activeJournal: {
      id: "jrn-1",
      title: "Rule of Life & Daily Examen",
      subtitle: "Winter rhythm of prayer, work, and hospitality",
      contentHtml: "<h2>Morning Anchor</h2><p>Begin before screens.</p>",
      updatedLabel: "Just now",
    },
  };
}

function makeRecordedJournalActions(calls: string[]): JournalsDeskActions {
  return {
    selectJournal: (id) => calls.push(`select:${id}`),
    createJournal: () => calls.push("create"),
    updateJournalTitle: () => {},
    updateJournalSubtitle: () => {},
    updateJournalContent: () => {},
    deleteJournal: () => {},
    openSessions: () => calls.push("openSessions"),
    openLibrary: () => calls.push("openLibrary"),
    openAdmin: () => calls.push("openAdmin"),
  };
}

describe("JournalsDeskFeature", () => {
  it("throws descriptive errors when rendered outside JournalsDeskContext or JournalsDeskActionsContext", async () => {
    await expect(renderHook(() => useJournalsDesk())).rejects.toThrow(
      "useJournalsDesk must be used inside a <JournalsDeskContext> provider",
    );
    await expect(renderHook(() => useJournalsDeskActions())).rejects.toThrow(
      "useJournalsDeskActions must be used inside a <JournalsDeskActionsContext> provider",
    );
  });

  it("renders desktop journal editor with subtitle, switcher, save states, delete action, and passes axe", async () => {
    await page.viewport(1280, 800);

    const calls: string[] = [];

    function DesktopHarness() {
      const [title, setTitle] = useState("Rule of Life & Daily Examen");
      const [subtitle, setSubtitle] = useState(
        "Winter rhythm of prayer, work, and hospitality",
      );
      const [saveState, setSaveState] = useState<WorkspaceSaveState>("saved");
      const base = makeBaseJournalsContract();

      const state: JournalsDeskContract = {
        ...base,
        saveState,
        activeJournal: base.activeJournal
          ? {
              ...base.activeJournal,
              title,
              subtitle,
            }
          : null,
      };

      const actions: JournalsDeskActions = {
        selectJournal: (id) => calls.push(`select:${id}`),
        createJournal: () => calls.push("create"),
        updateJournalTitle: (id, next) => {
          calls.push(`title:${id}:${next}`);
          setTitle(next);
          setSaveState("unsaved");
        },
        updateJournalSubtitle: (id, next) => {
          calls.push(`subtitle:${id}:${next}`);
          setSubtitle(next);
          setSaveState("saving");
        },
        updateJournalContent: (id) => {
          calls.push(`content:${id}`);
          setSaveState("error");
        },
        deleteJournal: (id) => calls.push(`delete:${id}`),
        openSessions: () => calls.push("openSessions"),
        openLibrary: () => calls.push("openLibrary"),
        openAdmin: () => calls.push("openAdmin"),
      };

      return (
        <TukeStyleProvider>
          <JournalsDeskContext value={state}>
            <JournalsDeskActionsContext value={actions}>
              <JournalsDeskFeature />
            </JournalsDeskActionsContext>
          </JournalsDeskContext>
        </TukeStyleProvider>
      );
    }

    const screen = await render(<DesktopHarness />);

    await expect
      .element(screen.getByRole("heading", { name: "Journals" }))
      .toBeVisible();
    await expect.element(screen.getByText("Updated Just now")).toBeVisible();
    await expect.element(screen.getByText("Saved")).toBeVisible();

    const journalsNav = screen.getByRole("button", { name: "Journals" });
    await expect.element(journalsNav).toHaveAttribute("aria-current", "page");
    await expect
      .element(
        screen.getByRole("button", { name: /Rule of Life & Daily Examen/u }),
      )
      .toHaveAttribute("aria-current", "true");

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    expect(calls).toContain("openSessions");

    await userEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(calls).toContain("openLibrary");

    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    expect(calls).toContain("openAdmin");

    await userEvent.click(screen.getByRole("button", { name: "New journal" }));
    expect(calls).toContain("create");

    await userEvent.click(
      screen.getByRole("button", { name: /Matthew 5 Kingdom Practices/u }),
    );
    expect(calls).toContain("select:jrn-2");

    const titleInput = screen.getByRole("textbox", { name: "Journal title" });
    await userEvent.type(titleInput, "!");
    expect(calls.some((c) => c.startsWith("title:jrn-1:"))).toBe(true);
    await expect.element(screen.getByText("Editing...")).toBeVisible();

    const subInput = screen.getByRole("textbox", { name: "Journal subtitle" });
    await userEvent.type(subInput, "!");
    expect(calls.some((c) => c.startsWith("subtitle:jrn-1:"))).toBe(true);
    await expect.element(screen.getByText("Saving...")).toBeVisible();

    const bodyBox = screen.getByRole("textbox", { name: "Journal body" });
    await userEvent.click(bodyBox);
    await userEvent.type(bodyBox, " Amen.");
    expect(calls).toContain("content:jrn-1");
    await expect.element(screen.getByText("Save failed")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(calls).toContain("delete:jrn-1");

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });

  it("renders loading, empty, and error alert states on narrow viewports", async () => {
    await page.viewport(390, 844);

    const calls: string[] = [];
    const actions = makeRecordedJournalActions(calls);

    const wrap = (state: JournalsDeskContract) => (
      <TukeStyleProvider>
        <JournalsDeskContext value={state}>
          <JournalsDeskActionsContext value={actions}>
            <JournalsDeskFeature />
          </JournalsDeskActionsContext>
        </JournalsDeskContext>
      </TukeStyleProvider>
    );

    const screen = await render(
      wrap({
        journals: [],
        activeJournal: null,
        isLoading: true,
        isCreating: false,
        isDeleting: false,
        saveState: "saved",
        errorMessage: null,
      }),
    );

    await expect.element(screen.getByText("Loading journal...")).toBeVisible();

    await screen.rerender(
      wrap({
        journals: [],
        activeJournal: null,
        isLoading: false,
        isCreating: false,
        isDeleting: false,
        saveState: "saved",
        errorMessage: "Could not load journals.",
      }),
    );

    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not load journals.");
    await expect
      .element(
        screen.getByRole("heading", { name: "Start a personal journal" }),
      )
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Create journal" }),
    );
    expect(calls).toContain("create");
  });

  async function renderMobileJournalsDesk(
    state: JournalsDeskContract,
    calls: string[],
  ) {
    await page.viewport(390, 844);
    return render(
      <TukeStyleProvider>
        <JournalsDeskContext value={state}>
          <JournalsDeskActionsContext value={makeRecordedJournalActions(calls)}>
            <JournalsDeskFeature />
          </JournalsDeskActionsContext>
        </JournalsDeskContext>
      </TukeStyleProvider>,
    );
  }

  it("renders mobile drawer interactions cleanly and passes axe", async () => {
    const calls: string[] = [];
    const base = makeBaseJournalsContract();
    const state: JournalsDeskContract = {
      ...base,
      activeJournal: base.activeJournal
        ? { ...base.activeJournal, subtitle: null }
        : null,
    };

    const screen = await renderMobileJournalsDesk(state, calls);

    await expect
      .element(screen.getByRole("textbox", { name: "Journal subtitle" }))
      .toHaveValue("");

    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(screen.getByRole("button", { name: "New journal" }));
    expect(calls.filter((c) => c === "create").length).toBe(1);

    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Matthew 5 Kingdom Practices/u }),
    );
    expect(calls).toContain("select:jrn-2");

    const results = await axe.run(document.body);
    expect(results.violations).toEqual([]);
  });

  it("switches to Sessions and Library from the mobile navigation drawer", async () => {
    const calls: string[] = [];
    const screen = await renderMobileJournalsDesk(
      makeBaseJournalsContract(),
      calls,
    );

    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    expect(calls).toContain("openSessions");

    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(calls).toContain("openLibrary");
  });
});
