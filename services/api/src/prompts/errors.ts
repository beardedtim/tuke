import { Schema } from "effect";

export class PromptLoadError extends Schema.TaggedError<PromptLoadError>()(
  "PromptLoadError",
  {
    message: Schema.String,
    filePath: Schema.optional(Schema.String),
  },
) {}

export class PromptComposeError extends Schema.TaggedError<PromptComposeError>()(
  "PromptComposeError",
  {
    message: Schema.String,
    promptId: Schema.optional(Schema.String),
  },
) {}
