import { PgClient } from "@effect/sql-pg";
import { Clock, Context, Effect, Layer, Predicate, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  CorpusEmbedder,
  type CorpusEmbedderService,
  DEFAULT_EMBEDDING_PROFILE,
  type EmbeddingProfile,
  formatPassageForEmbedding,
  formatQueryForEmbedding,
  formatWhere,
} from "./embedding.ts";
import { CorpusDbError, CorpusEmbeddingError } from "./errors.ts";
import {
  PUBLIC_TO_STORED_SOURCE,
  type PublicSourceKey,
  type StoredSourceKey,
} from "./taxonomy.ts";

export const EXACT_BELOW = 150_000;
export const SNIPPET_CHARS = 300;
export const HNSW_DEFAULT_CANDIDATES = 200;
export const HNSW_DEFAULT_EF_SEARCH = 200;

const PG_IDENT_RE = /^[a-z_][a-z0-9_]*$/iu;
const PG_MEMORY_RE = /^\d+(?:MB|GB)$/u;
const PROFILE_KEY_RE = /^[a-zA-Z0-9_-]+$/u;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const ALL_STORED_SOURCES_COUNT = Object.keys(PUBLIC_TO_STORED_SOURCE).length;
const MAX_HNSW_EF_SEARCH = 1000;

const CANDIDATE_SELECT_COLUMNS = `p.uuid, d.source, p.kind, d.external_id, d.title, d.author_id,
       d.author_name, d.credit, d.era, d.traditions, d.collection,
       d.collection_name, p.section_path, p.unit_key, p.ref, p.label,
       p.editorial, p.body, p.fingerprint`;

export interface EmbedReport {
  readonly profile: string;
  readonly embedded: number;
  readonly remaining: number;
  readonly seconds: number;
}

export interface VectorSearchParams {
  readonly query: string;
  readonly notes: "include" | "exclude" | "only";
  readonly scopes: ReadonlyArray<{
    readonly storedSource: StoredSourceKey;
    readonly documentIds: ReadonlyArray<number> | null;
    readonly excludeEditorial: boolean;
  }>;
  readonly limit: number;
}

export type VectorCandidateRow = Record<string, unknown>;

interface PassageToEmbedRow {
  readonly id: string | number;
  readonly uuid: string;
  readonly source: string;
  readonly title: string;
  readonly label: string;
  readonly collection: string;
  readonly section_path: ReadonlyArray<string> | null;
  readonly kind: string;
  readonly body: string;
}

export function formatVector(vector: ReadonlyArray<number>): string {
  return `[${vector.map((x) => Number(x.toPrecision(5))).join(",")}]`;
}

export function hnswIndexName(profile: EmbeddingProfile): string {
  const sanitized = profile.key.toLowerCase().replace(/[^a-z0-9]/gu, "_");
  return `corpus_embeddings_hnsw_${sanitized}_${profile.indexDims}`;
}

export function truncateVectorSnippet(
  body: string,
  maxChars = SNIPPET_CHARS,
): string {
  if (body.length <= maxChars) return body;
  const slice = body.slice(0, maxChars);
  const trimmed = slice.replace(/\s+\S*$/u, "");
  return `${trimmed.length > 0 ? trimmed : slice}\u2026`;
}

function dbError(message: string, cause?: unknown): CorpusDbError {
  return new CorpusDbError(
    cause === undefined ? { message } : { message, cause },
  );
}

function queryRows<A extends object = Record<string, unknown>>(
  sql: SqlClient.SqlClient,
  statement: string,
  params: ReadonlyArray<unknown> | undefined,
  message: string,
): Effect.Effect<ReadonlyArray<A>, CorpusDbError> {
  return sql
    .unsafe<A>(statement, params ? [...params] : undefined)
    .pipe(Effect.mapError((cause) => dbError(message, cause)));
}

function unwrapCause(value: object): unknown {
  return "reason" in value
    ? value.reason
    : "cause" in value
      ? value.cause
      : undefined;
}

function isMissingTable(cause: unknown): boolean {
  for (
    let node: unknown = cause, depth = 0;
    depth < 5 && Predicate.isObject(node);
    node = unwrapCause(node), depth += 1
  ) {
    if (node.code === "42P01") return true;
    if (
      typeof node.message === "string" &&
      node.message.includes("does not exist")
    ) {
      return true;
    }
  }
  return false;
}

