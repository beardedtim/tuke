import { Effect, Predicate, Schema } from "effect";
import { TogetherTwinHttpError } from "./errors.ts";

const BEARER_HEADER_RE = /^Bearer\s+\S+$/u;
const TOGETHER_MODEL_RE = /^[^/\s]+\/[^/\s]+$/u;
const VALID_REASONING_EFFORTS = new Set(["low", "medium", "high", "max"]);
const MAX_EMBEDDING_DIMENSIONS = 16384;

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

export interface ValidatedEmbeddingsRequest {
  readonly model: string;
  readonly inputs: ReadonlyArray<string>;
  readonly dimensions?: number;
  readonly encodingFormat?: "float" | "base64";
  readonly forwardableRecord: Record<string, unknown>;
}

export function invalidRequestError(
  param: string | null,
  code: string,
  message: string,
): TogetherTwinHttpError {
  return new TogetherTwinHttpError({
    status: 400,
    errorType: "invalid_request_error",
    param,
    code,
    message,
  });
}

export function modelNotFoundError(): TogetherTwinHttpError {
  return new TogetherTwinHttpError({
    status: 404,
    errorType: "not_found",
    param: null,
    code: null,
    message: "Model not found",
  });
}

const parseJsonObject = Effect.fnUntraced(function* (
  rawBodyText: string,
): Effect.fn.Return<Record<string, unknown>, TogetherTwinHttpError> {
  return yield* Schema.decodeUnknownEffect(JsonRecordFromString)(
    rawBodyText,
  ).pipe(
    Effect.mapError(() =>
      invalidRequestError(null, "json_syntax_error", "Invalid JSON payload"),
    ),
  );
});

const requireModelField = Effect.fnUntraced(function* (
  rawRecord: Record<string, unknown>,
): Effect.fn.Return<string, TogetherTwinHttpError> {
  if (!Predicate.isString(rawRecord.model) || rawRecord.model.length === 0) {
    return yield* invalidRequestError(
      "model",
      "invalid_request",
      'Request body must include a non-empty string "model".',
    );
  }
  return rawRecord.model;
});

const requireNamespacedModel = Effect.fnUntraced(function* (
  model: string,
): Effect.fn.Return<void, TogetherTwinHttpError> {
  if (!TOGETHER_MODEL_RE.test(model)) {
    return yield* modelNotFoundError();
  }
});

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
  const rawRecord = yield* parseJsonObject(rawBodyText);
  const model = yield* requireModelField(rawRecord);

  if (!Array.isArray(rawRecord.messages)) {
    return yield* invalidRequestError(
      "messages",
      "invalid_request",
      'Request body must include a "messages" array.',
    );
  }

  if (rawRecord.messages.length === 0) {
    return yield* invalidRequestError(
      "messages",
      "empty_array",
      "messages: Invalid 'messages': empty array. Expected an array with minimum length 1, but got an empty array instead.",
    );
  }

  yield* Schema.decodeUnknownEffect(Schema.Array(ChatMessageRecordSchema))(
    rawRecord.messages,
  ).pipe(
    Effect.mapError(() =>
      invalidRequestError(
        "messages",
        "invalid_request",
        "Each entry in messages must be a JSON object.",
      ),
    ),
  );

  if (
    rawRecord.reasoning_effort !== undefined &&
    (!Predicate.isString(rawRecord.reasoning_effort) ||
      !VALID_REASONING_EFFORTS.has(rawRecord.reasoning_effort))
  ) {
    return yield* invalidRequestError(
      "reasoning_effort",
      "invalid_value",
      'Invalid "reasoning_effort". Expected one of: "low", "medium", "high", "max".',
    );
  }

  yield* requireNamespacedModel(model);

  const {
    store: _ignoredStore,
    reasoning_effort: _ignoredReasoningEffort,
    chat_template_kwargs: _ignoredTemplateKwargs,
    ...forwardable
  } = rawRecord;
  return {
    model,
    forwardBodyJson: JSON.stringify(forwardable),
  };
});

export const validateEmbeddingsPayload = Effect.fnUntraced(function* (
  rawBodyText: string,
): Effect.fn.Return<ValidatedEmbeddingsRequest, TogetherTwinHttpError> {
  const rawRecord = yield* parseJsonObject(rawBodyText);
  const model = yield* requireModelField(rawRecord);

  let inputs: ReadonlyArray<string>;
  if (Predicate.isString(rawRecord.input)) {
    if (rawRecord.input.trim().length === 0) {
      return yield* invalidRequestError(
        "input",
        "invalid_request",
        'Request body "input" must be a non-empty string or non-empty string array.',
      );
    }
    inputs = [rawRecord.input];
  } else if (Array.isArray(rawRecord.input)) {
    if (rawRecord.input.length === 0) {
      return yield* invalidRequestError(
        "input",
        "empty_array",
        "input: Invalid 'input': empty array. Expected an array with minimum length 1, but got an empty array instead.",
      );
    }
    const normalized: string[] = [];
    for (const item of rawRecord.input) {
      if (!Predicate.isString(item) || item.trim().length === 0) {
        return yield* invalidRequestError(
          "input",
          "invalid_request",
          "Each entry in input must be a non-empty string.",
        );
      }
      normalized.push(item);
    }
    inputs = normalized;
  } else {
    return yield* invalidRequestError(
      "input",
      "invalid_request",
      'Request body must include a non-empty string or string array "input".',
    );
  }

  let dimensions: number | undefined;
  if (rawRecord.dimensions !== undefined) {
    const candidate = rawRecord.dimensions;
    if (
      !Predicate.isNumber(candidate) ||
      !Number.isInteger(candidate) ||
      candidate < 1 ||
      candidate > MAX_EMBEDDING_DIMENSIONS
    ) {
      return yield* invalidRequestError(
        "dimensions",
        "invalid_value",
        `Invalid "dimensions". Expected an integer between 1 and ${MAX_EMBEDDING_DIMENSIONS}.`,
      );
    }
    dimensions = candidate;
  }

  let encodingFormat: "float" | "base64" | undefined;
  if (rawRecord.encoding_format !== undefined) {
    if (
      rawRecord.encoding_format !== "float" &&
      rawRecord.encoding_format !== "base64"
    ) {
      return yield* invalidRequestError(
        "encoding_format",
        "invalid_value",
        'Invalid "encoding_format". Expected "float" or "base64".',
      );
    }
    encodingFormat = rawRecord.encoding_format;
  }

  yield* requireNamespacedModel(model);

  return {
    model,
    inputs,
    ...(dimensions !== undefined ? { dimensions } : {}),
    ...(encodingFormat !== undefined ? { encodingFormat } : {}),
    forwardableRecord: { ...rawRecord },
  };
});
