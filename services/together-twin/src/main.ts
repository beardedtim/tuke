import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { Otlp, OtlpSerialization } from "effect/observability";
import { TwinRoutes } from "./routes.ts";
import { AimockUpstream } from "./upstream.ts";

const twinOtlp = Otlp.layerFromConfig({
  resource: {
    serviceName: "tuke-together-twin",
    serviceVersion: "0.0.0",
  },
  loggerMergeWithExisting: true,
}).pipe(Layer.provide([OtlpSerialization.layerJson, FetchHttpClient.layer]));

const twinHttpServer = Layer.unwrap(
  Config.Port("PORT").pipe(
    Config.withDefault(3002),
    Effect.map((port) =>
      HttpRouter.serve(TwinRoutes).pipe(
        Layer.provide([
          AimockUpstream.layerLive,
          NodeHttpServer.layer(createServer, { port }),
        ]),
      ),
    ),
  ),
).pipe(Layer.provide(twinOtlp));

Layer.launch(twinHttpServer).pipe(NodeRuntime.runMain);
