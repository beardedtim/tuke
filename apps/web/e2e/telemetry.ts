import { writeProofJson } from "./proof-artifacts.ts";

const GRAFANA_URL = process.env.GRAFANA_URL ?? "http://localhost:3000";
const ALLOY_URL = process.env.ALLOY_URL ?? "http://localhost:12345";

interface OtlpAttribute {
  readonly key: string;
  readonly value?: {
    readonly stringValue?: string;
    readonly intValue?: string;
    readonly boolValue?: boolean;
  };
}

interface OtlpSpan {
  readonly spanId: string;
  readonly name: string;
  readonly status?: {
    readonly code?: number | string;
    readonly message?: string;
  };
}

interface TempoTraceResponse {
  readonly batches?: ReadonlyArray<{
    readonly resource?: {
      readonly attributes?: ReadonlyArray<OtlpAttribute>;
    };
    readonly scopeSpans?: ReadonlyArray<{
      readonly spans?: ReadonlyArray<OtlpSpan>;
    }>;
  }>;
}

interface LokiQueryRangeResponse {
  readonly status?: string;
  readonly data?: {
    readonly result?: ReadonlyArray<{
      readonly stream: Readonly<Record<string, string>>;
      readonly values: ReadonlyArray<readonly [string, string]>;
    }>;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function extractTraceIdFromTraceparent(
  traceparent: string | undefined,
): string | undefined {
  if (!traceparent) return undefined;
  const match = /^00-(?<traceId>[0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/iu.exec(
    traceparent.trim(),
  );
  return match?.groups?.traceId?.toLowerCase();
}

export async function waitForObservabilityStack(
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const targets = [
    { name: "Grafana", url: `${GRAFANA_URL}/api/health` },
    { name: "Alloy", url: `${ALLOY_URL}/-/ready` },
    {
      name: "Loki (via Grafana)",
      url: `${GRAFANA_URL}/api/datasources/proxy/uid/loki/loki/api/v1/labels`,
    },
    {
      name: "Tempo (via Grafana)",
      url: `${GRAFANA_URL}/api/datasources/proxy/uid/tempo/api/echo`,
    },
  ];

  const failures = new Map<string, string>();

  while (Date.now() < deadline) {
    failures.clear();
    await Promise.all(
      targets.map(async (target) => {
        try {
          const res = await fetch(target.url);
          if (!res.ok) {
            failures.set(target.name, `HTTP ${res.status}`);
          }
        } catch (err) {
          failures.set(
            target.name,
            err instanceof Error ? err.message : String(err),
          );
        }
      }),
    );

    if (failures.size === 0) {
      return;
    }
    await sleep(500);
  }

  const summary = Array.from(
    failures.entries(),
    ([name, reason]) => `${name}: ${reason}`,
  ).join("; ");
  throw new Error(
    `Observability stack not ready after ${timeoutMs}ms (${summary}). Start backing services with "task services:up" or run "task verify:e2e".`,
  );
}

export interface DistributedTraceSummary {
  readonly traceId: string;
  readonly services: ReadonlySet<string>;
  readonly spanNames: readonly string[];
  readonly errorSpans: readonly string[];
  readonly rawBody?: TempoTraceResponse;
}

export async function waitForDistributedTrace(
  traceId: string,
  requiredServices: readonly string[],
  timeoutMs = 20_000,
  options?: { readonly artifactRelPath?: string },
): Promise<DistributedTraceSummary> {
  const deadline = Date.now() + timeoutMs;
  const url = `${GRAFANA_URL}/api/datasources/proxy/uid/tempo/api/traces/${traceId}`;
  let lastSummary: DistributedTraceSummary = {
    traceId,
    services: new Set(),
    spanNames: [],
    errorSpans: [],
  };

  while (Date.now() < deadline) {
    const res = await fetch(url);
    if (res.ok) {
      const body = (await res.json()) as TempoTraceResponse;
      const services = new Set<string>();
      const spanNames: string[] = [];
      const errorSpans: string[] = [];

      for (const batch of body.batches ?? []) {
        const svc =
          batch.resource?.attributes?.find((a) => a.key === "service.name")
            ?.value?.stringValue ?? "unknown_service";
        services.add(svc);

        for (const scopeSpan of batch.scopeSpans ?? []) {
          for (const span of scopeSpan.spans ?? []) {
            spanNames.push(`${svc}:${span.name}`);
            const code = span.status?.code;
            if (code === 2 || code === "STATUS_CODE_ERROR") {
              errorSpans.push(
                `${svc}:${span.name} (${span.status?.message ?? "error"})`,
              );
            }
          }
        }
      }

      lastSummary = { traceId, services, spanNames, errorSpans, rawBody: body };
      if (requiredServices.every((svc) => services.has(svc))) {
        writeProofJson(
          options?.artifactRelPath ?? `telemetry/tempo-${traceId}.json`,
          body,
        );
        return lastSummary;
      }
    }
    await sleep(400);
  }

  throw new Error(
    `Timed out waiting for trace ${traceId} to include [${requiredServices.join(", ")}]; found services: [${Array.from(lastSummary.services).join(", ")}]`,
  );
}

export async function waitForLokiLogs(options: {
  readonly query: string;
  readonly startMs: number;
  readonly minLines?: number;
  readonly timeoutMs?: number;
  readonly artifactRelPath?: string;
}): Promise<readonly string[]> {
  const minLines = options.minLines ?? 1;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const deadline = Date.now() + timeoutMs;
  const startNs = `${BigInt(Math.max(0, options.startMs - 2_000)) * 1_000_000n}`;
  let lastBody: LokiQueryRangeResponse | undefined;

  while (Date.now() < deadline) {
    const endNs = `${BigInt(Date.now() + 2_000) * 1_000_000n}`;
    const params = new URLSearchParams({
      query: options.query,
      start: startNs,
      end: endNs,
      limit: "100",
    });
    const res = await fetch(
      `${GRAFANA_URL}/api/datasources/proxy/uid/loki/loki/api/v1/query_range?${params.toString()}`,
    );
    if (res.ok) {
      const body = (await res.json()) as LokiQueryRangeResponse;
      lastBody = body;
      const lines = (body.data?.result ?? []).flatMap((stream) =>
        stream.values.map(([, line]) => line),
      );
      if (lines.length >= minLines) {
        if (options.artifactRelPath) {
          writeProofJson(options.artifactRelPath, {
            query: options.query,
            response: body,
          });
        }
        return lines;
      }
    }
    await sleep(400);
  }

  if (minLines === 0) {
    if (options.artifactRelPath) {
      writeProofJson(options.artifactRelPath, {
        query: options.query,
        response: lastBody ?? { status: "success", data: { result: [] } },
      });
    }
    return [];
  }

  throw new Error(
    `Timed out waiting for at least ${minLines} Loki log line(s) matching ${options.query}`,
  );
}