function validatePositiveInt(
  value: number,
  label: string,
): Effect.Effect<number, CorpusDbError> {
  return Number.isInteger(value) && value > 0
    ? Effect.succeed(value)
    : Effect.fail(dbError(`${label} must be a positive integer.`));
}

function hasHnswIndex(
  sql: SqlClient.SqlClient,
  profile: EmbeddingProfile,
): Effect.Effect<boolean, CorpusDbError> {
  return queryRows(
    sql,
    "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1",
    [hnswIndexName(profile)],
    "Failed to check existing HNSW index.",
  ).pipe(Effect.map((rows) => rows.length > 0));
}

function buildScopeClauses(
  scopes: VectorSearchParams["scopes"],
  params: unknown[],
  cols: {
    readonly source: string;
    readonly docId: string;
    readonly editorial?: string;
  },
): ReadonlyArray<string> {
  return scopes.map((scope) => {
    params.push(scope.storedSource);
    const parts = [`${cols.source} = $${params.length}`];
    if (scope.documentIds !== null) {
      params.push([...scope.documentIds]);
      parts.push(`${cols.docId} = ANY($${params.length}::bigint[])`);
    }
    if (cols.editorial !== undefined && scope.excludeEditorial) {
      parts.push(`${cols.editorial} = false`);
    }
    return `(${parts.join(" AND ")})`;
  });
}

function selectRankedFromCandidates(
  rerankExpr: string,
  tailClause: string,
): string {
  return `SELECT ${CANDIDATE_SELECT_COLUMNS},
       1 - (${rerankExpr}) AS score
FROM c
JOIN corpus_passages p ON p.id = c.id
JOIN corpus_embeddings e ON e.profile = $1 AND e.passage_uuid = p.uuid
JOIN corpus_documents d ON d.id = p.document_id
ORDER BY score DESC, p.id${tailClause}`;
}

export function resolveVectorSchema(
  sql: SqlClient.SqlClient,
): Effect.Effect<string, CorpusDbError> {
  return queryRows<{ readonly nspname?: unknown }>(
    sql,
    `SELECT n.nspname
     FROM pg_extension e
     JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'vector'`,
    undefined,
    "Failed to resolve pgvector extension schema.",
  ).pipe(
    Effect.flatMap((rows) => {
      const schema = rows[0]?.nspname;
      if (typeof schema !== "string" || !PG_IDENT_RE.test(schema)) {
        return Effect.fail(
          dbError("pgvector extension schema is missing or invalid."),
        );
      }
      return Effect.succeed(schema);
    }),
  );
}

export function hasProfileEmbeddings(
  sql: SqlClient.SqlClient,
  profileKey: string,
): Effect.Effect<boolean, CorpusDbError> {
  return queryRows(
    sql,
    "SELECT 1 FROM corpus_embeddings WHERE profile = $1 LIMIT 1",
    [profileKey],
    "Failed to check corpus embeddings availability.",
  ).pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.catchTag("CorpusDbError", (err) =>
      isMissingTable(err.cause) ? Effect.succeed(false) : Effect.fail(err),
    ),
  );
}

function selectEmbeddingProgress(
  sql: SqlClient.SqlClient,
  profileKey: string,
  storedSource: StoredSourceKey | undefined,
): Effect.Effect<
  { readonly embedded: number; readonly total: number },
  CorpusDbError
> {
  const sourceWhere = storedSource ? " WHERE p.source = $2" : "";
  const params = storedSource ? [profileKey, storedSource] : [profileKey];
  return queryRows<{
    readonly embedded: string | number;
    readonly total: string | number;
  }>(
    sql,
    `SELECT COUNT(e.passage_uuid)::int AS embedded, COUNT(*)::int AS total
     FROM corpus_passages p
     LEFT JOIN corpus_embeddings e
       ON e.profile = $1 AND e.passage_uuid = p.uuid${sourceWhere}`,
    params,
    "Failed to count corpus embedding progress.",
  ).pipe(
    Effect.map((rows) => ({
      embedded: Number(rows[0]?.embedded ?? 0),
      total: Number(rows[0]?.total ?? 0),
    })),
  );
}

