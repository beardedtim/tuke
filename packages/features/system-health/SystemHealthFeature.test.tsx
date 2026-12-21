import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  badgePaletteFor,
  type SystemHealthActions,
  SystemHealthActionsContext,
  SystemHealthContext,
  type SystemHealthContract,
  SystemHealthFeature,
  useSystemHealth,
  useSystemHealthActions,
} from "./SystemHealthFeature";

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

describe("SystemHealthFeature", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useSystemHealth())).rejects.toThrow(
      "useSystemHealth must be used inside a <SystemHealthContext> provider",
    );
    await expect(renderHook(() => useSystemHealthActions())).rejects.toThrow(
      "useSystemHealthActions must be used inside a <SystemHealthActionsContext> provider",
    );
  });

  it("maps health check states to semantic badge palettes and renders system health checks", async () => {
    expect(badgePaletteFor("ok")).toBe("green");
    expect(badgePaletteFor("degraded")).toBe("orange");
    expect(badgePaletteFor("offline")).toBe("red");
    expect(badgePaletteFor("checking")).toBe("gray");

    let refreshed = 0;
    let navigatedBack = 0;

    const state: SystemHealthContract = {
      apiStatus: "ok",
      isRefreshing: false,
      lastCheckedLabel: "just now",
      checks: [
        {
          id: "api",
          label: "API process",
          detail: "GET /.well-known/healthy",
          status: "ok",
          statusLabel: "Healthy",
          latencyMs: 12,
        },
        {
          id: "db",
          label: "ParadeDB readiness",
          detail: "GET /.well-known/ready",
          status: "degraded",
          statusLabel: "Unavailable",
          latencyMs: null,
        },
        {
          id: "pwa",
          label: "PWA offline shell",
          detail: "Service worker controller",
          status: "offline",
          statusLabel: "Offline",
        },
      ],
    };

    const actions: SystemHealthActions = {
      refresh: () => {
        refreshed++;
      },
      navigateToSessions: () => {
        navigatedBack++;
      },
    };

    const screen = await render(
      <TukeStyleProvider>
        <SystemHealthContext value={state}>
          <SystemHealthActionsContext value={actions}>
            <SystemHealthFeature />
          </SystemHealthActionsContext>
        </SystemHealthContext>
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("API: ok")).toBeVisible();
    await expect
      .element(screen.getByText(/Last checked just now\./u))
      .toBeVisible();
    await expect.element(screen.getByText("12 ms")).toBeVisible();
    await expect.element(screen.getByText("ParadeDB readiness")).toBeVisible();
    expect(screen.container.textContent).not.toContain("null ms");

    await userEvent.click(
      screen.getByRole("button", { name: "Refresh status" }),
    );
    expect(refreshed).toBe(1);

    await userEvent.click(
      screen.getByRole("button", { name: "Back to sessions" }),
    );
    expect(navigatedBack).toBe(1);

    await screen.rerender(
      <TukeStyleProvider>
        <SystemHealthContext
          value={{
            ...state,
            apiStatus: "checking",
            isRefreshing: true,
            lastCheckedLabel: null,
          }}
        >
          <SystemHealthActionsContext value={actions}>
            <SystemHealthFeature />
          </SystemHealthActionsContext>
        </SystemHealthContext>
      </TukeStyleProvider>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Checking..." }))
      .toBeDisabled();
    expect(screen.container.textContent).not.toContain("Last checked");

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
