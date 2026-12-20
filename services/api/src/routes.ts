import { Api } from "@tuke/api-contract";
import { Effect, Layer } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";

export const SystemApiHandlers = HttpApiBuilder.group(
  Api,
  "system",
  Effect.fn("SystemApiHandlers")(function* (handlers) {
    const sql = yield* SqlClient.SqlClient;

    return handlers.handleAll({
      healthy: () => Effect.succeed({ status: "ok" }),
      ready: () =>
        sql`SELECT 1`.pipe(
          Effect.as({ status: "ok" as const }),
          Effect.tapError((error) =>
            Effect.logWarning("Database readiness check failed", error),
          ),
          Effect.mapError(() => new HttpApiError.ServiceUnavailable()),
        ),
    });
  }),
);

export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(SystemApiHandlers),
);
