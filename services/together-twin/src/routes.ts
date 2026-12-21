import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { TogetherTwinHttpError, toErrorResponse } from "./errors.ts";
import { validateBearerAuth, validateChatCompletionPayload } from "./policy.ts";
import { AimockUpstream, type AimockUpstreamService } from "./upstream.ts";

const handleChatCompletions = Effect.fn("TogetherTwin.chatCompletions")(
  function* (
    upstream: AimockUpstreamService,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = yield* validateBearerAuth(
      request.headers.authorization,
    );
    const rawBody = yield* request.text.pipe(
      Effect.mapError(
        () =>
          new TogetherTwinHttpError({
            status: 400,
            errorType: "invalid_request_error",
            param: null,
            code: "invalid_request",
            message: "Unable to read request body.",
          }),
      ),
    );
    const validated = yield* validateChatCompletionPayload(rawBody);
    yield* Effect.annotateCurrentSpan({
      "llm.provider": "together-twin",
      "gen_ai.request.model": validated.model,
    });
    return yield* upstream.forwardChatCompletions({
      bodyJson: validated.forwardBodyJson,
      authorization,
    });
  },
  Effect.catchTag("TogetherTwinHttpError", (err) =>
    Effect.succeed(toErrorResponse(err)),
  ),
);

const handleReady = Effect.fn("TogetherTwin.ready")(
  function* (upstream: AimockUpstreamService) {
    yield* upstream.checkReady;
    return HttpServerResponse.jsonUnsafe({ status: "ok" });
  },
  Effect.catchTag("TogetherTwinHttpError", (err) =>
    Effect.succeed(toErrorResponse(err)),
  ),
);

export const TwinRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const upstream = yield* AimockUpstream;
    yield* router.add(
      "GET",
      "/.well-known/healthy",
      HttpServerResponse.jsonUnsafe({ status: "ok" }),
    );
    yield* router.add("GET", "/.well-known/ready", handleReady(upstream));
    yield* router.add("POST", "/v1/chat/completions", (request) =>
      handleChatCompletions(upstream, request),
    );
  }),
);
