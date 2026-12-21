import { Config, Context, Effect, Layer } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
import { TogetherTwinHttpError } from "./errors.ts";

interface ForwardChatCompletionsOptions {
  readonly bodyJson: string;
  readonly authorization: string;
}

export interface AimockUpstreamService {
  readonly checkReady: Effect.Effect<void, TogetherTwinHttpError>;
  readonly forwardChatCompletions: (
    options: ForwardChatCompletionsOptions,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    TogetherTwinHttpError
  >;
}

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
      const client = yield* HttpClient.HttpClient;

      const checkReady: Effect.Effect<void, TogetherTwinHttpError> = Effect.gen(
        function* () {
          const response = yield* client.get(`${baseUrl}/ready`).pipe(
            Effect.mapError(
              () =>
                new TogetherTwinHttpError({
                  status: 503,
                  errorType: "server_error",
                  param: null,
                  code: "upstream_unavailable",
                  message: "Upstream aimock readiness probe failed.",
                }),
            ),
          );

          if (response.status < 200 || response.status >= 300) {
            return yield* new TogetherTwinHttpError({
              status: 503,
              errorType: "server_error",
              param: null,
              code: "upstream_unavailable",
              message: `Upstream aimock is not ready (HTTP ${response.status}).`,
            });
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
        const request = HttpClientRequest.post(
          `${baseUrl}/v1/chat/completions`,
        ).pipe(
          HttpClientRequest.setHeader("authorization", options.authorization),
          HttpClientRequest.bodyText(options.bodyJson, "application/json"),
        );

        const response = yield* client.execute(request).pipe(
          Effect.mapError(
            () =>
              new TogetherTwinHttpError({
                status: 502,
                errorType: "server_error",
                param: null,
                code: "upstream_error",
                message: "Upstream aimock request failed.",
              }),
          ),
        );

        return HttpServerResponse.fromClientResponse(response);
      });

      return AimockUpstream.of({
        checkReady,
        forwardChatCompletions,
      });
    }),
  );

  static readonly layerLive = AimockUpstream.layerFromClient.pipe(
    Layer.provide(FetchHttpClient.layer),
  );
}
