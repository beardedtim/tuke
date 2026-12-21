import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { TukeStyleProvider } from "../tuke-style-provider/TukeStyleProvider";
import { ThemeToggleButton } from "./ThemeToggleButton";

beforeEach(() => {
  window.localStorage.setItem("theme", "light");
  document.documentElement.classList.remove("dark");
});

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

describe("ThemeToggleButton", () => {
  it("toggles between light and dark themes and updates its accessible label", async () => {
    const screen = await render(
      <TukeStyleProvider>
        <ThemeToggleButton />
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("button", { name: "Dark mode" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Dark mode" }));
    await expect
      .element(screen.getByRole("button", { name: "Light mode" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Light mode" }));
    await expect
      .element(screen.getByRole("button", { name: "Dark mode" }))
      .toBeVisible();
  });
});
