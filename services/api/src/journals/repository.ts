import {
  type CreateJournalPayload,
  type DeleteJournalResponse,
  JournalDetail,
  JournalNotFoundError,
  type JournalSummary,
  type UpdateJournalPayload,
} from "@tuke/api-contract";
import { Context, DateTime, Effect, Layer, Ref, Schema } from "effect";
import { stripHtmlPreview } from "../sessions/repository.ts";
import rawSeedJournals from "./seed-journals.json" with { type: "json" };

const DEFAULT_JOURNAL_TITLE = "Untitled journal";

interface JournalMemoryStore {
  readonly nextSeq: number;
  readonly clockFloorMs: number;
  readonly byId: ReadonlyMap<string, JournalDetail>;
}

export function normalizeJournalTitle(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : DEFAULT_JOURNAL_TITLE;
}

export function normalizeJournalSubtitle(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toJournalSummary(detail: JournalDetail): JournalSummary {
  return {
    id: detail.id,
    title: detail.title,
    subtitle: detail.subtitle,
    preview: stripHtmlPreview(detail.contentHtml),
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

export interface JournalRepositoryService {
  readonly list: () => Effect.Effect<ReadonlyArray<JournalSummary>>;
  readonly get: (
    journalId: string,
  ) => Effect.Effect<JournalDetail, JournalNotFoundError>;
  readonly create: (
    input: CreateJournalPayload,
  ) => Effect.Effect<JournalDetail>;
  readonly update: (
    journalId: string,
    patch: UpdateJournalPayload,
  ) => Effect.Effect<JournalDetail, JournalNotFoundError>;
  readonly remove: (
    journalId: string,
  ) => Effect.Effect<DeleteJournalResponse, JournalNotFoundError>;
  readonly nextIdentifier: (prefix: string) => Effect.Effect<string>;
}

export class JournalRepository extends Context.Service<
  JournalRepository,
  JournalRepositoryService
>()("tuke/api/JournalRepository") {
  static readonly layerMemory = Layer.effect(
    JournalRepository,
    Effect.gen(function* () {
      const seeded = yield* Schema.decodeUnknownEffect(
        Schema.Array(JournalDetail),
      )(rawSeedJournals).pipe(Effect.orDie);

      const initialById = new Map<string, JournalDetail>(
        seeded.map((entry) => [entry.id, entry]),
      );
      const initialFloorMs = seeded.reduce(
        (acc, entry) => Math.max(acc, Date.parse(entry.updatedAt)),
        0,
      );

      const storeRef = yield* Ref.make<JournalMemoryStore>({
        nextSeq: 100,
        clockFloorMs: initialFloorMs,
        byId: initialById,
      });

      const allocateIsoTimestamp = Effect.map(
        DateTime.now,
        DateTime.toEpochMillis,
      ).pipe(
        Effect.flatMap((epochMs) =>
          Ref.modify(storeRef, (current) => {
            const clampedMs = Math.max(epochMs, current.clockFloorMs + 1);
            return [
              DateTime.formatIso(DateTime.makeUnsafe(clampedMs)),
              { ...current, clockFloorMs: clampedMs },
            ];
          }),
        ),
      );

      const nextIdentifier = Effect.fn("JournalRepository.nextIdentifier")(
        function* (prefix: string) {
          return yield* Ref.modify(storeRef, (current) => [
            `${prefix}-${current.nextSeq}`,
            { ...current, nextSeq: current.nextSeq + 1 },
          ]);
        },
      );

      const findOrFail = (journalId: string) =>
        Effect.gen(function* () {
          const current = yield* Ref.get(storeRef);
          const found = current.byId.get(journalId);
          if (!found) {
            return yield* new JournalNotFoundError({
              journalId,
              message: `Journal "${journalId}" was not found.`,
            });
          }
          return found;
        });

      const list = Effect.fn("JournalRepository.list")(function* () {
        const current = yield* Ref.get(storeRef);
        return Array.from(current.byId.values())
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map(toJournalSummary);
      });

      const get = Effect.fn("JournalRepository.get")(function* (
        journalId: string,
      ) {
        return yield* findOrFail(journalId);
      });

      const create = Effect.fn("JournalRepository.create")(function* (
        input: CreateJournalPayload,
      ) {
        const id = yield* nextIdentifier("jrn");
        const nowIso = yield* allocateIsoTimestamp;
        const created: JournalDetail = {
          id,
          title: normalizeJournalTitle(input.title),
          subtitle: normalizeJournalSubtitle(input.subtitle),
          contentHtml: input.contentHtml ?? "",
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        yield* Ref.update(storeRef, (current) => {
          const nextById = new Map(current.byId);
          nextById.set(created.id, created);
          return { ...current, byId: nextById };
        });
        return created;
      });

      const update = Effect.fn("JournalRepository.update")(function* (
        journalId: string,
        patch: UpdateJournalPayload,
      ) {
        const existing = yield* findOrFail(journalId);
        const nowIso = yield* allocateIsoTimestamp;
        const updated: JournalDetail = {
          ...existing,
          title:
            patch.title !== undefined
              ? normalizeJournalTitle(patch.title)
              : existing.title,
          subtitle:
            patch.subtitle !== undefined
              ? normalizeJournalSubtitle(patch.subtitle)
              : existing.subtitle,
          contentHtml: patch.contentHtml ?? existing.contentHtml,
          updatedAt: nowIso,
        };
        yield* Ref.update(storeRef, (current) => {
          const nextById = new Map(current.byId);
          nextById.set(updated.id, updated);
          return { ...current, byId: nextById };
        });
        return updated;
      });

      const remove = Effect.fn("JournalRepository.remove")(function* (
        journalId: string,
      ) {
        yield* findOrFail(journalId);
        yield* Ref.update(storeRef, (current) => {
          const nextById = new Map(current.byId);
          nextById.delete(journalId);
          return { ...current, byId: nextById };
        });
        return { deletedId: journalId };
      });

      return JournalRepository.of({
        list,
        get,
        create,
        update,
        remove,
        nextIdentifier,
      });
    }),
  );
}
