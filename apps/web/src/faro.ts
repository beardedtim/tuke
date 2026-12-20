import { getWebInstrumentations, initializeFaro } from "@grafana/faro-web-sdk";
import { TracingInstrumentation } from "@grafana/faro-web-tracing";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function initFaro() {
  const faroUrl = import.meta.env.VITE_FARO_URL;
  if (!faroUrl) {
    return;
  }

  const apiUrl = import.meta.env.VITE_API_URL;
  const propagateTraceHeaderCorsUrls = apiUrl
    ? [new RegExp(`^${escapeRegExp(apiUrl)}`)]
    : [];

  initializeFaro({
    url: faroUrl,
    app: {
      name: "tuke-web",
      version: "0.0.0",
    },
    instrumentations: [
      ...getWebInstrumentations(),
      new TracingInstrumentation({
        resourceAttributes: {
          "service.name": "tuke-web",
          "service.version": "0.0.0",
        },
        omitTraceContextForUnsampledSessions: true,
        instrumentationOptions: {
          propagateTraceHeaderCorsUrls,
        },
      }),
    ],
  });
}
