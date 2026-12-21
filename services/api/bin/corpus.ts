import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { Command } from "effect/cli";
import { corpusCommand } from "../src/corpus/cli.ts";
import { CorpusConfig } from "../src/corpus/config.ts";
import { CorpusService } from "../src/corpus/service.ts";
import { PgLive } from "../src/db.ts";

const CorpusCliLive = Layer.mergeAll(
  PgLive,
  CorpusConfig.layerFromEnv,
  CorpusService.layerPg.pipe(Layer.provide(PgLive)),
  NodeServices.layer,
);

Command.run(corpusCommand, { version: "0.1.0" }).pipe(
  Effect.provide(CorpusCliLive),
  NodeRuntime.runMain,
);
