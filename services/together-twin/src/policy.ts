import { Effect, Predicate, Schema } from "effect";
import { TogetherTwinHttpError } from "./errors.ts";

const BEARER_HEADER_RE = /^Bearer\s+\S+$/u;
const TOGETHER_MODEL_RE = /^[^/\s]+\/[^/\s]+$/u;
const VALID_REASONING_EFFORTS = new Set(["low", "medium", "high", "max"]);

const MISSING_API_KEY_MESSAGE =
  "Missing API key. You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY) You can find your API key at https://api.together.ai/settings/api-keys.";

const INVALID_API_KEY_MESSAGE =
  "Invalid API key provided. You can find your API key at https://api.together.ai/settings/api-keys.";

const JsonRecordFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);

const ChatMessageRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

export interface ValidatedChatCompletion {
  readonly model: string;
  readonly forwardBodyJson: string;
}

export const validateBearerAuth = Effect.fnUntraced(function* (
  authorizationHeader: string | undefined,
): Effect.fn.Return<string, TogetherTwinHttpError> {
  const trimmed = authorizationHeader?.trim() ?? "";
  if (trimmed.length === 0) {
    return yield* new TogetherTwinHttpError({
      status: 401,
      errorType: "invalid_request_error",
      param: null,
      code: "missing_api_key",
      message: MISSING_API_KEY_MESSAGE,
    });
  }
  if (!BEARER_HEADER_RE.test(trimmed)) {
    return yield* new TogetherTwinHttpError({
      status: 401,
      errorType: "invalid_request_error",
      param: null,
      code: "invalid_api_key",
      message: INVALID_API_KEY_MESSAGE,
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
          code: "json_syntax_error",
          message: "Invalid JSON payload",
        }),
    ),
  );

  if (!Predicate.isString(rawRecord.model) || rawRecord.model.length === 0) {
    return yield* new TogetherTwinHttpError({
      status: 400,
      errorType: "invalid_request_error",
      param: "model",
      code: "invalid_request",
      message: 'Request body must include a non-empty string "model".',
    });
  }

  if (!Array.isArray(rawRecord.messages)) {
    return yield* new TogetherTwinHttpError({
      status: 400,
      errorType: "invalid_request_error",
      param: "messages",
      code: "invalid_request",
      message: 'Request body must include a "messages" array.',
    });
  }

  if (rawRecord.messages.length === 0) {
    return yield* new TogetherTwinHttpError({
      status: 400,
      errorType: "invalid_request_error",
      param: "messages",
      code: "empty_array",
      message:
        "messages: Invalid 'messages': empty array. Expected an array with minimum length 1, but got an empty array instead.",
    });
  }

  yield* Schema.decodeUnknownEffect(Schema.Array(ChatMessageRecordSchema))(
    rawRecord.messages,
  ).pipe(
    Effect.mapError(
      () =>
        new TogetherTwinHttpError({
          status: 400,
          errorType: "invalid_request_error",
          param: "messages",
          code: "invalid_request",
          message: "Each entry in messages must be a JSON object.",
        }),
    ),
  );

  if (
    rawRecord.reasoning_effort !== undefined &&
    (!Predicate.isString(rawRecord.reasoning_effort) ||
      !VALID_REASONING_EFFORTS.has(rawRecord.reasoning_effort))
  ) {
    return yield* new TogetherTwinHttpError({
      status: 400,
      errorType: "invalid_request_error",
      param: "reasoning_effort",
      code: "invalid_value",
      message:
        'Invalid "reasoning_effort". Expected one of: "low", "medium", "high", "max".',
    });
  }

  if (!TOGETHER_MODEL_RE.test(rawRecord.model)) {
    return yield* new TogetherTwinHttpError({
      status: 404,
      errorType: "not_found",
      param: null,
      code: null,
      message: "Model not found",
    });
  }

  const {
    store: _ignoredStore,
    reasoning_effort: _ignoredReasoningEffort,
    chat_template_kwargs: _ignoredTemplateKwargs,
    ...forwardable
  } = rawRecord;
  return {
    model: rawRecord.model,
    forwardBodyJson: JSON.stringify(forwardable),
  };
});