export function embedPassages(options?: {
  readonly source?: PublicSourceKey;
  readonly limit?: number;
  readonly batchSize?: number;
  readonly onProgress?: (report: EmbedReport) => void;
}): Effect.Effect<
  EmbedReport,
  CorpusDbError | CorpusEmbeddingError,
  SqlClient.SqlClient | CorpusEmbedder
> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const embedder = yield* CorpusEmbedder;
    const profile = embedder.profile;
    const batchSize = yield* validatePositiveInt(
      options?.batchSize ?? 32,
      "Embedding batchSize",
    );
    const limit = options?.limit;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      return yield* Effect.fail(
        dbError("Embedding limit must be a non-negative integer."),
      );
    }

    const schema = yield* resolveVectorSchema(sql);
    const storedSource = options?.source
      ? PUBLIC_TO_STORED_SOURCE[options.source]
      : undefined;
    const counts = yield* selectEmbeddingProgress(
      sql,
      profile.key,
      storedSource,
    );
    const startedMs = yield* Clock.currentTimeMillis;

    let after = 0;
    let embedded = 0;

    while (limit === undefined || embedded < limit) {
      const take =
        limit !== undefined ? Math.min(batchSize, limit - embedded) : batchSize;
      const selectParams: unknown[] = storedSource
        ? [profile.key, after, storedSource, take]
        : [profile.key, after, take];
      const sourceClause = storedSource ? " AND p.source = $3" : "";
      const limitParam = storedSource ? "$4" : "$3";
      const rows = yield* queryRows<PassageToEmbedRow>(
        sql,
        `SELECT p.id, p.uuid::text AS uuid, p.source, d.title, p.label,
                d.collection, p.section_path, p.kind, p.body
         FROM corpus_passages p
         JOIN corpus_documents d ON d.id = p.document_id
         WHERE p.id > $2${sourceClause}
           AND NOT EXISTS (
             SELECT 1 FROM corpus_embeddings e
             WHERE e.profile = $1 AND e.passage_uuid = p.uuid
           )
         ORDER BY p.id
         LIMIT ${limitParam}`,
        selectParams,
        "Failed to select passages for embedding.",
      );
      if (rows.length === 0) break;

      const texts = rows.map((row) =>
        formatPassageForEmbedding(
          formatWhere({
            source: row.source,
            title: row.title,
            label: row.label,
            collection: row.collection,
            sectionPath: Array.isArray(row.section_path)
              ? row.section_path
              : [],
          }),
          row.kind === "note",
          row.body,
        ),
      );
      const vectors = yield* embedder.embed(texts);
      if (vectors.length !== rows.length) {
        return yield* Effect.fail(
          new CorpusEmbeddingError({
            message: `Expected ${rows.length} embedding(s), received ${vectors.length}.`,
          }),
        );
      }

      const uuids = rows.map((row) => row.uuid);
      const formatted = vectors.map((vec) => formatVector(vec));
      yield* sql
        .withTransaction(
          sql.unsafe(
            `INSERT INTO corpus_embeddings (profile, passage_uuid, embedding)
             SELECT $1, v.uuid, v.emb::${schema}.halfvec
             FROM UNNEST($2::uuid[], $3::text[]) AS v(uuid, emb)
             ON CONFLICT DO NOTHING`,
            [profile.key, uuids, formatted],
          ),
        )
        .pipe(
          Effect.mapError((cause) =>
            dbError("Failed to write passage embeddings.", cause),
          ),
        );

      const lastRow = rows[rows.length - 1];
      if (lastRow !== undefined) {
        after = Number(lastRow.id);
      }
      embedded += rows.length;
      const nowMs = yield* Clock.currentTimeMillis;
      options?.onProgress?.({
        profile: profile.key,
        embedded,
        remaining: Math.max(0, counts.total - (counts.embedded + embedded)),
        seconds: (nowMs - startedMs) / 1000,
      });
    }

    const endMs = yield* Clock.currentTimeMillis;
    return {
      profile: profile.key,
      embedded,
      remaining: Math.max(0, counts.total - (counts.embedded + embedded)),
      seconds: (endMs - startedMs) / 1000,
    };
  });
}

