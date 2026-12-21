import { inflateRawSync } from "node:zlib";
import { Effect, Option } from "effect";
import { CorpusParseError } from "../errors.ts";
import { tryParseScriptureRef } from "../osis.ts";

export interface OpenBibleCrossRef {
  readonly fromRef: string;
  readonly toRef: string;
  readonly fromStartKey: number;
  readonly fromEndKey: number;
  readonly toStartKey: number;
  readonly toEndKey: number;
  readonly votes: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

export function extractZipEntryUtf8(
  zipBuffer: Buffer,
  entryName: string,
): Effect.Effect<string, CorpusParseError> {
  return Effect.try({
    try: () => {
      let eocdOffset = -1;
      const minOffset = Math.max(0, zipBuffer.length - 65557);
      for (let i = zipBuffer.length - 22; i >= minOffset; i -= 1) {
        if (zipBuffer.readUInt32LE(i) === EOCD_SIGNATURE) {
          eocdOffset = i;
          break;
        }
      }
      if (eocdOffset === -1) {
        return {
          ok: false as const,
          message: "Invalid ZIP: missing end-of-central-directory record.",
        };
      }
      const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
      let cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

      for (let i = 0; i < totalEntries; i += 1) {
        if (zipBuffer.readUInt32LE(cdOffset) !== CD_SIGNATURE) {
          return {
            ok: false as const,
            message: "Invalid ZIP: corrupt central directory header.",
          };
        }
        const compression = zipBuffer.readUInt16LE(cdOffset + 10);
        const compressedSize = zipBuffer.readUInt32LE(cdOffset + 20);
        const fileNameLen = zipBuffer.readUInt16LE(cdOffset + 28);
        const extraLen = zipBuffer.readUInt16LE(cdOffset + 30);
        const commentLen = zipBuffer.readUInt16LE(cdOffset + 32);
        const localHeaderOffset = zipBuffer.readUInt32LE(cdOffset + 42);
        const name = zipBuffer
          .subarray(cdOffset + 46, cdOffset + 46 + fileNameLen)
          .toString("utf8");

        if (name === entryName) {
          if (zipBuffer.readUInt32LE(localHeaderOffset) !== LFH_SIGNATURE) {
            return {
              ok: false as const,
              message: "Invalid ZIP: corrupt local file header.",
            };
          }
          const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
          const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
          const dataStart =
            localHeaderOffset + 30 + localNameLen + localExtraLen;
          const compressed = zipBuffer.subarray(
            dataStart,
            dataStart + compressedSize,
          );
          if (compression === 0) {
            return { ok: true as const, text: compressed.toString("utf8") };
          }
          if (compression === 8) {
            return {
              ok: true as const,
              text: inflateRawSync(compressed).toString("utf8"),
            };
          }
          return {
            ok: false as const,
            message: `Unsupported ZIP compression method ${compression}.`,
          };
        }

        cdOffset += 46 + fileNameLen + extraLen + commentLen;
      }

      return {
        ok: false as const,
        message: `ZIP entry "${entryName}" not found.`,
      };
    },
    catch: (cause) =>
      new CorpusParseError({
        source: "openbible",
        message: `Failed to read ZIP archive: ${String(cause)}`,
      }),
  }).pipe(
    Effect.flatMap((result) =>
      result.ok
        ? Effect.succeed(result.text)
        : Effect.fail(
            new CorpusParseError({
              source: "openbible",
              message: result.message,
            }),
          ),
    ),
  );
}

export function parseOpenBibleTsv(
  tsvText: string,
): ReadonlyArray<OpenBibleCrossRef> {
  const rows: OpenBibleCrossRef[] = [];
  for (const rawLine of tsvText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (
      line.length === 0 ||
      line.startsWith("#") ||
      line.startsWith("From Verse\t")
    ) {
      continue;
    }
    const parts = line.split("\t");
    const fromRaw = parts[0]?.trim() ?? "";
    const toRaw = parts[1]?.trim() ?? "";
    const votesRaw = parts[2]?.trim() ?? "0";
    const votes = Number.parseInt(votesRaw, 10);
    if (!fromRaw || !toRaw || !Number.isFinite(votes)) continue;

    const fromParsed = tryParseScriptureRef(fromRaw);
    const toParsed = tryParseScriptureRef(toRaw);
    if (Option.isNone(fromParsed) || Option.isNone(toParsed)) continue;

    rows.push({
      fromRef: fromParsed.value.osisRef,
      toRef: toParsed.value.osisRef,
      fromStartKey: fromParsed.value.startVerseKey,
      fromEndKey: fromParsed.value.endVerseKey,
      toStartKey: toParsed.value.startVerseKey,
      toEndKey: toParsed.value.endVerseKey,
      votes,
    });
  }
  return rows;
}
