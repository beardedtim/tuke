import { TukeStyleProvider } from "@tuke/components";
import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { App } from "./App";
import { ApiClient, type ApiRuntime, makeLiveApiRuntime } from "./api";

const runtimes: ApiRuntime[] = [];

function makeTestRuntime(
  respond: (url: URL) => Response,
  retryTimes = 0,
): ApiRuntime {
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, respond(url))),
    ),
  );
  const runtime = ManagedRuntime.make(
    ApiClient.layer({
      apiUrl: "http://api.tuke.test",
      ...(retryTimes > 0 ? {} : { retryTimes: 0 }),
    }).pipe(Layer.provide(httpLayer)),
  );
  runtimes.push(runtime);
  return runtime;
}

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((rt) => rt.dispose()));
});

describe("App & ApiClient", () => {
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

  it("retries transient 503 responses by default before succeeding", async () => {
    let attempts = 0;
    const runtime = makeTestRuntime(() => {
      attempts++;
      if (attempts < 2) {
        return Response.json({ status: "starting" }, { status: 503 });
      }
      return Response.json({ status: "ok" }, { status: 200 });
    }, 3);

    const screen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );

    await expect.element(screen.getByText("API: ok")).toBeVisible();
    expect(attempts).toBe(2);
  });

  it("renders API: offline when the API stays unavailable", async () => {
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

  it("fails with a defect when VITE_API_URL is missing and routes to the configured URL when set", async () => {
    const missingRuntime = makeLiveApiRuntime("");
    runtimes.push(missingRuntime);
    await expect(
      missingRuntime.runPromise(ApiClient.use((c) => c.healthy())),
    ).rejects.toThrow("Missing required environment variable: VITE_API_URL");

    const seenUrls: string[] = [];
    const stubHttp = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) => {
        seenUrls.push(url.toString());
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ status: "ok" }, { status: 200 }),
          ),
        );
      }),
    );
    const configuredRuntime = makeLiveApiRuntime(
      "http://api.live.test",
      stubHttp,
    );
    runtimes.push(configuredRuntime);
    const health = await configuredRuntime.runPromise(
      ApiClient.use((c) => c.healthy()),
    );
    expect(health).toEqual({ status: "ok" });
    expect(seenUrls).toEqual(["http://api.live.test/.well-known/healthy"]);
  });
});
