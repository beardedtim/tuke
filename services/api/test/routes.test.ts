import { PgClient } from "@effect/sql-pg";
import { assert, describe, it } from "@effect/vitest";
import { Api } from "@tuke/api-contract";
import { Effect, Layer, Stream } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { Reactivity } from "effect/reactivity";
import { SqlClient, type SqlConnection, SqlError } from "effect/sql";
import { SystemApiHandlers } from "../src/routes.ts";

const makeSqlLayer = (
  onExecute: (
    sql: string,
  ) => Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
) => {
  const connection: SqlConnection.Connection = {
    execute: (sql) => onExecute(sql),
    executeRaw: (sql) => onExecute(sql),
    executeStream: (sql) =>
      Stream.unwrap(onExecute(sql).pipe(Effect.map(Stream.fromIterable))),
    executeValues: (sql) =>
      onExecute(sql).pipe(
        Effect.map(() => [] as ReadonlyArray<ReadonlyArray<unknown>>),
      ),
    executeValuesUnprepared: (sql) =>
      onExecute(sql).pipe(
        Effect.map(() => [] as ReadonlyArray<ReadonlyArray<unknown>>),
      ),
    executeUnprepared: (sql) => onExecute(sql),
  };

  return Layer.effect(
    SqlClient.SqlClient,
    SqlClient.make({
      acquirer: Effect.succeed(connection),
      compiler: PgClient.makeCompiler(),
      driver: "pg",
      spanAttributes: [],
    }),
  ).pipe(Layer.provide(Reactivity.layer));
};

const FailingSqlLayer = makeSqlLayer(() =>
  Effect.fail(
    new SqlError.SqlError({
      reason: new SqlError.ConnectionError({
        cause: new Error("Connection refused"),
        message: "Connection refused",
      }),
    }),
  ),
);

const makeTestApiLayer = (sqlLayer: Layer.Layer<SqlClient.SqlClient>) =>
  Layer.mergeAll(
    SystemApiHandlers.pipe(Layer.provide(sqlLayer)),
    HttpServer.layerServices,
  );

const makeClient = HttpApiTest.groups(Api, ["system"]);

describe("SystemApiHandlers", () => {
  it.effect("returns ok from /.well-known/healthy even when SQL is down", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;
      const res = yield* client.healthy();
      assert.deepStrictEqual(res, { status: "ok" });
    }).pipe(Effect.provide(makeTestApiLayer(FailingSqlLayer))),
  );

  it.effect(
    "executes SELECT 1 and returns ok from /.well-known/ready when SQL is healthy",
    () =>
      Effect.gen(function* () {
        const executed: string[] = [];
        const sqlLayer = makeSqlLayer((sql) => {
          executed.push(sql);
          return Effect.succeed([{ "?column?": 1 }]);
        });

        const res = yield* Effect.gen(function* () {
          const client = yield* makeClient;
          return yield* client.ready();
        }).pipe(Effect.provide(makeTestApiLayer(sqlLayer)));

        assert.deepStrictEqual(res, { status: "ok" });
        assert.deepStrictEqual(executed, ["SELECT 1"]);
      }),
  );

  it.effect(
    "maps SQL failures on /.well-known/ready to typed ServiceUnavailable",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const error = yield* client.ready().pipe(Effect.flip);
        assert.strictEqual(error._tag, "ServiceUnavailable");
      }).pipe(Effect.provide(makeTestApiLayer(FailingSqlLayer))),
  );
});