export function ensureHnswIndex(
  profile: EmbeddingProfile,
  options?: { readonly memory?: string },
): Effect.Effect<boolean, CorpusDbError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const memory = options?.memory ?? "2GB";
    if (!PG_MEMORY_RE.test(memory)) {
      return yield* Effect.fail(
        dbError(`Invalid maintenance_work_mem value "${memory}".`),
      );
    }
    if (!PROFILE_KEY_RE.test(profile.key)) {
      return yield* Effect.fail(
        dbError(`Invalid embedding profile key "${profile.key}".`),
      );
    }
    yield* validatePositiveInt(profile.indexDims, "Profile indexDims");

    if (yield* hasHnswIndex(sql, profile)) {
      return false;
    }

    const schema = yield* resolveVectorSchema(sql);
    const name = hnswIndexName(profile);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql.unsafe(`SET LOCAL maintenance_work_mem = '${memory}'`);
          yield* sql.unsafe("SET LOCAL max_parallel_maintenance_workers = 0");
          yield* sql.unsafe(
            `CREATE INDEX ${name} ON corpus_embeddings USING hnsw ((${schema}.subvector(embedding, 1, ${profile.indexDims})::${schema}.halfvec(${profile.indexDims})) ${schema}.halfvec_cosine_ops) WHERE profile = '${profile.key}'`,
          );
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          dbError(`Failed to build HNSW index "${name}".`, cause),
        ),
      );
    return true;
  });
}

export function pruneOrphanEmbeddings(
  profileKey: string,
): Effect.Effect<number, CorpusDbError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* queryRows<{ readonly count: string | number }>(
      sql,
      `WITH deleted AS (
         DELETE FROM corpus_embeddings e
         WHERE e.profile = $1
           AND NOT EXISTS (
             SELECT 1 FROM corpus_passages p WHERE p.uuid = e.passage_uuid
           )
         RETURNING 1
       )
       SELECT COUNT(*)::int AS count FROM deleted`,
      [profileKey],
      "Failed to prune orphan embeddings.",
    );
    return Number(rows[0]?.count ?? 0);
  });
}

function copyEmbeddingsFrom(
  sourceSql: SqlClient.SqlClient,
  targetSql: SqlClient.SqlClient,
  schema: string,
  profile: string,
  batchSize: number,
): Effect.Effect<
  { readonly imported: number; readonly scanned: number },
  CorpusDbError
> {
  return Effect.gen(function* () {
    const tableRows = yield* queryRows<{
      readonly legacy: string | null;
      readonly current: string | null;
    }>(
      sourceSql,
      `SELECT to_regclass('search_embeddings')::text AS legacy,
              to_regclass('corpus_embeddings')::text AS current`,
      undefined,
      "Failed to inspect source embeddings table.",
    );
    const sourceTable = tableRows[0]?.legacy
      ? "search_embeddings"
      : tableRows[0]?.current
        ? "corpus_embeddings"
        : null;
    if (sourceTable === null) {
      return yield* Effect.fail(
        dbError(
          "Source database has neither search_embeddings nor corpus_embeddings table.",
        ),
      );
    }

    let cursor = ZERO_UUID;
    let scanned = 0;
    let imported = 0;

    while (true) {
      const batch = yield* queryRows<{
        readonly uuid: string;
        readonly emb: string;
      }>(
        sourceSql,
        `SELECT passage_uuid::text AS uuid, embedding::text AS emb
         FROM ${sourceTable}
         WHERE profile = $1 AND passage_uuid > $2::uuid
         ORDER BY passage_uuid
         LIMIT $3`,
        [profile, cursor, batchSize],
        "Failed to read embeddings batch from source database.",
      );
      if (batch.length === 0) break;

      scanned += batch.length;
      const uuids = batch.map((row) => row.uuid);
      const embs = batch.map((row) => row.emb);
      const inserted = yield* queryRows<{ readonly count: string | number }>(
        targetSql,
        `WITH inserted AS (
           INSERT INTO corpus_embeddings (profile, passage_uuid, embedding)
           SELECT $1, v.uuid, v.emb::${schema}.halfvec
           FROM UNNEST($2::uuid[], $3::text[]) AS v(uuid, emb)
           JOIN corpus_passages p ON p.uuid = v.uuid
           ON CONFLICT DO NOTHING
           RETURNING 1
         )
         SELECT COUNT(*)::int AS count FROM inserted`,
        [profile, uuids, embs],
        "Failed to insert imported embeddings batch.",
      );
      imported += Number(inserted[0]?.count ?? 0);

      const lastRow = batch[batch.length - 1];
      if (lastRow !== undefined) {
        cursor = lastRow.uuid;
      }
      if (batch.length < batchSize) break;
    }

    return { imported, scanned };
  });
}

