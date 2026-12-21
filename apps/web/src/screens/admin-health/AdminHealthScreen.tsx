import { useStableActions } from "@tuke/components";
import {
  SystemHealthActionsContext,
  SystemHealthContext,
  type SystemHealthContract,
  SystemHealthFeature,
} from "@tuke/features";
import { useCallback, useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ApiClient, type ApiRuntime } from "../../api";
import {
  buildAdminHealthChecks,
  type HealthProbeSnapshot,
  resolveDbStatus,
} from "./health-checks";

export interface AdminHealthScreenProps {
  readonly runtime: ApiRuntime;
}

interface ProbeState extends HealthProbeSnapshot {
  readonly isRefreshing: boolean;
  readonly lastCheckedTime: string | null;
}

const INITIAL_PROBE: ProbeState = {
  apiStatus: "checking",
  apiLatencyMs: null,
  dbStatus: "checking",
  dbLatencyMs: null,
  isRefreshing: true,
  lastCheckedTime: null,
};

export function AdminHealthScreen({ runtime }: AdminHealthScreenProps) {
  const [, setLocation] = useLocation();
  const [probe, setProbe] = useState<ProbeState>(INITIAL_PROBE);
  const [refreshTick, setRefreshTick] = useState(0);

  const triggerRefresh = useCallback(() => {
    setProbe((prev) => ({ ...prev, isRefreshing: true }));
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    void refreshTick;
    const controller = new AbortController();
    const startedApi = performance.now();

    const healthyPromise = runtime
      .runPromise(
        ApiClient.use((client) => client.healthy()),
        { signal: controller.signal },
      )
      .then(
        (res) => ({
          ok: res.status === "ok",
          latencyMs: Math.max(1, Math.round(performance.now() - startedApi)),
        }),
        () => ({ ok: false, latencyMs: null }),
      );

    const startedDb = performance.now();
    const readyPromise = runtime
      .runPromise(
        ApiClient.use((client) => client.ready()),
        { signal: controller.signal },
      )
      .then(
        (res) => ({
          ok: res.status === "ok",
          latencyMs: Math.max(1, Math.round(performance.now() - startedDb)),
        }),
        () => ({ ok: false, latencyMs: null }),
      );

    void Promise.all([healthyPromise, readyPromise]).then(([api, db]) => {
      if (controller.signal.aborted) {
        return;
      }
      setProbe({
        apiStatus: api.ok ? "ok" : "offline",
        apiLatencyMs: api.latencyMs,
        dbStatus: resolveDbStatus(api.ok, db.ok),
        dbLatencyMs: db.latencyMs,
        isRefreshing: false,
        lastCheckedTime: new Date().toISOString().slice(11, 19),
      });
    });

    return () => {
      controller.abort();
    };
  }, [runtime, refreshTick]);

  const contract: SystemHealthContract = {
    apiStatus: probe.apiStatus,
    isRefreshing: probe.isRefreshing,
    lastCheckedLabel: probe.lastCheckedTime,
    checks: buildAdminHealthChecks(probe, {
      isOnline: navigator.onLine,
      hasSwController:
        "serviceWorker" in navigator &&
        navigator.serviceWorker.controller !== null,
      hasFaro: Boolean(import.meta.env.VITE_FARO_URL),
    }),
  };

  const actions = useStableActions({
    refresh: triggerRefresh,
    navigateToSessions: () => {
      setLocation("/");
    },
  });

  return (
    <SystemHealthContext value={contract}>
      <SystemHealthActionsContext value={actions}>
        <SystemHealthFeature />
      </SystemHealthActionsContext>
    </SystemHealthContext>
  );
}
