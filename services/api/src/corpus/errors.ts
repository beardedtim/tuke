import { Schema } from "effect";

export class CorpusParseError extends Schema.TaggedError<CorpusParseError>()(
  "CorpusParseError",
  {
    source: Schema.String,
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
