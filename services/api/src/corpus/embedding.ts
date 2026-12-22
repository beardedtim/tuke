import {
  Config,
  Context,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { CorpusEmbeddingError } from "./errors.ts";

const SEPARATOR = " \u203a ";
const LIVE_DEFAULT_URL = "https://api.together.ai/v1";
const TWIN_DEFAULT_URL = "http://localhost:3002/v1";
const TWIN_API_KEY = "tuke-local-twin";
const PLACEHOLDER_API_KEY = "tgp_v1_xxxreplacemexxx";
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_CACHE_SIZE = 512;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_MS = 200;

export interface EmbeddingProfile {
  readonly key: string;
  readonly togetherModel: string;
  readonly dims: number;
  readonly indexDims: number;
  readonly rerankDims: number;
  readonly queryInstruction: string;
}

const QWEN3_4B_PROFILE: EmbeddingProfile = {
  key: "qwen3-4b",
  togetherModel: "Qwen/Qwen3-Embedding-4B",
  dims: 2560,
  indexDims: 768,
  rerankDims: 2048,
  queryInstruction:
    "Given a search query, retrieve passages from Christian and Jewish texts (scripture, commentary, theology, the Church Fathers, the Talmud and Midrash) that answer or match it",
};

export const DEFAULT_EMBEDDING_PROFILE = "qwen3-4b";

export const EMBEDDING_PROFILES: Readonly<Record<string, EmbeddingProfile>> = {
  [DEFAULT_EMBEDDING_PROFILE]: QWEN3_4B_PROFILE,
};

export interface TogetherEmbedderOptions {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly profile?: EmbeddingProfile;
  readonly timeoutMs?: number;
  readonly cacheSize?: number;
  readonly maxRetries?: number;
  readonly retryBaseMs?: number;
}

export interface CorpusEmbedderService {
  readonly profile: EmbeddingProfile;
  readonly embed: (
    texts: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyArray<ReadonlyArray<number>>,
    CorpusEmbeddingError
  >;
}

const EmbeddingsResponseSchema = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Array(
      Schema.Struct({
        index: Schema.Int,
        embedding: Schema.Array(Schema.Number),
      }),
    ),
  }),
);

interface AttemptFailure {
  readonly error: CorpusEmbeddingError;
  readonly transient: boolean;
}

export function formatWhere(row: {
  readonly source: string;
  readonly title: string;
  readonly label: string;
  readonly collection: string;
  readonly sectionPath: ReadonlyArray<string>;
}): string {
  if (row.source === "biblegateway") {
    const heading = row.sectionPath.slice(1).filter(Boolean);
    const base = `${row.label || row.title} (${row.collection})`;
    return [base, ...heading].join(SEPARATOR);
  }
  if (row.source === "sefaria") {
    return row.label || row.title;
  }
  return [row.title, ...row.sectionPath.filter(Boolean)].join(SEPARATOR);
}

export function formatPassageForEmbedding(
  where: string,
  isNote: boolean,
  body: string,
): string {
  return `${where}${isNote ? " (footnote)" : ""}\n\n${body}`;
}

export function formatQueryForEmbedding(
  profile: EmbeddingProfile,
  query: string,
): string {
  return `Instruct: ${profile.queryInstruction}\nQuery:${query}`;
}

function hasUsableApiKey(key: string): boolean {
  return key.length > 0 && key !== PLACEHOLDER_API_KEY && key !== TWIN_API_KEY;
}

function readTrimmedEnv(name: string): Config.Config<string> {
  return Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((value) => value.trim()),
  );
}

