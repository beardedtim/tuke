import { flushSync } from "react-dom";
import { type AroundNavHandler, Redirect, Route, Router, Switch } from "wouter";
import type { ApiRuntime } from "./api";
import { AdminHealthScreen } from "./screens/admin-health/AdminHealthScreen";
import { JournalsDeskScreen } from "./screens/journals-desk/JournalsDeskScreen";
import { SessionsDeskScreen } from "./screens/sessions-desk/SessionsDeskScreen";
import { AppShell } from "./shell/AppShell";

export function decodeRouteParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function buildSessionPath(sessionId: string): string {
  return `/sessions/${encodeURIComponent(sessionId)}`;
}

export function buildJournalPath(journalId: string): string {
  return `/journals/${encodeURIComponent(journalId)}`;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface ViewTransitionNavDeps {
  readonly isTopWindow?: () => boolean;
}

export function makeViewTransitionAroundNav(
  deps?: ViewTransitionNavDeps,
): AroundNavHandler {
  const checkTopWindow =
    deps?.isTopWindow ?? (() => window.self === window.top);

  return (navigate, to, options) => {
    if (
      options?.transition === false ||
      prefersReducedMotion() ||
      !checkTopWindow() ||
      typeof document.startViewTransition !== "function"
    ) {
      navigate(to, options);
      return;
    }

    document.startViewTransition(() => {
      flushSync(() => {
        navigate(to, options);
      });
    });
  };
}

const viewTransitionAroundNav: AroundNavHandler = makeViewTransitionAroundNav();

export interface AppRoutesProps {
  readonly runtime: ApiRuntime;
}

export function AppRoutes({ runtime }: AppRoutesProps) {
  return (
    <Router aroundNav={viewTransitionAroundNav}>
      <AppShell>
        <Switch>
          <Route path="/admin">
            <AdminHealthScreen runtime={runtime} />
          </Route>
          <Route path="/journals/:journalId">
            <JournalsDeskScreen runtime={runtime} />
          </Route>
          <Route path="/journals">
            <JournalsDeskScreen runtime={runtime} />
          </Route>
          <Route path="/sessions/:sessionId">
            <SessionsDeskScreen runtime={runtime} />
          </Route>
          <Route path="/sessions">
            <SessionsDeskScreen runtime={runtime} />
          </Route>
          <Route path="/">
            <SessionsDeskScreen runtime={runtime} />
          </Route>
          <Route>
            <Redirect to="/" replace />
          </Route>
        </Switch>
      </AppShell>
    </Router>
  );
}
