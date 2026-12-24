import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import {
  Button,
  Heading,
  Text,
  TukeStyleProvider,
  toaster,
  useTheme,
} from "../index";

function ThemeProbe() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <main>
      <Heading size="xl">tuke components</Heading>
      <Text data-testid="theme-value">{resolvedTheme ?? "pending"}</Text>
      <Button onClick={() => setTheme("light")}>Set light</Button>
      <Button onClick={() => setTheme("dark")}>Set dark</Button>
      <Button
        onClick={() => {
          toaster.create({
            id: "probe-toast",
            title: "Goal saved",
            description: "Your focus has been updated.",
            type: "info",
          });
        }}
      >
        Notify
      </Button>
    </main>
  );
}

describe("TukeStyleProvider", () => {
  it("provides Chakra styling, theme switching, Toaster notifications, and passes axe WCAG checks in light and dark modes", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <ThemeProbe />
      </TukeStyleProvider>,
    );

    await screen.getByRole("button", { name: "Set light" }).click();
    await expect
      .element(screen.getByTestId("theme-value"))
      .toHaveTextContent("light");

    const lightAxe = await axe.run(screen.container);
    expect(lightAxe.violations).toEqual([]);

    await screen.getByRole("button", { name: "Set dark" }).click();
    await expect
      .element(screen.getByTestId("theme-value"))
      .toHaveTextContent("dark");

    await screen.getByRole("button", { name: "Notify" }).click();
    await expect.element(screen.getByText("Goal saved")).toBeVisible();
    await expect
      .element(screen.getByText("Your focus has been updated."))
      .toBeVisible();
    await expect
      .poll(() => {
        const toastRoot = document.getElementById("toast:probe-toast");
        return toastRoot ? Number(getComputedStyle(toastRoot).opacity) : 0;
      })
      .toBe(1);

    const darkAxe = await axe.run(document.body);
    expect(darkAxe.violations).toEqual([]);
  });
});
