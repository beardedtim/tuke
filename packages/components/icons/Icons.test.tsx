import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  CloseGlyph,
  DocumentGlyph,
  MoonGlyph,
  PlusGlyph,
  SendGlyph,
  SidebarGlyph,
  StopGlyph,
  SunGlyph,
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
      </div>,
    );

    const svgs = screen.container.querySelectorAll("svg");
    expect(svgs.length).toBe(8);
    for (const svg of svgs) {
      expect(svg.getAttribute("aria-hidden")).toBe("true");
      expect(svg.getAttribute("focusable")).toBe("false");
    }
    expect(svgs[0]?.getAttribute("width")).toBe("16");
    expect(svgs[1]?.getAttribute("width")).toBe("20");
  });
});
