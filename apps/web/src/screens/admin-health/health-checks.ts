import type { HealthCheckState, SystemHealthCheckItem } from "@tuke/features";

export interface HealthProbeSnapshot {
  readonly apiStatus: "checking" | "ok" | "offline";
  readonly apiLatencyMs: number | null;
  readonly dbStatus: HealthCheckState;
  readonly dbLatencyMs: number | null;
}

export interface BrowserRuntimeSignals {
  readonly isOnline: boolean;
  readonly hasSwController: boolean;
  readonly hasFaro: boolean;
}

export function resolveDbStatus(
  apiOk: boolean,
  dbOk: boolean,
): HealthCheckState {
  if (dbOk) {
    return "ok";
  }
  return apiOk ? "degraded" : "offline";
}

function apiStatusLabel(status: "checking" | "ok" | "offline"): string {
  switch (status) {
    case "ok":
      return "Healthy";
    case "checking":
      return "Checking";
    case "offline":
      return "Offline";
  }
}

function dbStatusLabel(status: HealthCheckState): string {
  switch (status) {
    case "ok":
      return "Ready";
    case "checking":
      return "Checking";
    case "degraded":
      return "Unavailable";
    case "offline":
      return "Offline";
  }
}

export function buildAdminHealthChecks(
  probe: HealthProbeSnapshot,
  signals: BrowserRuntimeSignals,
): ReadonlyArray<SystemHealthCheckItem> {
  const pwaCheck: SystemHealthCheckItem = !signals.isOnline
    ? {
        id: "pwa-shell",
        label: "Browser & PWA runtime",
        status: "offline",
        statusLabel: "Offline",
        detail: signals.hasSwController
          ? "Browser offline; precached PWA service worker is serving the app shell"
          : "Browser reports no network connection",
      }
    : {
        id: "pwa-shell",
        label: "Browser & PWA runtime",
        status: "ok",
        statusLabel: signals.hasSwController ? "Online (PWA active)" : "Online",
        detail: signals.hasSwController
          ? "Network connected and Workbox service worker is active"
          : "Network connected (service worker not active in dev mode)",
      };

  return [
    {
      id: "api-healthy",
      label: "API process",
      detail: "Liveness probe (GET /.well-known/healthy)",
      status: probe.apiStatus,
      statusLabel: apiStatusLabel(probe.apiStatus),
      latencyMs: probe.apiLatencyMs,
    },
    {
      id: "db-ready",
      label: "ParadeDB readiness",
      detail: "PostgreSQL query probe (GET /.well-known/ready)",
      status: probe.dbStatus,
      statusLabel: dbStatusLabel(probe.dbStatus),
      latencyMs: probe.dbLatencyMs,
    },
    pwaCheck,
    {
      id: "telemetry",
      label: "Observability collector",
      detail: signals.hasFaro
        ? "Grafana Faro RUM & OTLP trace propagation enabled"
        : "VITE_FARO_URL not configured",
      status: signals.hasFaro ? "ok" : "degraded",
      statusLabel: signals.hasFaro ? "Configured" : "Disabled",
    },
  ];
}
