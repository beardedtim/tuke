import { TukeStyleProvider } from "@tuke/components";
import { Effect, Layer, ManagedRuntime } from "effect";
import {
  HttpClient,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { render } from "vitest-browser-react";
import { App } from "./App";
import { ApiClient, type ApiRuntime } from "./api";

export type MockApiResponder = (
  url: URL,
  request: HttpClientRequest.HttpClientRequest,
) => Response | Promise<Response>;

export function createMockApiRuntime(
  respond: MockApiResponder,
  trackedRuntimes: ApiRuntime[],
  retryTimes = 0,
): ApiRuntime {
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.promise(async () =>
        HttpClientResponse.fromWeb(request, await respond(url, request)),
      ),
    ),
  );
  const runtime = ManagedRuntime.make(
    ApiClient.layer({
      apiUrl: "http://api.tuke.test",
      ...(retryTimes > 0 ? {} : { retryTimes: 0 }),
    }).pipe(Layer.provide(httpLayer)),
  );
  trackedRuntimes.push(runtime);
  return runtime;
}

export function renderMockApp(runtime: ApiRuntime) {
  return render(
    <TukeStyleProvider>
      <App runtime={runtime} />
    </TukeStyleProvider>,
  );
}
