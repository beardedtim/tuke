export const RRF_K = 60;
export const HYBRID_DEPTH = 100;

export interface AlsoInEntry {
  readonly workId: string;
  readonly title: string;
  readonly where: string;
}

export interface DeduplicableHit {
  readonly id: string;
  readonly workId: string;
  readonly title: string;
  readonly where: string;
  readonly score: number;
  readonly alsoIn: ReadonlyArray<AlsoInEntry>;
  readonly fingerprint: string | null;
}

interface KeptEntry<T extends DeduplicableHit> {
  readonly hit: Omit<T, "fingerprint">;
  readonly alsoIn: AlsoInEntry[];
  readonly seenWorkIds: Set<string>;
}

/**
 * Collapse hits sharing a non-null fingerprint into the first kept hit's
 * `alsoIn` list (deduplicated by `workId`), and strip `fingerprint` from output.
 * Matches `deduplicateByFingerprint` semantics: duplicate fingerprints for
 * already-kept entries continue folding even after `kept.length >= limit`,
 * breaking only when a new entry would exceed `limit`.
 */
export function foldDuplicateFingerprints<T extends DeduplicableHit>(
  candidates: ReadonlyArray<T>,
  limit: number,
): ReadonlyArray<Omit<T, "fingerprint">> {
  const kept: Array<KeptEntry<T>> = [];
  const byFp = new Map<string, KeptEntry<T>>();

  for (const candidate of candidates) {
    const { fingerprint, ...hit } = candidate;
    if (fingerprint !== null) {
      const existing = byFp.get(fingerprint);
      if (existing !== undefined) {
        if (!existing.seenWorkIds.has(hit.workId)) {
          existing.seenWorkIds.add(hit.workId);
          existing.alsoIn.push({
            workId: hit.workId,
            title: hit.title,
            where: hit.where,
          });
        }
        continue;
      }
    }
    if (kept.length >= limit) break;
    const entry: KeptEntry<T> = {
      hit,
      alsoIn: [],
      seenWorkIds: new Set([hit.workId]),
    };
    if (fingerprint !== null) {
      byFp.set(fingerprint, entry);
    }
    kept.push(entry);
  }

  return kept.map(
    (entry) =>
      ({
        ...entry.hit,
        alsoIn: entry.alsoIn,
      }) as Omit<T, "fingerprint">,
  );
}

/**
 * Fuse multiple ranked hit lists with 1-indexed Reciprocal Rank Fusion
 * (`1 / (k + rank)`), preserving metadata from the first list in which each
 * `id` appears, breaking ties by ASCII `id ASC`, and folding duplicate
 * fingerprints into `alsoIn`.
 */
export function fuseRankingsRrf<T extends DeduplicableHit>(
  lists: ReadonlyArray<ReadonlyArray<T>>,
  options?: { readonly k?: number; readonly limit?: number },
): ReadonlyArray<Omit<T, "fingerprint">> {
  const k = options?.k ?? RRF_K;
  const byId = new Map<string, { readonly hit: T; score: number }>();

  for (const list of lists) {
    for (const [idx, hit] of list.entries()) {
      const contribution = 1 / (k + idx + 1);
      const existing = byId.get(hit.id);
      if (existing !== undefined) {
        existing.score += contribution;
      } else {
        byId.set(hit.id, { hit, score: contribution });
      }
    }
  }

  const fused = Array.from(
    byId.values(),
    ({ hit, score }) => ({ ...hit, score }) as T,
  );

  fused.sort(
    (a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  return foldDuplicateFingerprints(fused, options?.limit ?? fused.length);
}
