import { Schema } from "effect";
import { HttpServerResponse } from "effect/http";

export class TogetherTwinHttpError extends Schema.TaggedError<TogetherTwinHttpError>()(
  "TogetherTwinHttpError",
  {
    status: Schema.Int,
    message: Schema.String,
    errorType: Schema.String,
    param: Schema.NullOr(Schema.String),
    code: Schema.NullOr(Schema.String),
  },
) {}

export function toErrorResponse(
  err: TogetherTwinHttpError,
): HttpServerResponse.HttpServerResponse {
  const errorPayload: {
    readonly message: string;
    readonly type: string;
    readonly param: string | null;
    readonly code?: string;
  } =
    err.code === null
      ? {
          message: err.message,
          type: err.errorType,
          param: err.param,
        }
      : {
          message: err.message,
          type: err.errorType,
          param: err.param,
          code: err.code,
        };

  return HttpServerResponse.jsonUnsafe(
    { error: errorPayload },
    { status: err.status },
  );
}
