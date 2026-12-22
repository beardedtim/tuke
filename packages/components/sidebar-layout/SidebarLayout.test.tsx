import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { NotebookGlyph } from "../icons/Icons";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import {
  SidebarItemButton,
  SidebarLayout,
  type SidebarNavItem,
  SidebarPrimaryButton,
} from "./SidebarLayout";

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

describe("SidebarLayout", () => {
  it("renders desktop sidebar, primary nav switcher, selectable list cards, footer action, optional aside, and passes axe", async () => {
    await page.viewport(1280, 800);

    const events: string[] = [];

    function DesktopHarness() {
      const [activeNav, setActiveNav] = useState<"inbox" | "library">("inbox");
      const [activeItem, setActiveItem] = useState("item-1");
      const [asideOpen, setAsideOpen] = useState(true);

      const navItems: readonly SidebarNavItem[] = [
        {
          id: "inbox",
          label: "Inbox",
          isActive: activeNav === "inbox",
          onSelect: () => {
            events.push("nav:inbox");
            setActiveNav("inbox");
          },
        },
        {
          id: "library",
          label: "Library",
          icon: <NotebookGlyph size={14} />,
          isActive: activeNav === "library",
          onSelect: () => {
            events.push("nav:library");
            setActiveNav("library");
          },
        },
      ];

      return (
        <TukeStyleProvider>
          <SidebarLayout
            brandTitle="studio"
            navItems={navItems}
            mobileTriggerLabel="Menu"
            mobileDrawerTitle="Menu"
            mobileCloseLabel="Close menu"
            footerLabel="Diagnostics"
            onFooterAction={() => events.push("footer")}
            isAsideOpen={asideOpen}
            asideContent={<div>Aside inspector content</div>}
            sidebarContent={
              <div>
                <SidebarPrimaryButton
                  label="Create entry"
                  onClick={() => events.push("create")}
                />
                <SidebarItemButton
                  isActive={activeItem === "item-1"}
                  onClick={() => setActiveItem("item-1")}
                >
                  First entry
                </SidebarItemButton>
                <SidebarItemButton
                  isActive={activeItem === "item-2"}
                  onClick={() => setActiveItem("item-2")}
                >
                  Second entry
                </SidebarItemButton>
              </div>
            }
          >
            <div>
              <p>Main canvas area</p>
              <button
                type="button"
                onClick={() => setAsideOpen((prev) => !prev)}
              >
                Toggle inspector
              </button>
            </div>
          </SidebarLayout>
        </TukeStyleProvider>
      );
    }

    const screen = await render(<DesktopHarness />);

    await expect
      .element(screen.getByRole("heading", { name: "studio" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Aside inspector content"))
      .toBeVisible();

    const inboxNav = screen.getByRole("button", { name: "Inbox" });
    const libraryNav = screen.getByRole("button", { name: "Library" });
    await expect.element(inboxNav).toHaveAttribute("aria-current", "page");
    expect(libraryNav.element().getAttribute("aria-current")).toBeNull();

    await userEvent.click(libraryNav);
    expect(events).toContain("nav:library");
    await expect.element(libraryNav).toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Create entry" }));
    expect(events).toContain("create");

    const firstCard = screen.getByRole("button", { name: "First entry" });
    const secondCard = screen.getByRole("button", { name: "Second entry" });
    await expect.element(firstCard).toHaveAttribute("aria-current", "true");
    expect(secondCard.element().getAttribute("aria-current")).toBeNull();
    await userEvent.click(secondCard);
    await expect.element(secondCard).toHaveAttribute("aria-current", "true");

    await userEvent.click(screen.getByRole("button", { name: "Diagnostics" }));
    expect(events).toContain("footer");

    await userEvent.click(
      screen.getByRole("button", { name: "Toggle inspector" }),
    );
    expect(screen.container.textContent).not.toContain(
      "Aside inspector content",
    );

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });

  it("opens and closes mobile sidebar and aside drawers on narrow viewports and passes axe", async () => {
    await page.viewport(390, 844);

    const events: string[] = [];

    function MobileHarness() {
      const [asideOpen, setAsideOpen] = useState(false);

      return (
        <TukeStyleProvider>
          <SidebarLayout
            navItems={[
              {
                id: "primary",
                label: "Primary",
                isActive: true,
                onSelect: () => events.push("primary"),
              },
              {
                id: "archive",
                label: "Archive",
                isActive: false,
                onSelect: () => events.push("archive"),
              },
            ]}
            mobileTriggerLabel="Browse"
            mobileDrawerTitle="Browse items"
            mobileCloseLabel="Close browse"
            footerLabel="System status"
            onFooterAction={() => events.push("status")}
            asideTitle="Inspector"
            isAsideOpen={asideOpen}
            onAsideOpenChange={setAsideOpen}
            asideContent={
              <div>
                <p>Mobile inspector sheet</p>
                <button type="button" onClick={() => setAsideOpen(false)}>
                  Dismiss sheet
                </button>
              </div>
            }
            sidebarContent={<div>Drawer list body</div>}
          >
            <div>
              <button type="button" onClick={() => setAsideOpen(true)}>
                Open sheet
              </button>
            </div>
          </SidebarLayout>
        </TukeStyleProvider>
      );
    }

    const screen = await render(<MobileHarness />);

    await userEvent.click(screen.getByRole("button", { name: "Browse" }));
    await expect.element(screen.getByText("Drawer list body")).toBeVisible();

    const drawerResults = await axe.run(document.body);
    expect(drawerResults.violations).toEqual([]);

    // Clicking a nav item closes the mobile drawer and fires onSelect
    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(events).toContain("archive");

    // Reopen and close via close button
    await userEvent.click(screen.getByRole("button", { name: "Browse" }));
    await userEvent.click(screen.getByRole("button", { name: "Close browse" }));

    // Reopen and trigger footer action
    await userEvent.click(screen.getByRole("button", { name: "Browse" }));
    await userEvent.click(
      screen.getByRole("button", { name: "System status" }),
    );
    expect(events).toContain("status");

    // Open and dismiss right-hand mobile sheet via Escape (onAsideOpenChange)
    await userEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    await expect
      .element(screen.getByText("Mobile inspector sheet"))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(screen.getByRole("button", { name: "Open sheet" }))
      .toBeVisible();

    // Live resize to desktop and back to mobile exercises viewport listener
    await page.viewport(1280, 800);
    await expect
      .element(screen.getByRole("navigation", { name: "Primary navigation" }))
      .toBeVisible();
    await page.viewport(390, 844);
    await expect
      .element(screen.getByRole("button", { name: "Browse" }))
      .toBeVisible();
  });

  it("renders minimal SidebarLayout without optional navItems, footer, or aside", async () => {
    await page.viewport(1280, 800);

    const screen = await render(
      <TukeStyleProvider>
        <SidebarLayout
          mobileTriggerLabel="Menu"
          mobileDrawerTitle="Menu"
          mobileCloseLabel="Close menu"
          sidebarContent={<div>Minimal sidebar</div>}
        >
          <div>Minimal main content</div>
        </SidebarLayout>
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("heading", { name: "tuke" }))
      .toBeVisible();
    await expect.element(screen.getByText("Minimal sidebar")).toBeVisible();
    await expect
      .element(screen.getByText("Minimal main content"))
      .toBeVisible();
    expect(screen.container.querySelector("nav")).toBeNull();
  });
});
