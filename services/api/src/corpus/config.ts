import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Config, Context, Effect, Layer } from "effect";

const DEFAULT_DATA_DIR = fileURLToPath(
  new URL("../../../../data", import.meta.url),
);

interface CorpusDataPaths {
  readonly dataDir: string;
  readonly corpusDir: string;
  readonly catalogueDir: string;
  readonly evalDir: string;
}

interface CorpusAvailability {
  readonly exists: boolean;
  readonly corpusExists: boolean;
  readonly catalogueExists: boolean;
}

export interface CorpusConfigService {
  readonly paths: CorpusDataPaths;
  readonly inspectAvailability: Effect.Effect<CorpusAvailability>;
}

function normalizeDataDir(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  return trimmed.length > 0 ? trimmed : DEFAULT_DATA_DIR;
}

function buildPaths(rawDataDir: string): CorpusDataPaths {
  const dataDir = normalizeDataDir(rawDataDir);
  return {
    dataDir,
    corpusDir: join(dataDir, "corpus"),
    catalogueDir: join(dataDir, "catalogue"),
    evalDir: join(dataDir, "eval"),
  };
}

const directoryExists = (targetPath: string): Effect.Effect<boolean> =>
  Effect.tryPromise({
    try: async () => (await stat(targetPath)).isDirectory(),
    catch: () => false,
  }).pipe(Effect.catch(() => Effect.succeed(false)));

function makeService(dataDir: string): CorpusConfigService {
  const paths = buildPaths(dataDir);
  const inspectAvailability: Effect.Effect<CorpusAvailability> = Effect.all({
    exists: directoryExists(paths.dataDir),
    corpusExists: directoryExists(paths.corpusDir),
    catalogueExists: directoryExists(paths.catalogueDir),
  });
  return CorpusConfig.of({ paths, inspectAvailability });
}

export class CorpusConfig extends Context.Service<
  CorpusConfig,
  CorpusConfigService
>()("tuke/api/CorpusConfig") {
  static readonly defaultDataDir = DEFAULT_DATA_DIR;

  static readonly layerFromEnv: Layer.Layer<CorpusConfig> = Layer.effect(
    CorpusConfig,
    Effect.gen(function* () {
      const rawDir = yield* Config.String("CORPUS_DATA_DIR").pipe(
        Config.withDefault(DEFAULT_DATA_DIR),
        Effect.orDie,
      );
      return makeService(rawDir);
    }),
  );

  static layerStatic(dataDir: string): Layer.Layer<CorpusConfig> {
    return Layer.succeed(CorpusConfig, makeService(dataDir));
  }
}
