import { Api } from "@tuke/api-contract";
import { Context, flow, Layer, ManagedRuntime, Schedule } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";

function getApiUrl(): string {
  const url = import.meta.env.VITE_API_URL;
  if (!url) {
    throw new Error("Missing required environment variable: VITE_API_URL");
  }
  return url;
}

const apiUrl = getApiUrl();

export class ApiClient extends Context.Service<
  ApiClient,
  HttpApiClient.ForApi<typeof Api>
>()("tuke/web/ApiClient") {
  static readonly layer = Layer.effect(
    ApiClient,
    HttpApiClient.make(Api, {
      transformClient: (client) =>
        client.pipe(
          HttpClient.mapRequest(flow(HttpClientRequest.prependUrl(apiUrl))),
          HttpClient.retryTransient({
            schedule: Schedule.exponential(100),
            times: 3,
          }),
        ),
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

export const apiRuntime = ManagedRuntime.make(ApiClient.layer);
