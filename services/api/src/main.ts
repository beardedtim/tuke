import { createServer } from "node:http";
import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Config, Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { PgLive } from "./db.ts";
import { ObservabilityLive } from "./observability.ts";
import { ApiRoutes } from "./routes.ts";

const ServerLayer = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* Config.Port("PORT").pipe(Config.withDefault(3001));
    return HttpRouter.serve(ApiRoutes).pipe(
      Layer.provide(PgLive),
      Layer.provide(NodeHttpServer.layer(createServer, { port })),
    );
  }),
).pipe(Layer.provide(ObservabilityLive));

Layer.launch(ServerLayer).pipe(NodeRuntime.runMain);
