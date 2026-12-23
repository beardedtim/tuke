import { Api, AssistantStreamError } from "@tuke/api-contract";
import { Config, Effect, Layer, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { CorpusEmbedder } from "./corpus/embedding.ts";
import { CorpusApiHandlers } from "./corpus/handlers.ts";
import { seedPublicDomainCorpusIfEmpty } from "./corpus/seed-public-domain.ts";
import { CorpusService } from "./corpus/service.ts";
import { JournalsApiHandlers } from "./journals/handlers.ts";
import { JournalRepository } from "./journals/repository.ts";
import { PromptRegistry } from "./prompts/registry.ts";
import { AssistantEngine } from "./sessions/assistant.ts";
import { SessionsApiHandlers } from "./sessions/handlers.ts";
import { SessionRepository } from "./sessions/repository.ts";
import { layerTogether } from "./sessions/together-assistant.ts";

const DEFAULT_TOGETHER_LIVE_URL = "https://api.together.ai/v1";
const DEFAULT_TOGETHER_TWIN_URL = "http://localhost:3002/v1";
const DEFAULT_TOGETHER_MODEL = "zai-org/GLM-5.3-Flash";
const LOCAL_TWIN_API_KEY = "tuke-local-twin";
const PLACEHOLDER_TOGETHER_KEY = "tgp_v1_xxxreplacemexxx";

function isRealTogetherApiKey(apiKey: string): boolean {
  return (
    apiKey.length > 0 &&
    apiKey !== PLACEHOLDER_TOGETHER_KEY &&
    apiKey !== LOCAL_TWIN_API_KEY
  );
}

function layerFailingAssistant(message: string): Layer.Layer<AssistantEngine> {
  return Layer.succeed(
    AssistantEngine,
    AssistantEngine.of({
      respond: () => Stream.fail(new AssistantStreamError({ message })),
    }),
  );
}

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

const resolveAssistantProvider = Effect.fn("resolveAssistantProvider")(
  function* () {
    const explicitProvider = (yield* Config.String("ASSISTANT_PROVIDER").pipe(
      Config.withDefault(""),
    ))
      .trim()
      .toLowerCase();
    const defaultProvider = (yield* Config.String(
      "DEFAULT_ASSISTANT_PROVIDER",
    ).pipe(Config.withDefault("")))
      .trim()
      .toLowerCase();
    return explicitProvider.length > 0 ? explicitProvider : defaultProvider;
  },
);

export const AssistantEngineFromClient = Layer.unwrap(
  Effect.gen(function* () {
    const provider = yield* resolveAssistantProvider();

    const baseUrl = (yield* Config.String("TOGETHER_BASE_URL").pipe(
      Config.withDefault(""),
    )).trim();
    const twinUrl = (yield* Config.String("TOGETHER_TWIN_URL").pipe(
      Config.withDefault(""),
    )).trim();
    const apiKey = (yield* Config.String("TOGETHER_API_KEY").pipe(
      Config.withDefault(""),
    )).trim();
    const configuredModel = (yield* Config.String("TOGETHER_MODEL").pipe(
      Config.withDefault(""),
    )).trim();
    const model =
      configuredModel.length > 0 ? configuredModel : DEFAULT_TOGETHER_MODEL;

    if (provider === "scripted") {
      return AssistantEngine.layerScripted();
    }

    if (provider === "twin") {
      const targetUrl =
        twinUrl.length > 0
          ? twinUrl
          : baseUrl.length > 0
            ? baseUrl
            : DEFAULT_TOGETHER_TWIN_URL;
      return layerTogether({
        baseUrl: targetUrl,
        apiKey: LOCAL_TWIN_API_KEY,
        model,
      });
    }

    if (provider === "together") {
      if (!isRealTogetherApiKey(apiKey)) {
        return layerFailingAssistant(
          "TOGETHER_API_KEY is missing or still set to a placeholder. Configure services/api/.env.dev or run with ASSISTANT_PROVIDER=twin.",
        );
      }
      return layerTogether({
        baseUrl: baseUrl.length > 0 ? baseUrl : DEFAULT_TOGETHER_LIVE_URL,
        apiKey,
        model,
      });
    }

    if (provider.length > 0) {
      return layerFailingAssistant(
        `Unsupported ASSISTANT_PROVIDER "${provider}". Expected "together", "twin", or "scripted".`,
      );
    }

    if (baseUrl.length > 0) {
      return layerTogether({
        baseUrl,
        apiKey: apiKey.length > 0 ? apiKey : LOCAL_TWIN_API_KEY,
        model,
      });
    }

    if (isRealTogetherApiKey(apiKey)) {
      return layerTogether({
        baseUrl: DEFAULT_TOGETHER_LIVE_URL,
        apiKey,
        model,
      });
    }

    return AssistantEngine.layerScripted();
  }),
);

export const AssistantEngineLive = AssistantEngineFromClient.pipe(
  Layer.provide(
    Layer.mergeAll(
      FetchHttpClient.layer,
      PromptRegistry.layerFromDefaultDir().pipe(Layer.orDie),
    ),
  ),
);

const CorpusEmbedderLive = CorpusEmbedder.layerFromConfig.pipe(
  Layer.provide(FetchHttpClient.layer),
);

export const seedTwinCorpusIfConfigured = Effect.gen(function* () {
  const provider = yield* resolveAssistantProvider();
  if (provider !== "twin") return;
  yield* seedPublicDomainCorpusIfEmpty.pipe(
    Effect.tap((seeded) =>
      seeded
        ? Effect.logInfo(
            "Seeded public-domain twin corpus fixture into empty database.",
          )
        : Effect.void,
    ),
    Effect.catch((err) => Effect.logWarning("Twin corpus seed skipped", err)),
  );
});

const CorpusServiceLive = Layer.unwrap(
  seedTwinCorpusIfConfigured.pipe(
    Effect.as(CorpusService.layerPg.pipe(Layer.provide(CorpusEmbedderLive))),
  ),
);

const SessionsLive = SessionsApiHandlers.pipe(
  Layer.provide(
    Layer.mergeAll(SessionRepository.layerMemory, AssistantEngineLive),
  ),
);

export const ApiRoutes = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(
    Layer.mergeAll(
      SystemApiHandlers,
      SessionsLive,
      CorpusApiHandlers,
      JournalsApiHandlers,
    ),
  ),
  Layer.provide(
    Layer.mergeAll(JournalRepository.layerMemory, CorpusServiceLive),
  ),
);
