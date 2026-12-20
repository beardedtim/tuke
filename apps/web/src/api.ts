import { Api } from "@tuke/api-contract";
import { Context, Effect, flow, Layer, ManagedRuntime, Schedule } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

export interface ApiClientOptions {
  readonly apiUrl: string;
  readonly retryTimes?: number;
}

export class ApiClient extends Context.Service<
  ApiClient,
  HttpApiClient.ForApi<typeof Api>
>()("tuke/web/ApiClient") {
  static layer(
    options: ApiClientOptions,
  ): Layer.Layer<ApiClient, never, HttpClient.HttpClient> {
    const retryTimes = options.retryTimes ?? 3;
    return Layer.effect(
      ApiClient,
      HttpApiClient.make(Api, {
        transformClient: (client) => {
          const withUrl = client.pipe(
            HttpClient.mapRequest(
              flow(HttpClientRequest.prependUrl(options.apiUrl)),
            ),
          );
          return retryTimes > 0
            ? withUrl.pipe(
                HttpClient.retryTransient({
                  schedule: Schedule.exponential(10),
                  times: retryTimes,
                }),
              )
            : withUrl;
        },
      }),
    );
  }

  static layerLive(
    apiUrl: string | undefined = import.meta.env.VITE_API_URL,
    httpLayer: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer,
  ): Layer.Layer<ApiClient> {
    if (!apiUrl) {
      return Layer.unwrap(
        Effect.die(
          new Error("Missing required environment variable: VITE_API_URL"),
        ),
      );
    }
    return ApiClient.layer({ apiUrl }).pipe(Layer.provide(httpLayer));
  }
}

export type ApiRuntime = ManagedRuntime.ManagedRuntime<ApiClient, never>;

export function makeLiveApiRuntime(
  apiUrl: string | undefined = import.meta.env.VITE_API_URL,
  httpLayer: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer,
): ApiRuntime {
  return ManagedRuntime.make(ApiClient.layerLive(apiUrl, httpLayer));
}
