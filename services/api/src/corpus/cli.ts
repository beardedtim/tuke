import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { CorpusEmbedder, DEFAULT_EMBEDDING_PROFILE } from "./embedding.ts";
import { type IndexSourceTarget, indexCorpus } from "./indexer.ts";
import { CorpusService } from "./service.ts";
import type { PublicSourceKey } from "./taxonomy.ts";
import {
  type EmbedReport,
  embedPassages,
  ensureHnswIndex,
  importEmbeddingsFromPostgres,
  pruneOrphanEmbeddings,
} from "./vector.ts";

const PUBLIC_SOURCES = ["ccel", "bible", "sefaria", "pseudepigrapha"] as const;
const INDEX_TARGETS = [
  "all",
  "ccel",
  "bible",
  "sefaria",
  "pseudepigrapha",
  "openbible",
] as const;

const indexCommand = Command.make(
  "index",
  {
    source: Argument.String("source").pipe(
      Argument.optional,
      Argument.withDescription(
        "Corpus source to index: all, ccel, bible, sefaria, pseudepigrapha, openbible",
      ),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Re-index files even when sha256 matches"),
    ),
    limit: Flag.Int("limit").pipe(
      Flag.optional,
      Flag.withDescription("Optional document/row limit for smoke runs"),
    ),
  },
  Effect.fn("corpus.cli.index")(function* ({ source, force, limit }) {
    const chosen = Option.isSome(source) ? source.value : "all";
    const target: IndexSourceTarget = (
      INDEX_TARGETS as ReadonlyArray<string>
    ).includes(chosen)
      ? (chosen as IndexSourceTarget)
      : "all";
    const reports = yield* indexCorpus({
      source: target,
      force,
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
    });
    yield* Console.log(JSON.stringify(reports, null, 2));
  }),
).pipe(
  Command.withDescription("Index local gitignored data/corpus into ParadeDB"),
);

const statsCommand = Command.make(
  "stats",
  {},
  Effect.fn("corpus.cli.stats")(function* () {
    const service = yield* CorpusService;
    const overview = yield* service.describeCorpus();
    yield* Console.log(JSON.stringify(overview, null, 2));
  }),
).pipe(Command.withDescription("Show indexed corpus counts"));