function transportFailure(
  prefix: string,
  cause: HttpClientError.HttpClientError,
): AttemptFailure {
  return {
    transient: true,
    error: new CorpusEmbeddingError({
      message: `${prefix}: ${cause.message}`,
      cause,
    }),
  };
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function decodeAndValidateEmbeddings(
  bodyText: string,
  expectedCount: number,
  expectedDims: number,
): Effect.Effect<ReadonlyArray<ReadonlyArray<number>>, CorpusEmbeddingError> {
  return Schema.decodeUnknownEffect(EmbeddingsResponseSchema)(bodyText).pipe(
    Effect.mapError(
      (cause) =>
        new CorpusEmbeddingError({
          message: "Malformed embedding response JSON from Together API.",
          cause,
        }),
    ),
    Effect.flatMap((decoded) => {
      if (decoded.data.length !== expectedCount) {
        return Effect.fail(
          new CorpusEmbeddingError({
            message: `Expected ${expectedCount} embedding(s), received ${decoded.data.length}.`,
          }),
        );
      }

      const sorted = [...decoded.data].sort((a, b) => a.index - b.index);
      const vectors: Array<ReadonlyArray<number>> = [];
      for (let i = 0; i < sorted.length; i++) {
        const entry = sorted[i];
        if (entry === undefined || entry.index !== i) {
          return Effect.fail(
            new CorpusEmbeddingError({
              message: `Embedding response indices must be contiguous 0..${expectedCount - 1}.`,
            }),
          );
        }
        if (entry.embedding.length !== expectedDims) {
          return Effect.fail(
            new CorpusEmbeddingError({
              message: `Expected embedding dimension ${expectedDims} at index ${i}, received ${entry.embedding.length}.`,
            }),
          );
        }
        if (!entry.embedding.every(Number.isFinite)) {
          return Effect.fail(
            new CorpusEmbeddingError({
              message: `Embedding at index ${i} contains a non-finite value.`,
            }),
          );
        }
        vectors.push(entry.embedding);
      }
      return Effect.succeed(vectors);
    }),
  );
}

function sendEmbeddingsRequest(options: {
  readonly client: HttpClient.HttpClient;
  readonly endpoint: string;
  readonly apiKey: string;
  readonly model: string;
  readonly texts: ReadonlyArray<string>;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
}): Effect.Effect<string, CorpusEmbeddingError> {
  const request = HttpClientRequest.post(options.endpoint).pipe(
    HttpClientRequest.setHeader("authorization", `Bearer ${options.apiKey}`),
    HttpClientRequest.bodyText(
      JSON.stringify({ model: options.model, input: options.texts }),
      "application/json",
    ),
  );

  const singleAttempt: Effect.Effect<string, AttemptFailure> = Effect.gen(
    function* () {
      const response = yield* options.client
        .execute(request)
        .pipe(
          Effect.mapError((err) =>
            transportFailure("Embedding request failed", err),
          ),
        );

      if (response.status < 200 || response.status >= 300) {
        const detail = (yield* response.text.pipe(
          Effect.catch(() => Effect.succeed("")),
        )).trim();
        const suffix = detail.length > 0 ? `: ${detail}` : ".";
        return yield* Effect.fail<AttemptFailure>({
          transient: isTransientStatus(response.status),
          error: new CorpusEmbeddingError({
            status: response.status,
            message: `Embedding request returned HTTP ${response.status}${suffix}`,
          }),
        });
      }

      return yield* response.text.pipe(
        Effect.mapError((err) =>
          transportFailure("Failed to read embedding response body", err),
        ),
      );
    },
  ).pipe(
    Effect.timeoutOption(options.timeoutMs),
    Effect.flatMap((maybeText) =>
      Option.isSome(maybeText)
        ? Effect.succeed(maybeText.value)
        : Effect.fail<AttemptFailure>({
            transient: true,
            error: new CorpusEmbeddingError({
              message: `Embedding request timed out after ${options.timeoutMs}ms.`,
            }),
          }),
    ),
  );

  return singleAttempt.pipe(
    Effect.retry({
      schedule: Schedule.exponential(options.retryBaseMs),
      times: options.maxRetries,
      while: (failure) => failure.transient,
    }),
    Effect.mapError((failure) => failure.error),
  );
}

function recordCacheEntry(
  cache: Map<string, ReadonlyArray<number>>,
  key: string,
  vector: ReadonlyArray<number>,
  maxSize: number,
): void {
  cache.delete(key);
  cache.set(key, vector);
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
}

export class CorpusEmbedder extends Context.Service<
  CorpusEmbedder,
  CorpusEmbedderService
>()("tuke/api/CorpusEmbedder") {
  static layerTogether(
    options: TogetherEmbedderOptions,
  ): Layer.Layer<CorpusEmbedder, never, HttpClient.HttpClient> {
    const profile = options.profile ?? QWEN3_4B_PROFILE;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const cacheSize = options.cacheSize ?? DEFAULT_CACHE_SIZE;
    const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    const retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    const endpoint = `${options.baseUrl.replace(/\/+$/u, "")}/embeddings`;

    return Layer.effect(
      CorpusEmbedder,
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const cache = new Map<string, ReadonlyArray<number>>();

        return CorpusEmbedder.of({
          profile,
          embed: (texts) => {
            if (texts.length === 0) {
              return Effect.succeed([]);
            }

            const singleText = texts.length === 1 ? texts[0] : undefined;
            if (singleText !== undefined && cacheSize > 0) {
              const cached = cache.get(singleText);
              if (cached !== undefined) {
                cache.delete(singleText);
                cache.set(singleText, cached);
                return Effect.succeed([cached]);
              }
            }

            return sendEmbeddingsRequest({
              client,
              endpoint,
              apiKey: options.apiKey,
              model: profile.togetherModel,
              texts,
              timeoutMs,
              maxRetries,
              retryBaseMs,
            }).pipe(
              Effect.flatMap((bodyText) =>
                decodeAndValidateEmbeddings(
                  bodyText,
                  texts.length,
                  profile.dims,
                ),
              ),
              Effect.tap((vectors) =>
                Effect.sync(() => {
                  if (singleText !== undefined && cacheSize > 0) {
                    const vector = vectors[0];
                    if (vector !== undefined) {
                      recordCacheEntry(cache, singleText, vector, cacheSize);
                    }
                  }
                }),
              ),
            );
          },
        });
      }),
    );
  }

  static layerFailing(
    message: string,
    profile: EmbeddingProfile = QWEN3_4B_PROFILE,
  ): Layer.Layer<CorpusEmbedder> {
    return Layer.succeed(
      CorpusEmbedder,
      CorpusEmbedder.of({
        profile,
        embed: () => Effect.fail(new CorpusEmbeddingError({ message })),
      }),
    );
  }

  static readonly layerFromConfig: Layer.Layer<
    CorpusEmbedder,
    Config.ConfigError,
    HttpClient.HttpClient
  > = Layer.unwrap(
    Effect.gen(function* () {
      const embeddingsProvider = (yield* readTrimmedEnv(
        "EMBEDDINGS_PROVIDER",
      )).toLowerCase();
      const assistantProvider = (yield* readTrimmedEnv(
        "ASSISTANT_PROVIDER",
      )).toLowerCase();
      const defaultProvider = (yield* readTrimmedEnv(
        "DEFAULT_ASSISTANT_PROVIDER",
      )).toLowerCase();
      const provider =
        embeddingsProvider || assistantProvider || defaultProvider;

      const baseUrl = yield* readTrimmedEnv("TOGETHER_BASE_URL");
      const twinUrl = yield* readTrimmedEnv("TOGETHER_TWIN_URL");
      const apiKey = yield* readTrimmedEnv("TOGETHER_API_KEY");
      const modelOverride = yield* readTrimmedEnv("TOGETHER_EMBEDDINGS_MODEL");
      const configuredTimeout = yield* Config.Int("EMBEDDINGS_TIMEOUT_MS").pipe(
        Config.withDefault(DEFAULT_TIMEOUT_MS),
      );
      const timeoutMs =
        configuredTimeout > 0 ? configuredTimeout : DEFAULT_TIMEOUT_MS;

      const profile: EmbeddingProfile =
        modelOverride.length > 0
          ? { ...QWEN3_4B_PROFILE, togetherModel: modelOverride }
          : QWEN3_4B_PROFILE;

      if (provider === "twin") {
        const targetUrl = twinUrl || baseUrl || TWIN_DEFAULT_URL;
        return CorpusEmbedder.layerTogether({
          baseUrl: targetUrl,
          apiKey: TWIN_API_KEY,
          profile,
          timeoutMs,
        });
      }

      if (provider === "together") {
        if (!hasUsableApiKey(apiKey)) {
          return CorpusEmbedder.layerFailing(
            "TOGETHER_API_KEY is missing or set to a placeholder; embeddings disabled.",
            profile,
          );
        }
        return CorpusEmbedder.layerTogether({
          baseUrl: baseUrl || LIVE_DEFAULT_URL,
          apiKey,
          profile,
          timeoutMs,
        });
      }

      if (provider === "disabled" || provider === "scripted") {
        return CorpusEmbedder.layerFailing(
          `Embeddings disabled for provider "${provider}".`,
          profile,
        );
      }

      if (provider.length > 0) {
        return CorpusEmbedder.layerFailing(
          `Unsupported embeddings provider "${provider}".`,
          profile,
        );
      }

      if (baseUrl.length > 0) {
        return CorpusEmbedder.layerTogether({
          baseUrl,
          apiKey: apiKey.length > 0 ? apiKey : TWIN_API_KEY,
          profile,
          timeoutMs,
        });
      }

      if (hasUsableApiKey(apiKey)) {
        return CorpusEmbedder.layerTogether({
          baseUrl: LIVE_DEFAULT_URL,
          apiKey,
          profile,
          timeoutMs,
        });
      }

      return CorpusEmbedder.layerFailing(
        "No embeddings provider or usable TOGETHER_API_KEY configured.",
        profile,
      );
    }),
  );
}
