import { Api } from "@tuke/api-contract";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { JournalRepository } from "./repository.ts";

export const JournalsApiHandlers = HttpApiBuilder.group(
  Api,
  "journals",
  Effect.fn("JournalsApiHandlers")(function* (handlers) {
    const repo = yield* JournalRepository;

    return handlers.handleAll({
      list: () =>
        repo
          .list()
          .pipe(Effect.map((journals) => ({ journals: [...journals] }))),
      create: ({ payload }) => repo.create(payload),
      get: ({ params }) => repo.get(params.journalId),
      update: ({ params, payload }) => repo.update(params.journalId, payload),
      remove: ({ params }) => repo.remove(params.journalId),
    });
  }),
);
