import { Schema } from "effect";
import { HttpServerResponse } from "effect/http";

export class TogetherTwinHttpError extends Schema.TaggedError<TogetherTwinHttpError>()(
  "TogetherTwinHttpError",
  {
    status: Schema.Int,
    message: Schema.String,
    errorType: Schema.String,
    param: Schema.NullOr(Schema.String),
    code: Schema.String,
  },
) {}

export function toErrorResponse(
  err: TogetherTwinHttpError,
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.jsonUnsafe(
    {
      error: {
        message: err.message,
        type: err.errorType,
        param: err.param,
        code: err.code,
      },
    },
    { status: err.status },
  );
}