export function importEmbeddingsFromPostgres(options: {
  readonly fromUrl: string;
  readonly profile?: string;
  readonly batchSize?: number;
  readonly sourceSql?: SqlClient.SqlClient;
}): Effect.Effect<
  { readonly imported: number; readonly scanned: number },
  CorpusDbError,
  SqlClient.SqlClient
> {
  return Effect.gen(function* () {
    const targetSql = yield* SqlClient.SqlClient;
    const profile = options.profile ?? DEFAULT_EMBEDDING_PROFILE;
    const batchSize = yield* validatePositiveInt(
      options.batchSize ?? 500,
      "Import batchSize",
    );
    const schema = yield* resolveVectorSchema(targetSql);

    if (options.sourceSql !== undefined) {
      return yield* copyEmbeddingsFrom(
        options.sourceSql,
        targetSql,
        schema,
        profile,
        batchSize,
      );
    }

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const context = yield* Layer.build(
          PgClient.layer({
            url: Redacted.make(options.fromUrl),
            connectTimeout: "5 seconds",
            acquireTimeout: "5 seconds",
          }),
        );
        const sourceSql = Context.get(context, SqlClient.SqlClient);
        return yield* copyEmbeddingsFrom(
          sourceSql,
          targetSql,
          schema,
          profile,
          batchSize,
        );
      }),
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof CorpusDbError
          ? cause
          : dbError(
              "Failed to connect to source Postgres for embedding import.",
              cause,
            ),
      ),
    );
  });
}

export function vectorSearch(
  sql: SqlClient.SqlClient,
  embedder: CorpusEmbedderService,
  params: VectorSearchParams,
): Effect.Effect<
  ReadonlyArray<VectorCandidateRow>,
  CorpusDbError | CorpusEmbeddingError
