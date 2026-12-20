import { TukeStyleProvider } from "@tuke/components";
import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { App } from "./App";
import { ApiClient, type ApiRuntime } from "./api";

const runtimes: ApiRuntime[] = [];

function makeTestRuntime(respond: (url: URL) => Response): ApiRuntime {
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, respond(url))),
    ),
  );
  const runtime = ManagedRuntime.make(
    ApiClient.layer({
      apiUrl: "http://api.tuke.test",
      retryTimes: 0,
    }).pipe(Layer.provide(httpLayer)),
  );
  runtimes.push(runtime);
  return runtime;
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((rt) => rt.dispose()));
});

describe("App", () => {
  it("decodes /.well-known/healthy via ApiClient and renders API: ok", async () => {
    const requestedUrls: string[] = [];
    const runtime = makeTestRuntime((url) => {
      requestedUrls.push(url.toString());
      return Response.json({ status: "ok" }, { status: 200 });
    });

    const screen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("API: ok")).toBeVisible();
    expect(requestedUrls).toEqual(["http://api.tuke.test/.well-known/healthy"]);
  });

  it("renders API: offline when the API returns an error status or invalid schema", async () => {
    const runtime = makeTestRuntime(() =>
      Response.json({ status: "broken" }, { status: 503 }),
    );

    const screen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("API: offline")).toBeVisible();
  });
});
