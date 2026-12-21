import { Effect, Schema } from "effect";
import { TogetherTwinHttpError } from "./errors.ts";

const BEARER_HEADER_RE = /^Bearer\s+\S+$/u;
const TOGETHER_MODEL_RE = /^[^/\s]+\/[^/\s]+$/u;

const JsonRecordFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);

const ChatCompletionEnvelopeSchema = Schema.Struct({
  model: Schema.String,
  messages: Schema.NonEmptyArray(Schema.Record(Schema.String, Schema.Unknown)),
});

export interface ValidatedChatCompletion {
  readonly model: string;
  readonly forwardBodyJson: string;
}

export const validateBearerAuth = Effect.fnUntraced(function* (
  authorizationHeader: string | undefined,
): Effect.fn.Return<string, TogetherTwinHttpError> {
  const trimmed = authorizationHeader?.trim() ?? "";
  if (!BEARER_HEADER_RE.test(trimmed)) {
    return yield* new TogetherTwinHttpError({
      status: 401,
      errorType: "authentication_error",
      param: null,
      code: "invalid_api_key",
      message: "Missing or invalid Authorization Bearer token.",
    });
  }
  return trimmed;
});

export const validateChatCompletionPayload = Effect.fnUntraced(function* (
  rawBodyText: string,
): Effect.fn.Return<ValidatedChatCompletion, TogetherTwinHttpError> {
  const rawRecord = yield* Schema.decodeUnknownEffect(JsonRecordFromString)(
    rawBodyText,
  ).pipe(
    Effect.mapError(
      () =>
        new TogetherTwinHttpError({
          status: 400,
          errorType: "invalid_request_error",
          param: null,
          code: "invalid_request",
          message: "Request body must be a valid JSON object.",
        }),
    ),
  );

  const envelope = yield* Schema.decodeUnknownEffect(
    ChatCompletionEnvelopeSchema,
  )(rawRecord).pipe(
    Effect.mapError(
      () =>
        new TogetherTwinHttpError({
          status: 400,
          errorType: "invalid_request_error",
          param: null,
          code: "invalid_request",
          message:
            'Request body must include a string "model" and a non-empty "messages" array.',
        }),
    ),
  );

  if (!TOGETHER_MODEL_RE.test(envelope.model)) {
    return yield* new TogetherTwinHttpError({
      status: 404,
      errorType: "invalid_request_error",
      param: "model",
      code: "model_not_found",
      message: `Unable to access non-namespaced model "${envelope.model}". Together AI requires "<org>/<model>" identifiers.`,
    });
  }

  const { store: _ignoredStore, ...forwardable } = rawRecord;
  return {
    model: envelope.model,
    forwardBodyJson: JSON.stringify(forwardable),
  };
});
