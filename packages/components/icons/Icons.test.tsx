import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  BookOpenGlyph,
  ChevronLeftGlyph,
  ChevronRightGlyph,
  CloseGlyph,
  DocumentGlyph,
  ListTreeGlyph,
  MoonGlyph,
  NotebookGlyph,
  PlusGlyph,
  QuoteGlyph,
  SearchGlyph,
  SendGlyph,
  SidebarGlyph,
  StopGlyph,
  SunGlyph,
  TrashGlyph,
} from "./Icons";

describe("Icons", () => {
  it("renders decorative SVG glyphs with aria-hidden and configurable size", async () => {
    const screen = await render(
      <div>
        <PlusGlyph />
        <SidebarGlyph size={20} />
        <DocumentGlyph />
        <CloseGlyph />
        <SendGlyph />
        <StopGlyph />
        <SunGlyph />
        <MoonGlyph />
        <NotebookGlyph />
        <TrashGlyph size={18} />
        <BookOpenGlyph />
        <SearchGlyph />
        <QuoteGlyph />
        <ChevronLeftGlyph />
        <ChevronRightGlyph />
        <ListTreeGlyph size={14} />
      </div>,
    );

    const svgs = screen.container.querySelectorAll("svg");
    expect(svgs.length).toBe(16);
    for (const svg of svgs) {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("focusable")).toBe("false");
    }
    expect(svgs[0]?.getAttribute("width")).toBe("16");
    expect(svgs[1]?.getAttribute("width")).toBe("20");
    expect(svgs[9]?.getAttribute("width")).toBe("18");
    expect(svgs[15]?.getAttribute("width")).toBe("14");
  });
});
