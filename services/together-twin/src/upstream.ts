import { Config, Context, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
import { TogetherTwinHttpError } from "./errors.ts";
import {
  invalidRequestError,
  modelNotFoundError,
  type ValidatedEmbeddingsRequest,
} from "./policy.ts";

type EmbeddingsBackend = "aimock" | "ollama";

interface ForwardChatCompletionsOptions {
  readonly bodyJson: string;
  readonly authorization: string;
}

interface ForwardEmbeddingsOptions {
  readonly validated: ValidatedEmbeddingsRequest;
  readonly authorization: string;
}

export interface AimockUpstreamService {
  readonly embeddingsBackend: EmbeddingsBackend;
  readonly checkReady: Effect.Effect<void, TogetherTwinHttpError>;
  readonly forwardChatCompletions: (
    options: ForwardChatCompletionsOptions,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    TogetherTwinHttpError
  >;
  readonly forwardEmbeddings: (
    options: ForwardEmbeddingsOptions,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    TogetherTwinHttpError
  >;
}

const OllamaModelMapFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.String),
);

const OllamaEmbedResponseFromString = Schema.fromJsonString(
  Schema.Struct({
    embeddings: Schema.Array(Schema.Array(Schema.Number)),
    prompt_eval_count: Schema.optional(Schema.Number),
  }),
);

function serverError(
  code: "upstream_unavailable" | "upstream_error",
  message: string,
): TogetherTwinHttpError {
  return new TogetherTwinHttpError({
    status: code === "upstream_unavailable" ? 503 : 502,
    errorType: "server_error",
    param: null,
    code,
    message,
  });
}

const resolveOllamaModel = Effect.fnUntraced(function* (
  configured: string,
  togetherModel: string,
): Effect.fn.Return<string, TogetherTwinHttpError> {
  const trimmed = configured.trim();
  if (trimmed.length === 0) {
    return yield* serverError(
      "upstream_error",
      "TWIN_OLLAMA_EMBED_MODEL must not be empty.",
    );
  }
  if (!trimmed.startsWith("{")) {
    return trimmed;
  }
  const modelMap = yield* Schema.decodeUnknownEffect(OllamaModelMapFromString)(
    trimmed,
  ).pipe(
    Effect.mapError(() =>
      serverError(
        "upstream_error",
        "Invalid JSON map in TWIN_OLLAMA_EMBED_MODEL.",
      ),
    ),
  );
  const mapped = modelMap[togetherModel]?.trim() ?? "";
  if (mapped.length === 0) {
    return yield* modelNotFoundError();
  }
  return mapped;
});

const normalizeOllamaVectors = Effect.fnUntraced(function* (
  embeddings: ReadonlyArray<ReadonlyArray<number>>,
  expectedCount: number,
  requestedDimensions: number | undefined,
): Effect.fn.Return<
  ReadonlyArray<ReadonlyArray<number>>,
  TogetherTwinHttpError
> {
  if (embeddings.length !== expectedCount) {
    return yield* serverError(
      "upstream_error",
      "Upstream Ollama embeddings count does not match input count.",
    );
  }
  const normalized: Array<ReadonlyArray<number>> = [];
  for (const vector of embeddings) {
    if (vector.length === 0 || !vector.every(Number.isFinite)) {
      return yield* serverError(
        "upstream_error",
        "Upstream Ollama returned an invalid embedding vector.",
      );
    }
    if (requestedDimensions !== undefined) {
      if (requestedDimensions > vector.length) {
        return yield* invalidRequestError(
          "dimensions",
          "invalid_value",
          `Requested dimensions (${requestedDimensions}) exceed embedding length (${vector.length}).`,
        );
      }
      normalized.push(vector.slice(0, requestedDimensions));
    } else {
      normalized.push(vector);
    }
  }
  return normalized;
});

export class AimockUpstream extends Context.Service<
  AimockUpstream,
  AimockUpstreamService
>()("tuke/together-twin/AimockUpstream") {
  static readonly layerFromClient = Layer.effect(
    AimockUpstream,
    Effect.gen(function* () {
      const rawBaseUrl = yield* Config.String("AIMOCK_BASE_URL").pipe(
        Config.withDefault("http://localhost:4010"),
      );
      const baseUrl = rawBaseUrl.replace(/\/+$/u, "");
      const embeddingsBackend = yield* Config.Literals(
        ["aimock", "ollama"],
        "TWIN_EMBEDDINGS_BACKEND",
      ).pipe(Config.withDefault("aimock"));
      const aimockEmbedDims = yield* Config.Int("TWIN_AIMOCK_EMBED_DIMS").pipe(
        Config.withDefault(2560),
      );
      const rawOllamaBaseUrl = yield* Config.String("OLLAMA_BASE_URL").pipe(
        Config.withDefault("http://localhost:11434"),
      );
      const ollamaBaseUrl = rawOllamaBaseUrl.replace(/\/+$/u, "");
      const ollamaEmbedModel = yield* Config.String(
        "TWIN_OLLAMA_EMBED_MODEL",
      ).pipe(Config.withDefault("qwen3-embedding:4b-q8_0"));
      const client = yield* HttpClient.HttpClient;

      const probeReady = (
        url: string,
        label: string,
      ): Effect.Effect<void, TogetherTwinHttpError> =>
        Effect.gen(function* () {
          const response = yield* client
            .get(url)
            .pipe(
              Effect.mapError(() =>
                serverError(
                  "upstream_unavailable",
                  `Upstream ${label} readiness probe failed.`,
                ),
              ),
            );

          if (response.status < 200 || response.status >= 300) {
            return yield* serverError(
              "upstream_unavailable",
              `Upstream ${label} is not ready (HTTP ${response.status}).`,
            );
          }
        });

      const postToAimock = (
        path: string,
        bodyJson: string,
        authorization: string,
        errorMessage: string,
      ): Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        TogetherTwinHttpError
      > => {
        const request = HttpClientRequest.post(`${baseUrl}${path}`).pipe(
          HttpClientRequest.setHeader("authorization", authorization),
          HttpClientRequest.bodyText(bodyJson, "application/json"),
        );
        return client.execute(request).pipe(
          Effect.mapError(() => serverError("upstream_error", errorMessage)),
          Effect.map(HttpServerResponse.fromClientResponse),
        );
      };

      const checkReady: Effect.Effect<void, TogetherTwinHttpError> = Effect.gen(
        function* () {
          yield* probeReady(`${baseUrl}/ready`, "aimock");
          if (embeddingsBackend === "ollama") {
            yield* probeReady(`${ollamaBaseUrl}/api/tags`, "Ollama");
          }
        },
      );

      const forwardChatCompletions = Effect.fn(
        "AimockUpstream.forwardChatCompletions",
      )(function* (
        options: ForwardChatCompletionsOptions,
      ): Effect.fn.Return<
        HttpServerResponse.HttpServerResponse,
        TogetherTwinHttpError
      > {
        return yield* postToAimock(
          "/v1/chat/completions",
          options.bodyJson,
          options.authorization,
          "Upstream aimock request failed.",
        );
      });

      const forwardEmbeddings = Effect.fn("AimockUpstream.forwardEmbeddings")(
        function* (
          options: ForwardEmbeddingsOptions,
        ): Effect.fn.Return<
          HttpServerResponse.HttpServerResponse,
          TogetherTwinHttpError
        > {
          if (embeddingsBackend === "aimock") {
            const bodyJson = JSON.stringify({
              ...options.validated.forwardableRecord,
              dimensions: options.validated.dimensions ?? aimockEmbedDims,
            });
            return yield* postToAimock(
              "/v1/embeddings",
              bodyJson,
              options.authorization,
              "Upstream aimock embeddings request failed.",
            );
          }

          if (options.validated.encodingFormat === "base64") {
            return yield* invalidRequestError(
              "encoding_format",
              "invalid_value",
              'encoding_format "base64" is not supported by the ollama backend.',
            );
          }

          const ollamaModel = yield* resolveOllamaModel(
            ollamaEmbedModel,
            options.validated.model,
          );
          const request = HttpClientRequest.post(
            `${ollamaBaseUrl}/api/embed`,
          ).pipe(
            HttpClientRequest.bodyText(
              JSON.stringify({
                model: ollamaModel,
                input: options.validated.inputs,
                truncate: true,
                options: { num_ctx: 1024 },
                keep_alive: "30m",
              }),
              "application/json",
            ),
          );

          const response = yield* client
            .execute(request)
            .pipe(
              Effect.mapError(() =>
                serverError(
                  "upstream_unavailable",
                  "Upstream Ollama embeddings request failed.",
                ),
              ),
            );

          if (response.status < 200 || response.status >= 300) {
            return yield* serverError(
              "upstream_error",
              `Upstream Ollama embeddings returned HTTP ${response.status}.`,
            );
          }

          const responseText = yield* response.text.pipe(
            Effect.mapError(() =>
              serverError(
                "upstream_error",
                "Failed to read upstream Ollama embeddings response.",
              ),
            ),
          );

          const decoded = yield* Schema.decodeUnknownEffect(
            OllamaEmbedResponseFromString,
          )(responseText).pipe(
            Effect.mapError(() =>
              serverError(
                "upstream_error",
                "Upstream Ollama embeddings response was malformed.",
              ),
            ),
          );

          const vectors = yield* normalizeOllamaVectors(
            decoded.embeddings,
            options.validated.inputs.length,
            options.validated.dimensions,
          );
          const promptTokens = decoded.prompt_eval_count ?? 0;

          return HttpServerResponse.jsonUnsafe({
            object: "list",
            model: options.validated.model,
            data: vectors.map((embedding, index) => ({
              object: "embedding",
              index,
              embedding,
            })),
            usage: {
              prompt_tokens: promptTokens,
              total_tokens: promptTokens,
            },
          });
        },
      );

      return AimockUpstream.of({
        embeddingsBackend,
        checkReady,
        forwardChatCompletions,
        forwardEmbeddings,
      });
    }),
  );

  static readonly layerLive = AimockUpstream.layerFromClient.pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}
