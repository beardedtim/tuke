import { PgClient } from "@effect/sql-pg";
import { Config, Redacted } from "effect";

const DEFAULT_DATABASE_URL = "postgres://tuke:tuke@localhost:5432/tuke";

export const PgLive = PgClient.layerConfig({
  url: Config.Redacted("DATABASE_URL").pipe(
    Config.withDefault(Redacted.make(DEFAULT_DATABASE_URL)),
  ),
  connectTimeout: Config.succeed("2 seconds"),
  acquireTimeout: Config.succeed("2 seconds"),
});
