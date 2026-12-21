import {
  Api,
  AssistantStreamError,
  EmptyMessageError,
  type SessionStreamEvent,
} from "@tuke/api-contract";
import { Effect, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AssistantEngine } from "./assistant.ts";
import { SessionRepository } from "./repository.ts";

export const SessionsApiHandlers = HttpApiBuilder.group(
  Api,
  "sessions",
  Effect.fn("SessionsApiHandlers")(function* (handlers) {
    const repo = yield* SessionRepository;
    const assistant = yield* AssistantEngine;

    return handlers.handleAll({
      list: () =>
        repo
          .list()
          .pipe(Effect.map((sessions) => ({ sessions: [...sessions] }))),

      create: ({ payload }) => repo.create(payload),

      get: ({ params }) => repo.get(params.sessionId),

      createNote: ({ params, payload }) =>
        repo.createNote(params.sessionId, payload),

      updateNote: ({ params, payload }) =>
        repo.updateNote(params.sessionId, params.noteId, payload),

      sendMessage: ({ params, payload }) =>
        Effect.gen(function* () {
          const content = payload.content.trim();
          if (content.length === 0) {
            return yield* new EmptyMessageError({
              message: "Message content must not be empty.",
            });
          }

          const { userMessage, summary, detail } = yield* repo.appendUserTurn(
            params.sessionId,
            content,
          );
          const assistantMessageId = yield* repo.nextIdentifier("msg");
          const nextNoteId = yield* repo.nextIdentifier("note");

          return Stream.unwrap(
            Effect.sync(() => {
              let fullText = "";
              let finalized = false;
              const openedIds: string[] = [];

              const recordOpenedId = (id: string) => {
                if (!openedIds.includes(id)) {
                  openedIds.push(id);
                }
              };

              const persistNoteStep = (
                eventName: "workspace.opened" | "workspace.updated",
                step: {
                  readonly noteId: string;
                  readonly title: string;
                  readonly contentHtml: string;
                },
              ): Effect.Effect<SessionStreamEvent, AssistantStreamError> =>
                repo
                  .upsertAssistantNote(params.sessionId, {
                    id: step.noteId,
                    title: step.title,
                    contentHtml: step.contentHtml,
                  })
                  .pipe(
                    Effect.tap((note) =>
                      Effect.sync(() => recordOpenedId(note.id)),
                    ),
                    Effect.map(
                      (item): SessionStreamEvent => ({
                        event: eventName,
                        data: {
                          messageId: assistantMessageId,
                          item,
                        },
                      }),
                    ),
                    Effect.mapError(
                      (err) =>
                        new AssistantStreamError({
                          message: err.message,
                        }),
                    ),
                  );

              const initialEvents: ReadonlyArray<SessionStreamEvent> = [
                {
                  event: "turn.started",
                  data: {
                    userMessage,
                    assistantMessageId,
                    createdAt: userMessage.createdAt,
                  },
                },
                {
                  event: "session.updated",
                  data: {
                    session: summary,
                  },
                },
              ];

              const assistantEvents = assistant
                .respond({
                  session: detail,
                  prompt: content,
                  nextNoteId,
                })
                .pipe(
                  Stream.mapEffect(
                    (
                      step,
                    ): Effect.Effect<
                      SessionStreamEvent,
                      AssistantStreamError
                    > => {
                      switch (step._tag) {
                        case "Status":
                          return Effect.succeed({
                            event: "turn.status",
                            data: { label: step.label },
                          });
                        case "Delta":
                          fullText += step.delta;
                          return Effect.succeed({
                            event: "message.delta",
                            data: {
                              messageId: assistantMessageId,
                              delta: step.delta,
                            },
                          });
                        case "OpenNote":
                          return persistNoteStep("workspace.opened", step);
                        case "UpdateNote":
                          return persistNoteStep("workspace.updated", step);
                      }
                    },
                  ),
                );

              const completionEvents = Stream.unwrap(
                Effect.gen(function* () {
                  finalized = true;
                  const completed = yield* repo
                    .completeAssistantTurn(params.sessionId, {
                      messageId: assistantMessageId,
                      content: fullText,
                      openedItemIds: openedIds,
                    })
                    .pipe(
                      Effect.mapError(
                        (err) =>
                          new AssistantStreamError({ message: err.message }),
                      ),
                    );
                  const tail: ReadonlyArray<SessionStreamEvent> = [
                    {
                      event: "session.updated",
                      data: { session: completed.summary },
                    },
                    {
                      event: "turn.completed",
                      data: { message: completed.assistantMessage },
                    },
                  ];
                  return Stream.fromIterable(tail);
                }),
              );

              return Stream.fromIterable(initialEvents).pipe(
                Stream.concat(assistantEvents),
                Stream.concat(completionEvents),
                Stream.ensuring(
                  Effect.suspend(() =>
                    !finalized && fullText.length > 0
                      ? repo
                          .completeAssistantTurn(params.sessionId, {
                            messageId: assistantMessageId,
                            content: fullText,
                            openedItemIds: openedIds,
                          })
                          .pipe(Effect.ignore)
                      : Effect.void,
                  ),
                ),
              );
            }),
          );
        }),
    });
  }),
);
