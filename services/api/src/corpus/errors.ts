import { Schema } from "effect";

export class CorpusParseError extends Schema.TaggedError<CorpusParseError>()(
  "CorpusParseError",
  {
    source: Schema.String,
    message: Schema.String,
  },
) {}

export class InvalidScriptureRefError extends Schema.TaggedError<InvalidScriptureRefError>()(
  "InvalidScriptureRefError",
  {
    input: Schema.String,
    message: Schema.String,
  },
) {}

export class CorpusDirectoryMissingError extends Schema.TaggedError<CorpusDirectoryMissingError>()(
  "CorpusDirectoryMissingError",
  {
    path: Schema.String,
    message: Schema.String,
  },
) {}

export class CorpusItemNotFoundError extends Schema.TaggedError<CorpusItemNotFoundError>()(
  "CorpusItemNotFoundError",
  {
    kind: Schema.String,
    identifier: Schema.String,
    message: Schema.String,
  },
) {}

export class InvalidCorpusQueryError extends Schema.TaggedError<InvalidCorpusQueryError>()(
  "InvalidCorpusQueryError",
  {
    code: Schema.Literals([
      "empty_query",
      "unknown_source",
      "unknown_filter",
      "invalid_value",
      "invalid_cursor",
    ]),
    message: Schema.String,
    source: Schema.optional(Schema.String),
    filter: Schema.optional(Schema.String),
  },
) {}

export class CorpusDbError extends Schema.TaggedError<CorpusDbError>()(
  "CorpusDbError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class CorpusEmbeddingError extends Schema.TaggedError<CorpusEmbeddingError>()(
  "CorpusEmbeddingError",
  {
    message: Schema.String,
    status: Schema.optional(Schema.Int),
    cause: Schema.optional(Schema.Defect()),
  },
) {}
