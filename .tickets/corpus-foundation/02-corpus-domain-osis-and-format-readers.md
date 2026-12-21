# Ticket 02: Corpus Domain Vocabularies, OSIS Reference Parser & Rich Format Readers

- **Epic:** [Corpus Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-gitignored-data-exclusions-and-db-tuning.md`](./01-gitignored-data-exclusions-and-db-tuning.md)
- **Unlocks:** [`03-paradedb-migrations-indexer-and-corpus-service.md`](./03-paradedb-migrations-indexer-and-corpus-service.md)

## Goal

Implement pure, richly typed Effect v4 corpus modules in `services/api/src/corpus/` covering:

1. Domain vocabularies (Cambridge History `ERAS`, church `TRADITIONS` + `FAMILIES`, Sefaria `COLLECTIONS`, and 4 source specs).
2. Deterministic OSIS Scripture reference parsing and normalization (`John 3:16`, `Rom 8:28–39`, `1 Cor. 13:4-7`, `Ps.23`, `Gen.1.1-Gen.1.5`) for both direct Bible reading and ThML `<scripRef>` extraction.
3. Compatible UUIDv5 passage IDs (`PASSAGE_NAMESPACE = "d19aaf86-01f6-41f0-814b-369e5a2a06a1"`), `<= 400`-word search chunking, and normalized 50-word duplicate-edition passage fingerprints.
4. Pure readers for **CCEL ThML** (preserving hierarchical TOC `units`, structured reading blocks, inline footnote anchors, `<scripRef>` citations, and a narrowed editorial-title heuristic), **Bible Gateway chapters** (verses, headings, poetry lineation, inline footnote refs), **Sefaria JSON** (segments, `Daf` 2a/2b numbering, inline footnotes), **Pseudepigrapha** (Wesley Center HTML & Wikisource JSON), **OpenBible cross-references** (`cross-references.zip` / TSV), and optional **catalogue TOMLs** (`book-credits.toml`, `tradition-drafts.toml`, `wikidata-overrides.toml`, `_authors` + `reference/wikidata/*.json`).

## Files in Scope

- `services/api/src/corpus/errors.ts` (new)
- `services/api/src/corpus/taxonomy.ts` (new — `ERAS`, `TRADITIONS`, `FAMILIES`, `SEFARIA_COLLECTIONS`, `SOURCE_SPECS`, `activeYear`, `deriveTraditions`)
- `services/api/src/corpus/osis.ts` (new — canonical 66 + Deuterocanonical book aliases, human & OSIS ref parser/formatter)
- `services/api/src/corpus/chunk.ts` (new — `MAX_WORDS = 400` sentence-aware splitter/packer, UUIDv5 `computePassageUuids`, `computePassageFingerprint`)
- `services/api/src/corpus/readers/dom.ts` (new — shared `htmlparser2` + `node:zlib` gunzip helpers so `jscpd` stays at 0% duplication)
- `services/api/src/corpus/readers/thml.ts` (new)
- `services/api/src/corpus/readers/biblegateway.ts` (new)
- `services/api/src/corpus/readers/sefaria.ts` (new)
- `services/api/src/corpus/readers/pseudepigrapha.ts` (new)
- `services/api/src/corpus/readers/openbible.ts` (new)
- `services/api/src/corpus/readers/catalogue.ts` (new)
- `services/api/test/corpus-taxonomy-osis.test.ts` (new)
- `services/api/test/corpus-readers.test.ts` (new)

## Implementation Steps

### 1. Typed errors & domain taxonomy (`errors.ts`, `taxonomy.ts`)

- Define `CorpusParseError` and `InvalidScriptureRefError` via `Schema.TaggedError` (zero `throw` statements in `services/api/src/**`).
- Port `ERAS` (`to-300`, `300-600`, `600-1100`, `1100-1500`, `1500-1660`, `1660-1815`, `1815-1914`, `1914-2000`, `since-2000`), `TRADITIONS` (`early-church`, `catholic`, `orthodox`, `oriental-orthodox`, `church-of-the-east`, `protestant`, `other-christian`, `jewish`), `FAMILIES`, `SCHISM_YEAR = 1054`, `activeYear`, and `SEFARIA_COLLECTIONS` (`mishnah`, `tosefta`, `bavli`, `yerushalmi`, `midrash-halakhah`, `midrash-aggadah`, `targum`, `second-temple`).
- Ensure `philo` (`philo/works`) and `josephus` (`josephus/complete`) resolve cleanly to `jewish` / `to-300` when catalogued.

### 2. OSIS Scripture reference parser (`osis.ts`)

- Map canonical Protestant (66) and Deuterocanonical/Apocryphal books (matching Bible Gateway folder codes in `CEB`/`NRSVUE`: `Tob`, `Jdt`, `EsthGr`, `Wis`, `Sir`, `Bar`, `EpJer`, `PrAzar`, `Sus`, `Bel`, `1Macc`–`4Macc`, `1Esd`, `2Esd`, `PrMan`, `AddPs`) with common abbreviations (`Gen`, `Gn`, `Matt`, `Mt`, `Rom`, `1 Cor`, `Ps`, `Song`, `Sir`, etc.) and canonical book order (`1..84`).
- Parse both human citations (`"John 3:16"`, `"Romans 8:28-39"`, `"Psalm 23"`, `"1 Cor. 13:4–7"`) and OSIS attributes from ThML `<scripRef passage="...">` / OpenBible TSV (`"John.3.16"`, `"Rom.1.19-Rom.1.20"`) into normalized `{ book, startChapter, startVerse, endChapter, endVerse, osisRef, displayLabel }` plus numeric verse-key bounds (`bookOrd * 1_000_000 + chapter * 1_000 + verse`) so range overlap queries in SQL use fast integer range predicates (`start_verse_key <= endBound AND end_verse_key >= startBound`)!

### 3. UUIDv5, chunking & duplicate-edition fingerprinting (`chunk.ts`)

- Implement deterministic RFC 4122 / RFC 9562 UUIDv5 using `node:crypto` (`createHash("sha1")`) with `PASSAGE_NAMESPACE = "d19aaf86-01f6-41f0-814b-369e5a2a06a1"` and `JSON.stringify([source, externalId, kind, unitKey, ref, sectionPath, body, occurrence])` matching `soren.search.index.passage_uuids` byte-for-byte (include a golden-vector unit test verifying exact UUID output!).
- Implement `chunkBlocks` (`MAX_WORDS = 400`, sentence-boundary splitting) for `corpus_passages` search chunks.
- Implement `computePassageFingerprint(body: string): string`: lowercase, strip punctuation/diacritics, take the first 50 normalized words (or all words if >= 12 words; return `null` for tiny fragments < 12 words so short headings/verses like `"Amen."` never falsely deduplicate!), and hash to a 16-byte hex digest.

### 4. Rich format readers (`readers/*.ts`)

Unlike `soren`, each reader outputs **both** (a) structured reading units/blocks for human reading and (b) search passages:

- **CCEL ThML (`readers/thml.ts`):**
  - Parse gzipped XML via `htmlparser2` (`xmlMode: true`).
  - Extract `ThML.head` metadata (`DC.Title`, `DC.Creator`, `DC.Language`) and `div1..div6` + `hymn` tree (`unitKey`, `parentKey`, `ord`, `title`, `sectionPath`).
  - Skip apparatus indexes (`Index of Scripture`, `Subject Index`, etc.), and **fix the false-positive `editorial` heuristic**: only mark a unit `editorial = true` for genuine front/back-matter editorial titles (`Translator's Preface`, `Editor's Preface`, `Introductory Essay`, `Prolegomena`, `Biographical Notice`, `Memoir of...`), **never** flagging primary patristic works titled `Book I..XXII`, `Life of Antony`, `Life of Constantine`, `Life of S. Hilarion`, `Letters of...`, or `Oration...` (unless nested under an ancestor already flagged `Prolegomena` / `Introductory Note`).
  - Produce structured reading blocks per unit (`heading`, `paragraph`, `poetry`, `blockquote`, `list-item`, `table`) with inline footnote markers (`[noteIndex]`) and extracted `<scripRef>` OSIS ranges (`{ unitKey, rawText, parsedRef }`), **plus** `<= 400`-word text and note search passages.
- **Bible Gateway (`readers/biblegateway.ts`):**
  - Parse gzipped print-view HTML (`div.passage-content`): extract translation full name, chapter label, pericope headings, verses (preserving poetry line breaks as `lines: readonly string[]` for reader typography alongside collapsed `body` for BM25 search, plus `wordsOfJesus: boolean` when `.woj` spans appear, and inline footnote anchors), and footnotes tied to their verse OSIS `ref`.
- **Sefaria (`readers/sefaria.ts`):**
  - Parse gzipped Sefaria JSON (`title`, `categories`, `sectionNames`, jagged `text` array or named-part object), computing `Daf` (`2a`, `2b`) references, inline `<i class="footnote">` extraction, Sefaria `collection` + settled `era`, reading segments grouped by chapter/daf, and `<= 400`-word search passages.
- **Pseudepigrapha (`readers/pseudepigrapha.ts`):**
  - Parse Wesley Center HTML and Wikisource `action=parse` JSON pages, stripping boilerplate notices, fixing the known Sibylline Oracles `"Contents of Book N"` synopsis (flagging `editorial = true`), and deduplicating repeated chapter/psalm headings.
- **OpenBible (`readers/openbible.ts`) & Catalogue (`readers/catalogue.ts`):**
  - Extract `cross_references.txt` from `cross-references.zip` (Note: Node's `node:zlib` inflates raw deflate streams; implement a tiny 40-line local-file-header ZIP reader using `zlib.inflateRawSync` so zero ZIP npm dependency is needed!) and parse `{ fromRef, toRef, startVerseKey, endVerseKey, votes }`.
  - Parse `book-credits.toml`, `tradition-drafts.toml`, `wikidata-overrides.toml`, `people.toml` via `smol-toml`, plus `_authors/*` HTML bios and `reference/wikidata/*.json` snapshots when present on disk.

### 5. Comprehensive Docker-free tests

- Test every reader, error branch (corrupt gzip, malformed XML/JSON, missing `ThML.body` or `passage-content`), OSIS edge case (verse ranges, cross-chapter ranges, Deuterocanonical codes, invalid refs via `Effect.flip`), UUIDv5 golden vectors, editorial heuristic regression cases (Augustine _Confessions_ Book I / Eusebius _Life of Constantine_ NOT flagged editorial; Schaff _Prolegomena_ and _Translator's Preface_ flagged editorial), and ZIP/TSV OpenBible parsing using small synthetic fixtures created in test code.

## Verification & Acceptance Criteria

- All tests run 100% in-memory without Docker or `data/` on disk.
- Zero `throw` statements in `services/api/src/**`; zero code duplication (`pnpm check:dupes`); zero unused exports (`pnpm check:unused` — ensure Ticket `02` exports are consumed by tests and clean under `knip`).
- `task verify` passes all static checks, diff coverage (>= 90% statements / >= 80% branches), Stryker diff mutations (>= 80%), and Playwright E2E, with Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
