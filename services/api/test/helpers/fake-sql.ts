import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, type SqlConnection, type SqlError } from "effect/sql";

export interface RecordedQuery {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
}

export type QueryHandler = (
  sql: string,
  params: ReadonlyArray<unknown>,
) => Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>;

export function makeFakeSqlLayer(handler: QueryHandler): {
  readonly layer: Layer.Layer<SqlClient.SqlClient>;
  readonly queries: RecordedQuery[];
} {
  const queries: RecordedQuery[] = [];

  const dispatch = (
    sql: string,
    params?: ReadonlyArray<unknown>,
  ): Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError> => {
    const paramList = params ?? [];
    queries.push({ sql, params: paramList });
    return handler(sql, paramList);
  };

  const connection: SqlConnection.Connection = {
    execute: (sql, params) => dispatch(sql, params),
    executeRaw: (sql, params) => dispatch(sql, params),
    executeStream: (sql, params) =>
      Stream.unwrap(
        dispatch(sql, params).pipe(Effect.map(Stream.fromIterable)),
      ),
    executeValues: (sql, params) =>
      dispatch(sql, params).pipe(
        Effect.map(() => [] as ReadonlyArray<ReadonlyArray<unknown>>),
      ),
    executeValuesUnprepared: (sql, params) =>
      dispatch(sql, params).pipe(
        Effect.map(() => [] as ReadonlyArray<ReadonlyArray<unknown>>),
      ),
    executeUnprepared: (sql, params) => dispatch(sql, params),
  };

  const clientEffect = SqlClient.make({
    compiler: PgClient.makeCompiler(),
    driver: "pg",
    spanAttributes: [],
    acquirer: Effect.succeed(connection),
  });
  const layer = Layer.effect(SqlClient.SqlClient, clientEffect).pipe(
    Layer.provide(Reactivity.layer),
  );

  return { layer, queries };
}
