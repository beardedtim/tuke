import type { SVGProps } from "react";

export interface GlyphProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

function SvgBase({ size = 16, children, ...rest }: GlyphProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function PlusGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M12 5v14M5 12h14" />
    </SvgBase>
  );
}

export function SidebarGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </SvgBase>
  );
}

export function DocumentGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </SvgBase>
  );
}

export function CloseGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M18 6 6 18M6 6l12 12" />
    </SvgBase>
  );
}

export function SendGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M5 12h13M13 6l6 6-6 6" />
    </SvgBase>
  );
}

export function StopGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
    </SvgBase>
  );
}

export function SunGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </SvgBase>
  );
}

export function MoonGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </SvgBase>
  );
}

export function NotebookGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M9 3v18M3 8h2M3 12h2M3 16h2M12 8h4M12 12h4" />
    </SvgBase>
  );
}

export function TrashGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 7h16M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6" />
    </SvgBase>
  );
}

export function BookOpenGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H10a3 3 0 0 1 2 1 3 3 0 0 1 2-1h5.5A2.5 2.5 0 0 1 22 5.5v13a2.5 2.5 0 0 1-2.5 2.5H14a2 2 0 0 0-2 2 2 2 0 0 0-2-2H4.5A2.5 2.5 0 0 1 2 18.5z" />
      <path d="M12 4v17" />
    </SvgBase>
  );
}

export function SearchGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </SvgBase>
  );
}

export function QuoteGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M10 7H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v2a3 3 0 0 1-3 3" />
      <path d="M20 7h-4a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h2v2a3 3 0 0 1-3 3" />
    </SvgBase>
  );
}

export function ChevronLeftGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="m15 18-6-6 6-6" />
    </SvgBase>
  );
}

export function ChevronRightGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="m9 18 6-6-6-6" />
    </SvgBase>
  );
}

export function ListTreeGlyph(props: GlyphProps) {
  return (
    <SvgBase {...props}>
      <path d="M4 6h16M4 12h10M10 18h10M4 12v6h4" />
    </SvgBase>
  );
}
