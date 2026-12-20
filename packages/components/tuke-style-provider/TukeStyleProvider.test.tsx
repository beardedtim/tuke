import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { Button, Text, TukeStyleProvider, toaster, useTheme } from "../index";

function ThemeProbe() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <div>
      <Text data-testid="theme-value">{resolvedTheme ?? "pending"}</Text>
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
    </div>
  );
}

describe("TukeStyleProvider", () => {
  it("provides Chakra styling, theme switching, and Toaster notifications", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <ThemeProbe />
      </TukeStyleProvider>,
    );

    await screen.getByRole("button", { name: "Set dark" }).click();
    await expect
      .element(screen.getByTestId("theme-value"))
      .toHaveTextContent("dark");

    await screen.getByRole("button", { name: "Notify" }).click();
    await expect.element(screen.getByText("Goal saved")).toBeVisible();
    await expect
      .element(screen.getByText("Your focus has been updated."))
      .toBeVisible();
  });
});
