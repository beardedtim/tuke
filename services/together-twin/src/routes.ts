import { Effect } from "effect";
import {
  HttpRouter,
  type HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { toErrorResponse } from "./errors.ts";
import {
  invalidRequestError,
  validateBearerAuth,
  validateChatCompletionPayload,
  validateEmbeddingsPayload,
} from "./policy.ts";
import { AimockUpstream, type AimockUpstreamService } from "./upstream.ts";

const readRawBody = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  return yield* request.text.pipe(
    Effect.mapError(() =>
      invalidRequestError(
        null,
        "invalid_request",
        "Unable to read request body.",
      ),
    ),
  );
});

const handleChatCompletions = Effect.fn("TogetherTwin.chatCompletions")(
  function* (
    upstream: AimockUpstreamService,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = yield* validateBearerAuth(
      request.headers.authorization,
    );
    const rawBody = yield* readRawBody(request);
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

const handleEmbeddings = Effect.fn("TogetherTwin.embeddings")(
  function* (
    upstream: AimockUpstreamService,
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const authorization = yield* validateBearerAuth(
      request.headers.authorization,
    );
    const rawBody = yield* readRawBody(request);
    const validated = yield* validateEmbeddingsPayload(rawBody);
    yield* Effect.annotateCurrentSpan({
      "llm.provider": "together-twin",
      "gen_ai.request.model": validated.model,
      "tuke.embeddings.backend": upstream.embeddingsBackend,
      "tuke.embeddings.batch_size": validated.inputs.length,
    });
    return yield* upstream.forwardEmbeddings({ validated, authorization });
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
    yield* router.add("POST", "/v1/embeddings", (request) =>
      handleEmbeddings(upstream, request),
    );
  }),
);