const searchCommand = Command.make(
  "search",
  {
    query: Argument.String("query").pipe(
      Argument.withDescription("Keywords or phrase to search"),
    ),
    source: Flag.Literals("source", PUBLIC_SOURCES).pipe(Flag.optional),
    author: Flag.String("author").pipe(Flag.optional),
    era: Flag.String("era").pipe(Flag.optional),
    tradition: Flag.String("tradition").pipe(Flag.optional),
    translation: Flag.String("translation").pipe(Flag.optional),
    collection: Flag.String("collection").pipe(Flag.optional),
    mode: Flag.Literals("mode", ["any", "all", "phrase"]).pipe(
      Flag.withDefault("any"),
    ),
    retrieval: Flag.Literals("retrieval", ["bm25", "vector", "hybrid"]).pipe(
      Flag.withDefault("hybrid"),
    ),
    limit: Flag.Int("limit").pipe(Flag.withDefault(10)),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  Effect.fn("corpus.cli.search")(function* (args) {
    const service = yield* CorpusService;
    const filters: Record<string, string> = {};
    if (Option.isSome(args.author)) filters.author = args.author.value;
    if (Option.isSome(args.era)) filters.era = args.era.value;
    if (Option.isSome(args.tradition)) filters.tradition = args.tradition.value;
    if (Option.isSome(args.translation)) {
      filters.translation = args.translation.value;
    }
    if (Option.isSome(args.collection)) {
      filters.collection = args.collection.value;
    }
    const scopes = Option.isSome(args.source)
      ? [{ source: args.source.value as PublicSourceKey, filters }]
      : undefined;
    const result = yield* service.searchPassages({
      query: args.query,
      mode: args.mode,
      retrieval: args.retrieval,
      limit: args.limit,
      ...(scopes ? { scopes } : {}),
    });
    if (args.json) {
      yield* Console.log(JSON.stringify(result, null, 2));
      return;
    }
    yield* Console.log(
      `Found ${result.total} passage(s) (${result.retrievalUsed}):`,
    );
    for (const hit of result.hits) {
      yield* Console.log(`- [${hit.source}] ${hit.where} (${hit.by})`);
      yield* Console.log(`  ${hit.snippet}`);
    }
  }),
).pipe(
  Command.withDescription("Search indexed passages (bm25, vector, or hybrid)"),
);

export function formatEmbedProgress(progress: EmbedReport): string {
  const total = progress.embedded + progress.remaining;
  const pct =
    total > 0 ? ((progress.embedded / total) * 100).toFixed(1) : "100.0";
  const rate = progress.seconds > 0 ? progress.embedded / progress.seconds : 0;
  const eta = rate > 0 ? Math.ceil(progress.remaining / rate) : 0;
  return `[embed] ${progress.profile}: ${progress.embedded}/${total} (${pct}%) | remaining=${progress.remaining} | elapsed=${progress.seconds.toFixed(1)}s | rate=${rate.toFixed(1)}/s | eta=${eta}s`;
}

const embedCommand = Command.make(
  "embed",
  {
    source: Flag.Literals("source", PUBLIC_SOURCES).pipe(Flag.optional),
    limit: Flag.Int("limit").pipe(Flag.optional),
    batchSize: Flag.Int("batch-size").pipe(Flag.withDefault(32)),
    prune: Flag.Boolean("prune").pipe(Flag.withDefault(false)),
    buildIndex: Flag.Boolean("build-index").pipe(Flag.withDefault(false)),
  },
  Effect.fn("corpus.cli.embed")(function* ({
    source,
    limit,
    batchSize,
    prune,
    buildIndex,
  }) {
    const embedder = yield* CorpusEmbedder;
    const cons = yield* Console.Console;
    const logProgress = (line: string) => {
      cons.error(line);
    };
    const pruned = prune
      ? yield* pruneOrphanEmbeddings(embedder.profile.key)
      : undefined;
    if (pruned !== undefined) {
      logProgress(`[embed] pruned ${pruned} orphan embedding(s)`);
    }
    const sourceLabel = Option.isSome(source) ? ` source=${source.value}` : "";
    const limitLabel = Option.isSome(limit) ? ` limit=${limit.value}` : "";
    logProgress(
      `[embed] starting profile=${embedder.profile.key} batchSize=${batchSize}${sourceLabel}${limitLabel}`,
    );
    const report = yield* embedPassages({
      batchSize,
      ...(Option.isSome(source)
        ? { source: source.value as PublicSourceKey }
        : {}),
      ...(Option.isSome(limit) ? { limit: limit.value } : {}),
      onProgress: (progress) => {
        logProgress(formatEmbedProgress(progress));
      },
    });
    if (buildIndex) {
      logProgress(`[embed] ensuring HNSW index for ${embedder.profile.key}`);
    }
    const indexBuilt = buildIndex
      ? yield* ensureHnswIndex(embedder.profile)
      : undefined;
    if (indexBuilt !== undefined) {
      logProgress(
        `[embed] HNSW index ${indexBuilt ? "created" : "already exists"}`,
      );
    }
    yield* Console.log(
      JSON.stringify(
        {
          ...(pruned !== undefined ? { pruned } : {}),
          report,
          ...(indexBuilt !== undefined ? { indexBuilt } : {}),
        },
        null,
        2,
      ),
    );
  }),
).pipe(
  Command.withDescription("Compute resumable passage embeddings into pgvector"),
);

const importEmbeddingsCommand = Command.make(
  "import-embeddings",
  {
    fromUrl: Flag.String("from-url"),
    profile: Flag.String("profile").pipe(
      Flag.withDefault(DEFAULT_EMBEDDING_PROFILE),
    ),
    batchSize: Flag.Int("batch-size").pipe(Flag.withDefault(500)),
  },
  Effect.fn("corpus.cli.importEmbeddings")(function* ({
    fromUrl,
    profile,
    batchSize,
  }) {
    const summary = yield* importEmbeddingsFromPostgres({
      fromUrl,
      profile,
      batchSize,
    });
    yield* Console.log(JSON.stringify(summary, null, 2));
  }),
).pipe(
  Command.withDescription(
    "Import precomputed embeddings from another Postgres database",
  ),
);

const scriptureCommand = Command.make(
  "scripture",
  {
    ref: Argument.String("ref").pipe(
      Argument.withDescription('Scripture reference (e.g. "John 3:16")'),
    ),
    translations: Flag.String("translations").pipe(Flag.optional),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  Effect.fn("corpus.cli.scripture")(function* ({ ref, translations, json }) {
    const service = yield* CorpusService;
    const list = Option.isSome(translations)
      ? translations.value
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const result = yield* service.readScripture({
      ref,
      ...(list && list.length > 0 ? { translations: list } : {}),
    });
    if (json) {
      yield* Console.log(JSON.stringify(result, null, 2));
      return;
    }
    yield* Console.log(
      `${result.displayLabel} (${result.osisRef}) — ${result.verses.length} verse(s), ${result.crossReferences.length} cross-ref(s), ${result.citingClassics.length} classic citation(s)`,
    );
    for (const v of result.verses) {
      yield* Console.log(`[${v.translation}] ${v.label}: ${v.text}`);
    }
  }),
).pipe(
  Command.withDescription("Read a Scripture reference with cross-references"),
);

const outlineCommand = Command.make(
  "outline",
  {
    source: Argument.Literals("source", PUBLIC_SOURCES),
    workId: Argument.String("workId"),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  Effect.fn("corpus.cli.outline")(function* ({ source, workId, json }) {
    const service = yield* CorpusService;
    const outline = yield* service.getWorkOutline(source, workId);
    if (json) {
      yield* Console.log(JSON.stringify(outline, null, 2));
      return;
    }
    yield* Console.log(`${outline.work.title} (${outline.units.length} units)`);
    for (const unit of outline.units) {
      yield* Console.log(
        `${"  ".repeat(unit.depth)}- ${unit.unitKey}: ${unit.title}`,
      );
    }
  }),
).pipe(Command.withDescription("Print a work's hierarchical outline"));

const readCommand = Command.make(
  "read",
  {
    source: Argument.Literals("source", PUBLIC_SOURCES),
    workId: Argument.String("workId"),
    unitKey: Argument.String("unitKey"),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  Effect.fn("corpus.cli.read")(function* ({ source, workId, unitKey, json }) {
    const service = yield* CorpusService;
    const unit = yield* service.readWorkUnit(source, workId, unitKey);
    if (json) {
      yield* Console.log(JSON.stringify(unit, null, 2));
      return;
    }
    yield* Console.log(`${unit.work.title} — ${unit.title}`);
    for (const block of unit.blocks) {
      if ("text" in block) {
        yield* Console.log(block.text);
      } else if (block.kind === "poetry") {
        yield* Console.log(block.lines.join("\n"));
      }
    }
  }),
).pipe(Command.withDescription("Read a full work unit with notes and refs"));

export const corpusCommand = Command.make("corpus").pipe(
  Command.withDescription("Direct theological corpus indexer and reader CLI"),
  Command.withSubcommands([
    indexCommand,
    statsCommand,
    searchCommand,
    scriptureCommand,
    outlineCommand,
    readCommand,
    embedCommand,
    importEmbeddingsCommand,
  ]),
);
