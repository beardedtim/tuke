import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Otlp, OtlpSerialization } from "effect/observability";

export const ObservabilityLive = Otlp.layerFromConfig({
  resource: {
    serviceName: "tuke-api",
    serviceVersion: "0.0.0",
  },
  loggerMergeWithExisting: true,
}).pipe(
  Layer.provide(OtlpSerialization.layerJson),
  Layer.provide(FetchHttpClient.layer),
);