> {
  return Effect.gen(function* () {
    const activeScopes = params.scopes.filter(
      (scope) => scope.documentIds === null || scope.documentIds.length > 0,
    );
    if (activeScopes.length === 0 || params.limit <= 0) {
      return [];
    }

    const profile = embedder.profile;
    const vectors = yield* embedder.embed([
      formatQueryForEmbedding(profile, params.query),
    ]);
    const queryVector = vectors[0];
    if (vectors.length !== 1 || queryVector === undefined) {
      return yield* Effect.fail(
        new CorpusEmbeddingError({
          message: `Expected 1 query embedding, received ${vectors.length}.`,
        }),
      );
    }
    if (
      queryVector.length < profile.rerankDims ||
      queryVector.length < profile.indexDims
    ) {
      return yield* Effect.fail(
        new CorpusEmbeddingError({
          message: `Query embedding length ${queryVector.length} is smaller than profile dimensions.`,
        }),
      );
    }

    const schema = yield* resolveVectorSchema(sql);
    const whereParams: unknown[] = [profile.key];
    const whereParts: string[] = ["e.profile = $1"];
    if (params.notes !== "include") {
      whereParams.push(params.notes === "only" ? "note" : "text");
      whereParts.push(`p.kind = $${whereParams.length}`);
    }
    const scopeClauses = buildScopeClauses(activeScopes, whereParams, {
      source: "p.source",
      docId: "p.document_id",
      editorial: "p.editorial",
    });
    whereParts.push(`(${scopeClauses.join(" OR ")})`);
    const whereSql = whereParts.join(" AND ");

    const distinctSources = new Set(activeScopes.map((s) => s.storedSource));
    const isNarrowed =
      activeScopes.some((s) => s.documentIds !== null) ||
      distinctSources.size < ALL_STORED_SOURCES_COUNT;

    let useExact = false;
    if (isNarrowed) {
      const docParams: unknown[] = [];
      const docClauses = buildScopeClauses(activeScopes, docParams, {
        source: "source",
        docId: "id",
      });
      const countRows = yield* queryRows<{ readonly total: string | number }>(
        sql,
        `SELECT COALESCE(SUM(passage_count), 0)::bigint AS total
         FROM corpus_documents
         WHERE ${docClauses.join(" OR ")}`,
        docParams,
        "Failed to estimate scoped passage count for vector search.",
      );
      useExact = Number(countRows[0]?.total ?? 0) < EXACT_BELOW;
    }

    if (!useExact) {
      useExact = !(yield* hasHnswIndex(sql, profile));
    }

    const { rerankDims, indexDims } = profile;
    const queryRerank = formatVector(queryVector.slice(0, rerankDims));

    const rows = useExact
      ? yield* (() => {
          const qParam = `$${whereParams.length + 1}`;
          const limitParam = `$${whereParams.length + 2}`;
          const rerankExpr = `${schema}.subvector(e.embedding, 1, ${rerankDims}) OPERATOR(${schema}.<=>) ${qParam}::${schema}.halfvec`;
          return queryRows<VectorCandidateRow>(
            sql,
            `WITH c AS MATERIALIZED (
               SELECT p.id
               FROM corpus_embeddings e
               JOIN corpus_passages p ON p.uuid = e.passage_uuid
               WHERE ${whereSql}
               ORDER BY ${rerankExpr}, p.id
               LIMIT ${limitParam}
             )
             ${selectRankedFromCandidates(rerankExpr, "")}`,
            [...whereParams, queryRerank, params.limit],
            "Vector exact search query failed.",
          );
        })()
      : yield* (() => {
          const candidateLimit = Math.max(
            HNSW_DEFAULT_CANDIDATES,
            params.limit,
          );
          const efSearch = Math.min(
            MAX_HNSW_EF_SEARCH,
            Math.max(HNSW_DEFAULT_EF_SEARCH, candidateLimit),
          );
          const qiParam = `$${whereParams.length + 1}`;
          const candParam = `$${whereParams.length + 2}`;
          const qrParam = `$${whereParams.length + 3}`;
          const limitParam = `$${whereParams.length + 4}`;
          const indexExpr = `${schema}.subvector(e.embedding, 1, ${indexDims})::${schema}.halfvec(${indexDims}) OPERATOR(${schema}.<=>) ${qiParam}::${schema}.halfvec(${indexDims})`;
          const rerankExpr = `${schema}.subvector(e.embedding, 1, ${rerankDims}) OPERATOR(${schema}.<=>) ${qrParam}::${schema}.halfvec`;
          const queryIndex = formatVector(queryVector.slice(0, indexDims));
          return sql
            .withTransaction(
              Effect.gen(function* () {
                yield* sql.unsafe(`SET LOCAL hnsw.ef_search = ${efSearch}`);
                yield* sql.unsafe(
                  "SET LOCAL hnsw.iterative_scan = relaxed_order",
                );
                return yield* sql.unsafe<VectorCandidateRow>(
                  `WITH c AS (
                     SELECT p.id
                     FROM corpus_embeddings e
                     JOIN corpus_passages p ON p.uuid = e.passage_uuid
                     WHERE ${whereSql}
                     ORDER BY ${indexExpr}
                     LIMIT ${candParam}
                   )
                   ${selectRankedFromCandidates(rerankExpr, `\nLIMIT ${limitParam}`)}`,
                  [
                    ...whereParams,
                    queryIndex,
                    candidateLimit,
                    queryRerank,
                    params.limit,
                  ],
                );
              }),
            )
            .pipe(
              Effect.mapError((cause) =>
                dbError("Vector indexed search query failed.", cause),
              ),
            );
        })();

    return rows.map((row) => ({
      ...row,
      snippet: truncateVectorSnippet(
        typeof row.body === "string" ? row.body : "",
      ),
    }));
  });
}
