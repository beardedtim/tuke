import { Api } from "@tuke/api-contract";
import { Config, Effect, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { AssistantEngine } from "./sessions/assistant.ts";
import { SessionsApiHandlers } from "./sessions/handlers.ts";
import { SessionRepository } from "./sessions/repository.ts";
import { layerTogether } from "./sessions/together-assistant.ts";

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

export const AssistantEngineLive = Layer.unwrap(
  Effect.gen(function* () {
    const maybeBaseUrl = yield* Config.option(
      Config.String("TOGETHER_BASE_URL"),
    );
    if (Option.isSome(maybeBaseUrl) && maybeBaseUrl.value.trim().length > 0) {
      const apiKey = yield* Config.String("TOGETHER_API_KEY").pipe(
        Config.withDefault("tuke-local-twin"),
      );
      const model = yield* Config.String("TOGETHER_MODEL").pipe(
        Config.withDefault("zai-org/GLM-5.3-Flash"),
      );
      return layerTogether({
        baseUrl: maybeBaseUrl.value.trim(),
        apiKey,
        model,
      }).pipe(Layer.provide(FetchHttpClient.layer));
    }
    return AssistantEngine.layerScripted();
  }),
);

const SessionsLive = SessionsApiHandlers.pipe(
  Layer.provide(
    Layer.mergeAll(SessionRepository.layerMemory, AssistantEngineLive),
  ),
);

export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(Layer.mergeAll(SystemApiHandlers, SessionsLive)),
);
