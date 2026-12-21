import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import { CorpusConfig } from "../src/corpus/config.ts";

function runInTempDir<A, E>(
  prepare: (dir: string) => void,
  body: (dir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  const acquire = Effect.sync(() => {
    const dir = mkdtempSync(join(tmpdir(), "tuke-corpus-config-"));
    prepare(dir);
    return dir;
  });
  const release = (dir: string) =>
    Effect.sync(() => rmSync(dir, { recursive: true, force: true }));
  return Effect.acquireUseRelease(acquire, body, release);
}

describe("CorpusConfig", () => {
  it.effect("falls back to repo-root data/ when CORPUS_DATA_DIR is unset", () =>
    Effect.gen(function* () {
      const config = yield* CorpusConfig;
      assert.strictEqual(config.paths.dataDir, CorpusConfig.defaultDataDir);
      assert.strictEqual(
        config.paths.corpusDir,
        join(CorpusConfig.defaultDataDir, "corpus"),
      );
      assert.strictEqual(
        config.paths.catalogueDir,
        join(CorpusConfig.defaultDataDir, "catalogue"),
      );
      assert.strictEqual(
        config.paths.evalDir,
        join(CorpusConfig.defaultDataDir, "eval"),
      );
    }).pipe(
      Effect.provide(
        CorpusConfig.layerFromEnv.pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
        ),
      ),
    ),
  );

  it.effect(
    "honors CORPUS_DATA_DIR override and trims whitespace and trailing slashes",
    () =>
      Effect.gen(function* () {
        const config = yield* CorpusConfig;
        assert.strictEqual(config.paths.dataDir, "/opt/tuke/local-data");
        assert.strictEqual(
          config.paths.corpusDir,
          "/opt/tuke/local-data/corpus",
        );
        assert.strictEqual(
          config.paths.catalogueDir,
          "/opt/tuke/local-data/catalogue",
        );
        assert.strictEqual(config.paths.evalDir, "/opt/tuke/local-data/eval");
      }).pipe(
        Effect.provide(
          CorpusConfig.layerFromEnv.pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnvRecord({
                  CORPUS_DATA_DIR: "  /opt/tuke/local-data///  ",
                }),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "falls back to defaultDataDir when CORPUS_DATA_DIR is whitespace or slashes",
    () =>
      Effect.gen(function* () {
        const config = yield* CorpusConfig;
        assert.strictEqual(config.paths.dataDir, CorpusConfig.defaultDataDir);
      }).pipe(
        Effect.provide(
          CorpusConfig.layerFromEnv.pipe(
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnvRecord({
                  CORPUS_DATA_DIR: "   /// ",
                }),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "reports unavailable cleanly when the configured directory does not exist",
    () =>
      runInTempDir(
        () => {},
        (dir) =>
          Effect.gen(function* () {
            const missing = join(dir, "nonexistent");
            const config = yield* CorpusConfig.pipe(
              Effect.provide(CorpusConfig.layerStatic(missing)),
            );
            const availability = yield* config.inspectAvailability;
            assert.deepStrictEqual(availability, {
              exists: false,
              corpusExists: false,
              catalogueExists: false,
            });
          }),
      ),
  );

  it.effect(
    "detects populated corpus and catalogue directories and rejects plain files",
    () =>
      runInTempDir(
        (dir) => {
          mkdirSync(join(dir, "corpus"), { recursive: true });
          writeFileSync(join(dir, "catalogue"), "not a directory", "utf8");
        },
        (dir) =>
          Effect.gen(function* () {
            const config = yield* CorpusConfig.pipe(
              Effect.provide(CorpusConfig.layerStatic(dir)),
            );
            const availability = yield* config.inspectAvailability;
            assert.deepStrictEqual(availability, {
              exists: true,
              corpusExists: true,
              catalogueExists: false,
            });
          }),
      ),
  );
});
