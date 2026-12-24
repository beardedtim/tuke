import {
  Api,
  type CorpusItemNotFoundError,
  CorpusNotIndexedError,
  type InvalidCorpusQueryError,
  type InvalidScriptureRefError,
} from "@tuke/api-contract";
import { Effect } from "effect";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import type { CorpusDbError, CorpusEmbeddingError } from "./errors.ts";
import { CorpusService } from "./service.ts";

type AnyCorpusDomainError =
  | InvalidCorpusQueryError
  | InvalidScriptureRefError
  | CorpusItemNotFoundError
  | CorpusEmbeddingError
  | CorpusDbError;

type MappedCorpusError<E> = E extends CorpusEmbeddingError
  ? CorpusNotIndexedError
  : E extends CorpusDbError
    ? HttpApiError.ServiceUnavailable
    : E;

const mapCorpusErrors = <A, E extends AnyCorpusDomainError, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, MappedCorpusError<E>, R> =>
  effect.pipe(
    Effect.tapError((err) =>
      err._tag === "CorpusDbError"
        ? Effect.logWarning("Corpus database error", err)
        : Effect.void,
    ),
    Effect.mapError((err) => {
      if (err._tag === "CorpusEmbeddingError") {
        return new CorpusNotIndexedError({
          message: err.message,
        }) as MappedCorpusError<E>;
      }
      if (err._tag === "CorpusDbError") {
        return new HttpApiError.ServiceUnavailable() as MappedCorpusError<E>;
      }
      return err as MappedCorpusError<E>;
    }),
  );

function splitTranslations(raw: string | undefined): ReadonlyArray<string> {
  if (raw === undefined) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export const CorpusApiHandlers = HttpApiBuilder.group(
  Api,
  "corpus",
  Effect.fn("CorpusApiHandlers")(function* (handlers) {
    const corpus = yield* CorpusService;

    return handlers.handleAll({
      sources: () => mapCorpusErrors(corpus.describeCorpus()),

      authors: ({ query }) =>
        mapCorpusErrors(corpus.findAuthors(query)).pipe(
          Effect.map((authors) => ({ authors: [...authors] })),
        ),

      search: Effect.fn("CorpusApiHandlers.search")(function* ({ payload }) {
        yield* Effect.annotateCurrentSpan({
          "tuke.corpus.query": payload.query,
        });
        const res = yield* mapCorpusErrors(corpus.searchPassages(payload));
        if (res.total === 0) {
          const overview = yield* mapCorpusErrors(corpus.describeCorpus());
          if (!overview.indexed) {
            return yield* new CorpusNotIndexedError({
              message:
                "Corpus is not indexed yet. Run `task corpus:index` to populate the corpus.",
            });
          }
        }
        yield* Effect.annotateCurrentSpan({
          "tuke.corpus.retrieval_used": res.retrievalUsed,
          "tuke.corpus.hit_count": res.hits.length,
        });
        return res;
      }),

      getPassage: ({ params }) =>
        mapCorpusErrors(corpus.getPassage(params.passageId)),

      readScripture: ({ query }) => {
        const translations = splitTranslations(query.translations);
        return mapCorpusErrors(
          corpus.readScripture({
            ref: query.ref,
            ...(translations.length > 0 ? { translations } : {}),
          }),
        );
      },

      listBibleBooks: ({ query }) =>
        mapCorpusErrors(corpus.listBibleBooks(query)),

      listBibleChapters: ({ params, query }) =>
        mapCorpusErrors(corpus.listBibleChapters(params.book, query)),

      listWorkGroups: ({ query }) =>
        mapCorpusErrors(corpus.listWorkGroups(query)),

      listWorks: ({ query }) => {
        const { q, ...rest } = query;
        return mapCorpusErrors(
          corpus.listWorks({
            ...rest,
            ...(q !== undefined ? { query: q } : {}),
          }),
        );
      },

      getWorkOutline: ({ params }) =>
        mapCorpusErrors(corpus.getWorkOutline(params.source, params.workId)),

      readWorkUnit: ({ params }) =>
        mapCorpusErrors(
          corpus.readWorkUnit(params.source, params.workId, params.unitKey),
        ),
    });
  }),
);
