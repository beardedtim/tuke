import { assert, describe, it } from "@effect/vitest";
import { Api } from "@tuke/api-contract";
import { Effect, Layer } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { JournalsApiHandlers } from "../src/journals/handlers.ts";
import {
  JournalRepository,
  normalizeJournalSubtitle,
  normalizeJournalTitle,
} from "../src/journals/repository.ts";

const JournalsTestLayer = Layer.mergeAll(
  JournalsApiHandlers.pipe(Layer.provide(JournalRepository.layerMemory)),
  HttpServer.layerServices,
);

const makeClient = HttpApiTest.groups(Api, ["journals"]);

describe("JournalsApiHandlers", () => {
  it("normalizes blank titles and trims or clears subtitles deterministically", () => {
    assert.strictEqual(normalizeJournalTitle(undefined), "Untitled journal");
    assert.strictEqual(normalizeJournalTitle("   "), "Untitled journal");
    assert.strictEqual(normalizeJournalTitle("  Examen  "), "Examen");

    assert.isNull(normalizeJournalSubtitle(undefined));
    assert.isNull(normalizeJournalSubtitle(null));
    assert.isNull(normalizeJournalSubtitle("   "));
    assert.strictEqual(
      normalizeJournalSubtitle("  Winter rhythm  "),
      "Winter rhythm",
    );
  });

  it.effect(
    "lists seeded journals most-recently-updated first covering both non-null and null subtitles",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const { journals } = yield* client.journals.list();

        assert.strictEqual(journals.length, 2);
        assert.deepStrictEqual(
          journals.map((j) => j.id),
          ["jrn-rule-of-life", "jrn-kingdom-practices"],
        );
        const [first, second] = journals;
        assert.isDefined(first);
        assert.isDefined(second);
        assert.strictEqual(
          first?.subtitle,
          "Winter rhythm of prayer, work, and hospitality",
        );
        assert.isNull(second?.subtitle);
        assert.isTrue((first?.updatedAt ?? "") > (second?.updatedAt ?? ""));
        assert.include(first?.preview ?? "", "Morning Anchor");

        const detail = yield* client.journals.get({
          params: { journalId: "jrn-rule-of-life" },
        });
        assert.strictEqual(detail.title, "Rule of Life & Daily Examen");
        assert.include(detail.contentHtml, "<h2>Morning Anchor</h2>");
      }).pipe(Effect.provide(JournalsTestLayer)),
  );

  it.effect(
    "creates journals with defaults or trimmed fields, updates fields selectively, reorders by updatedAt, and removes journals",
    () =>
      Effect.gen(function* () {
        const repo = yield* JournalRepository;
        const idA = yield* repo.nextIdentifier("jrn");
        const idB = yield* repo.nextIdentifier("jrn");
        assert.strictEqual(idA, "jrn-100");
        assert.strictEqual(idB, "jrn-101");

        const client = yield* makeClient;

        const blankCreated = yield* client.journals.create({ payload: {} });
        assert.strictEqual(blankCreated.title, "Untitled journal");
        assert.isNull(blankCreated.subtitle);
        assert.strictEqual(blankCreated.contentHtml, "");
        assert.strictEqual(blankCreated.createdAt, blankCreated.updatedAt);

        const richCreated = yield* client.journals.create({
          payload: {
            title: "  Lenten Prayer Log  ",
            subtitle: "  Forty days in the Psalms  ",
            contentHtml: "<h2>Day 1</h2><p>Wait on the Lord.</p>",
          },
        });
        assert.strictEqual(richCreated.title, "Lenten Prayer Log");
        assert.strictEqual(richCreated.subtitle, "Forty days in the Psalms");
        assert.isTrue(richCreated.updatedAt > blankCreated.updatedAt);

        // Updating only contentHtml preserves existing title and subtitle while bumping updatedAt
        const bodyUpdated = yield* client.journals.update({
          params: { journalId: richCreated.id },
          payload: {
            contentHtml: "<h2>Day 1</h2><p>Be strong and take heart.</p>",
          },
        });
        assert.strictEqual(bodyUpdated.title, "Lenten Prayer Log");
        assert.strictEqual(bodyUpdated.subtitle, "Forty days in the Psalms");
        assert.strictEqual(bodyUpdated.createdAt, richCreated.createdAt);
        assert.isTrue(bodyUpdated.updatedAt > richCreated.updatedAt);

        // Updating blank title resets to Untitled journal and whitespace subtitle clears to null
        const clearedSub = yield* client.journals.update({
          params: { journalId: richCreated.id },
          payload: {
            title: "   ",
            subtitle: "   ",
          },
        });
        assert.strictEqual(clearedSub.title, "Untitled journal");
        assert.isNull(clearedSub.subtitle);
        assert.include(clearedSub.contentHtml, "Be strong and take heart.");

        // Updating an older seeded journal moves it to index 0 of list()
        const bumpedSeed = yield* client.journals.update({
          params: { journalId: "jrn-kingdom-practices" },
          payload: {
            title: "Matthew 5 Kingdom Practices (Revised)",
            subtitle: "Salt and light in hidden work",
          },
        });
        assert.strictEqual(
          bumpedSeed.subtitle,
          "Salt and light in hidden work",
        );

        const afterBump = yield* client.journals.list();
        assert.strictEqual(afterBump.journals[0]?.id, "jrn-kingdom-practices");
        assert.include(
          afterBump.journals[0]?.preview ?? "",
          "Salt and Light in Ordinary Work",
        );

        // Setting subtitle to null explicitly clears it without altering other journals
        const explicitNullSub = yield* client.journals.update({
          params: { journalId: "jrn-kingdom-practices" },
          payload: { subtitle: null },
        });
        assert.isNull(explicitNullSub.subtitle);
        const untouchedSibling = yield* client.journals.get({
          params: { journalId: "jrn-rule-of-life" },
        });
        assert.strictEqual(
          untouchedSibling.subtitle,
          "Winter rhythm of prayer, work, and hospitality",
        );

        // Deleting removes only the target journal
        const removed = yield* client.journals.remove({
          params: { journalId: blankCreated.id },
        });
        assert.deepStrictEqual(removed, { deletedId: blankCreated.id });

        const afterDelete = yield* client.journals.list();
        assert.isFalse(
          afterDelete.journals.some((j) => j.id === blankCreated.id),
        );
        assert.strictEqual(afterDelete.journals.length, 3);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(JournalsApiHandlers, HttpServer.layerServices).pipe(
            Layer.provideMerge(JournalRepository.layerMemory),
          ),
        ),
      ),
  );

  it.effect(
    "returns typed 404 JournalNotFoundError on get, update, and remove for unknown journal IDs",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;

        const missingGet = yield* client.journals
          .get({ params: { journalId: "jrn-missing" } })
          .pipe(Effect.flip);
        assert.strictEqual(missingGet._tag, "JournalNotFoundError");
        if (missingGet._tag === "JournalNotFoundError") {
          assert.strictEqual(missingGet.journalId, "jrn-missing");
          assert.include(missingGet.message, "jrn-missing");
        }

        const missingUpdate = yield* client.journals
          .update({
            params: { journalId: "jrn-missing" },
            payload: { title: "Nope" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(missingUpdate._tag, "JournalNotFoundError");
        if (missingUpdate._tag === "JournalNotFoundError") {
          assert.strictEqual(missingUpdate.journalId, "jrn-missing");
        }

        const missingRemove = yield* client.journals
          .remove({ params: { journalId: "jrn-missing" } })
          .pipe(Effect.flip);
        assert.strictEqual(missingRemove._tag, "JournalNotFoundError");
        if (missingRemove._tag === "JournalNotFoundError") {
          assert.strictEqual(missingRemove.journalId, "jrn-missing");
        }
      }).pipe(Effect.provide(JournalsTestLayer)),
  );
});
