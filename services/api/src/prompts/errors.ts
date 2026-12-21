import { Schema } from "effect";

export class PromptLoadError extends Schema.TaggedError<PromptLoadError>()(
  "PromptLoadError",
  {
    message: Schema.String,
    filePath: Schema.optional(Schema.String),
  },
) {}
