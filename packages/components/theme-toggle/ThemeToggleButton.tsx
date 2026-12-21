import { Button } from "@chakra-ui/react";
import { useTheme } from "next-themes";
import { MoonGlyph, SunGlyph } from "../icons/Icons";

export function ThemeToggleButton() {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      minH="34px"
      px="2.5"
      gap="1.5"
      flexShrink={0}
      onClick={() => setTheme(isDark ? "light" : "dark")}
    >
      {isDark ? <SunGlyph size={14} /> : <MoonGlyph size={14} />}
      {isDark ? "Light mode" : "Dark mode"}
    </Button>
  );
}
