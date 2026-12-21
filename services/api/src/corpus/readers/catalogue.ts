import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Predicate } from "effect";
import { parse as parseToml } from "smol-toml";
import { CorpusParseError } from "../errors.ts";
import {
  activeYear,
  deriveTraditions,
  eraFor,
  searchTraditionKeys,
  type WikidataEntityLike,
} from "../taxonomy.ts";
import {
  collapseWhitespace,
  elementText,
  findFirstElement,
  gunzipUtf8,
  parseHtmlDoc,
} from "./dom.ts";
import type { BookCreditListing } from "./thml.ts";

export interface AuthorRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: "person" | "group" | "hypothetical";
  readonly bornYear: number | null;
  readonly diedYear: number | null;
  readonly activeYear: number | null;
  readonly era: string | null;
  readonly traditions: ReadonlyArray<string>;
  readonly wikidataQid: string | null;
}

export interface CatalogueMetadata {
  readonly bookCredits: ReadonlyMap<string, BookCreditListing>;
  readonly authors: ReadonlyMap<string, AuthorRecord>;
}

const readTextIfExists = (
  filePath: string,
): Effect.Effect<string | undefined, CorpusParseError> =>
  Effect.tryPromise({
    try: () => readFile(filePath, "utf8"),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) => {
      if (Predicate.isObject(cause) && cause.code === "ENOENT") {
        return Effect.succeed(undefined);
      }
      return Effect.fail(
        new CorpusParseError({
          source: "catalogue",
          message: `Failed reading "${filePath}": ${String(cause)}`,
        }),
      );
    }),
  );

const parseTomlFile = (
  filePath: string,
): Effect.Effect<Record<string, unknown> | undefined, CorpusParseError> =>
  readTextIfExists(filePath).pipe(
    Effect.flatMap((content) => {
      if (content === undefined) return Effect.succeed(undefined);
      return Effect.try({
        try: () => parseToml(content) as Record<string, unknown>,
        catch: (cause) =>
          new CorpusParseError({
            source: "catalogue",
            message: `Invalid TOML in "${filePath}": ${String(cause)}`,
          }),
      });
    }),
  );

const YEAR_RE = /(?:\bAD )?(\d{1,4})( ?BC\b)?/gu;

export function parseAuthorYear(text: string): number | null {
  const clean = collapseWhitespace(text);
  const pickOne = (segment: string): number | null => {
    const matches = Array.from(segment.matchAll(YEAR_RE));
    const last = matches[matches.length - 1];
    if (!last?.[1]) return null;
    const num = Number.parseInt(last[1], 10);
    if (last[2]) return 1 - num;
    if (
      num < 30 &&
      !segment.slice(0, (last.index ?? 0) + last[0].length).includes("AD")
    ) {
      return null;
    }
    return num;
  };
  if (clean.includes(" to ")) {
    const [first = "", last = ""] = clean.split(" to ", 2);
    const start = pickOne(first);
    const end = pickOne(last);
    return start !== null && end !== null
      ? Math.floor((start + end) / 2)
      : null;
  }
  return pickOne(clean);
}

export function extractAuthorPageInfo(
  html: string,
  fallbackId: string,
): {
  readonly name: string;
  readonly bornYear: number | null;
  readonly diedYear: number | null;
} {
  const doc = parseHtmlDoc(html);
  const h1 = findFirstElement(
    doc,
    (el) => el.name === "h1" && el.attribs.property === "dc:subject",
  );
  const birthEl = findFirstElement(
    doc,
    (el) => el.attribs.property === "http://dbpedia.org/property/birthDate",
  );
  const deathEl = findFirstElement(
    doc,
    (el) => el.attribs.property === "http://dbpedia.org/property/deathDate",
  );
  return {
    name: h1 ? elementText(h1) || fallbackId : fallbackId,
    bornYear: birthEl ? parseAuthorYear(elementText(birthEl)) : null,
    diedYear: deathEl ? parseAuthorYear(elementText(deathEl)) : null,
  };
}

