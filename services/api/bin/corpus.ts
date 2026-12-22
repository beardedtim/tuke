import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { corpusCommand } from "../src/corpus/cli.ts";
import { CorpusConfig } from "../src/corpus/config.ts";
import { CorpusEmbedder } from "../src/corpus/embedding.ts";
import { CorpusService } from "../src/corpus/service.ts";
import { PgLive } from "../src/db.ts";

const EmbedderLive = CorpusEmbedder.layerFromConfig.pipe(
  Layer.provide(FetchHttpClient.layer),
);

const CorpusCliLive = Layer.mergeAll(
  PgLive,
  EmbedderLive,
  CorpusConfig.layerFromEnv,
  CorpusService.layerPg.pipe(
    Layer.provide(Layer.mergeAll(PgLive, EmbedderLive)),
  ),
  NodeServices.layer,
);

Command.run(corpusCommand, { version: "0.1.0" }).pipe(
  Effect.provide(CorpusCliLive),
  NodeRuntime.runMain,
);