export function loadBookCreditsFile(
  filePath: string,
): Effect.Effect<ReadonlyMap<string, BookCreditListing>, CorpusParseError> {
  return parseTomlFile(filePath).pipe(
    Effect.flatMap((data) => {
      const out = new Map<string, BookCreditListing>();
      if (!data || data.books === undefined) return Effect.succeed(out);
      if (!Predicate.isObject(data.books)) {
        return Effect.fail(
          new CorpusParseError({
            source: "catalogue",
            message: `${filePath}: "books" must be a TOML table.`,
          }),
        );
      }
      for (const [bookId, raw] of Object.entries(data.books)) {
        if (
          !Predicate.isObject(raw) ||
          !Predicate.isString(raw.person) ||
          raw.person.trim().length === 0 ||
          !Predicate.isString(raw.by) ||
          !Predicate.isString(raw.note)
        ) {
          return Effect.fail(
            new CorpusParseError({
              source: "catalogue",
              message: `${filePath}: invalid entry for books."${bookId}".`,
            }),
          );
        }
        out.set(bookId, {
          person: raw.person.trim(),
          by: raw.by,
          note: raw.note,
        });
      }
      return Effect.succeed(out);
    }),
  );
}

const listDirSafe = (dirPath: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.tryPromise({
    try: () => readdir(dirPath),
    catch: () => [] as string[],
  }).pipe(Effect.catch(() => Effect.succeed([])));

export function loadCatalogueMetadata(options: {
  readonly catalogueDir: string;
  readonly corpusDir: string;
}): Effect.Effect<CatalogueMetadata, CorpusParseError> {
  return Effect.gen(function* () {
    const bookCredits = yield* loadBookCreditsFile(
      join(options.catalogueDir, "book-credits.toml"),
    );

    const agents = new Map<
      string,
      {
        name: string;
        kind: "person" | "group" | "hypothetical";
        bornYear: number | null;
        diedYear: number | null;
      }
    >();

    const authorsRoot = join(
      options.corpusDir,
      "christian",
      "ccel",
      "_authors",
    );
    for (const agentId of (yield* listDirSafe(authorsRoot)).toSorted()) {
      const folder = join(authorsRoot, agentId);
      const files = (yield* listDirSafe(folder))
        .filter((f) => f.endsWith(".gz") || f.endsWith(".html"))
        .toSorted();
      const first = files[0];
      if (!first) continue;
      const fullPath = join(folder, first);
      const html = first.endsWith(".gz")
        ? yield* Effect.tryPromise({
            try: () => readFile(fullPath),
            catch: (cause) =>
              new CorpusParseError({
                source: "catalogue",
                message: `Failed reading author page "${fullPath}": ${String(cause)}`,
              }),
          }).pipe(Effect.flatMap((buf) => gunzipUtf8(buf, "catalogue")))
        : ((yield* readTextIfExists(fullPath)) ?? "");
      const info = extractAuthorPageInfo(html, agentId);
      agents.set(agentId, {
        name: info.name,
        kind: "person",
        bornYear: info.bornYear,
        diedYear: info.diedYear,
      });
    }

    const sharedPeopleDoc = yield* parseTomlFile(
      join(options.catalogueDir, "drafts", "ccel", "_shared", "people.toml"),
    );
    if (sharedPeopleDoc && Array.isArray(sharedPeopleDoc.agents)) {
      for (const entry of sharedPeopleDoc.agents) {
        if (
          !Predicate.isObject(entry) ||
          !Predicate.isString(entry.id) ||
          !Predicate.isString(entry.name)
        ) {
          continue;
        }
        const kind =
          entry.kind === "group" || entry.kind === "hypothetical"
            ? entry.kind
            : "person";
        const prev = agents.get(entry.id);
        agents.set(entry.id, {
          name: entry.name,
          kind,
          bornYear: prev?.bornYear ?? null,
          diedYear: prev?.diedYear ?? null,
        });
      }
    }

    const draftTraditions = new Map<string, Set<string>>();
    const traditionDoc = yield* parseTomlFile(
      join(options.catalogueDir, "tradition-drafts.toml"),
    );
    if (traditionDoc && Array.isArray(traditionDoc.traditions)) {
      for (const entry of traditionDoc.traditions) {
        if (
          !Predicate.isObject(entry) ||
          !Predicate.isString(entry.person) ||
          !Predicate.isString(entry.tradition)
        ) {
          continue;
        }
        const family = Predicate.isString(entry.family) ? entry.family : null;
        const set = draftTraditions.get(entry.person) ?? new Set<string>();
        for (const key of searchTraditionKeys(entry.tradition, family)) {
          set.add(key);
        }
        draftTraditions.set(entry.person, set);
      }
    }

    const wikiOverrides = new Map<string, string>();
    const overrideDoc = yield* parseTomlFile(
      join(options.catalogueDir, "wikidata-overrides.toml"),
    );
    if (overrideDoc && Predicate.isObject(overrideDoc.people)) {
      for (const [personId, entry] of Object.entries(overrideDoc.people)) {
        if (Predicate.isObject(entry) && Predicate.isString(entry.qid)) {
          wikiOverrides.set(personId, entry.qid);
        }
      }
    }

    const wikidataDir = join(options.corpusDir, "reference", "wikidata");
    const wikiByAgent = new Map<
      string,
      WikidataEntityLike & {
        readonly born?: number;
        readonly died?: number;
        readonly floruit?: number;
      }
    >();
    for (const fileName of (yield* listDirSafe(wikidataDir))
      .filter((f) => f.endsWith(".json"))
      .toSorted()) {
      const agentId = fileName.replace(/\.json$/u, "");
      const raw = yield* readTextIfExists(join(wikidataDir, fileName));
      if (!raw) continue;
      const parsed = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: (cause) =>
          new CorpusParseError({
            source: "catalogue",
            message: `Invalid Wikidata JSON "${fileName}": ${String(cause)}`,
          }),
      });
      if (Predicate.isObject(parsed) && Predicate.isObject(parsed.entity)) {
        wikiByAgent.set(
          agentId,
          parsed.entity as WikidataEntityLike & {
            readonly born?: number;
            readonly died?: number;
            readonly floruit?: number;
          },
        );
      }
    }

    const currentYear = new Date().getUTCFullYear();
    const authors = new Map<string, AuthorRecord>();
    for (const [agentId, base] of agents) {
      const entity = wikiByAgent.get(agentId);
      const bornYear =
        base.bornYear ??
        (typeof entity?.born === "number" ? entity.born : null);
      const diedYear =
        base.diedYear ??
        (typeof entity?.died === "number" ? entity.died : null);
      const floruit =
        typeof entity?.floruit === "number" ? entity.floruit : null;
      const active = activeYear({ born: bornYear, died: diedYear, floruit });
      const validActiveYear =
        active && active.year <= currentYear ? active.year : null;
      const era = validActiveYear !== null ? eraFor(validActiveYear).key : null;

      const drafted = draftTraditions.get(agentId);
      let traditions: ReadonlyArray<string> = [];
      if (drafted && drafted.size > 0) {
        traditions = Array.from(drafted).toSorted();
      } else {
        const derived = deriveTraditions(entity, validActiveYear);
        traditions = Array.from(
          new Set(
            derived.flatMap((d) => searchTraditionKeys(d.tradition, d.family)),
          ),
        ).toSorted();
      }

      const wikidataQid =
        wikiOverrides.get(agentId) ??
        (typeof entity?.qid === "string" ? entity.qid : null);

      authors.set(agentId, {
        id: agentId,
        name: base.name,
        kind: base.kind,
        bornYear,
        diedYear,
        activeYear: validActiveYear,
        era,
        traditions,
        wikidataQid: wikidataQid === "none" ? null : wikidataQid,
      });
    }

    return { bookCredits, authors };
  });
}
