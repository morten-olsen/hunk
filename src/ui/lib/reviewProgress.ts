import type { DiffFile } from "../../core/types";
import { diffHunkId, fileIdFromHunkId } from "./ids";

/** Stable empty value used to mask the per-file progress map when review mode is off. */
export const EMPTY_REVIEW_PROGRESS_BY_FILE_ID: Record<string, FileReviewProgress> = {};

/** Per-file review progress summary derived from the global reviewed-hunk set. */
export interface FileReviewProgress {
  /** Total hunk count for the file. */
  total: number;
  /** Count of hunks marked reviewed. */
  reviewed: number;
  /** True iff every hunk in the file is reviewed (a file with zero hunks is also "fully reviewed"). */
  fullyReviewed: boolean;
}

/** Compute review progress for one file against the global reviewed-hunk id set. */
export function computeFileReviewProgress(
  file: DiffFile,
  reviewedHunks: ReadonlySet<string>,
): FileReviewProgress {
  const total = file.metadata.hunks.length;
  if (total === 0) {
    return { total: 0, reviewed: 0, fullyReviewed: true };
  }

  let reviewed = 0;
  for (let index = 0; index < total; index += 1) {
    if (reviewedHunks.has(diffHunkId(file.id, index))) {
      reviewed += 1;
    }
  }

  return { total, reviewed, fullyReviewed: reviewed === total };
}

/** Build a per-file review progress map indexed by file id.
 *
 * Reuses object identity from `previous` whenever the per-file progress is value-equal so that
 * downstream `React.memo` comparators (DiffSection's, in particular) can skip re-renders for files
 * whose progress did not actually change after a single-hunk toggle.
 */
export function buildReviewProgressByFileId(
  files: readonly DiffFile[],
  reviewedHunks: ReadonlySet<string>,
  previous?: Record<string, FileReviewProgress>,
): Record<string, FileReviewProgress> {
  const next: Record<string, FileReviewProgress> = {};
  for (const file of files) {
    const computed = computeFileReviewProgress(file, reviewedHunks);
    const prior = previous?.[file.id];
    next[file.id] =
      prior &&
      prior.total === computed.total &&
      prior.reviewed === computed.reviewed &&
      prior.fullyReviewed === computed.fullyReviewed
        ? prior
        : computed;
  }
  return next;
}

/** Build the set of hunk ids belonging to one file. */
export function fileHunkIds(file: DiffFile): string[] {
  return file.metadata.hunks.map((_, index) => diffHunkId(file.id, index));
}

/**
 * Drop ids whose owning file no longer exists in `files`. The optional `extractOwningFileId`
 * lets callers prune a hunk-keyed set (where each id encodes both a file and a hunk index) by
 * teaching the helper how to extract the file portion. Returning `null` from the extractor means
 * "this id doesn't belong to any tracked file" and the id is treated as stale.
 *
 * Returns `null` when nothing changed so callers can preserve React.useState identity.
 */
export function pruneIdsAbsentFromFiles(
  ids: ReadonlySet<string>,
  files: readonly DiffFile[],
  extractOwningFileId?: (id: string) => string | null,
): Set<string> | null {
  if (ids.size === 0) {
    return null;
  }

  const validFileIds = new Set(files.map((file) => file.id));
  let stale = false;
  const next = new Set<string>();
  for (const id of ids) {
    const owningFileId = extractOwningFileId ? extractOwningFileId(id) : id;
    if (owningFileId !== null && validFileIds.has(owningFileId)) {
      next.add(id);
    } else {
      stale = true;
    }
  }
  return stale ? next : null;
}

// Re-export so callers that previously imported `fileIdFromHunkId` from here keep working;
// the canonical definition lives in `./ids` next to `diffHunkId`.
export { fileIdFromHunkId };

/** Result of applying one reviewed-state mutation: the next set plus derived counts. */
export interface AppliedReviewedChange {
  nextReviewedHunks: Set<string>;
  hunkIndices: number[];
  fullyReviewed: boolean;
  /** Whether the file transitioned across the fully-reviewed boundary (either direction). */
  fullyReviewedTransitioned: boolean;
  reviewedHunkCount: number;
}

/**
 * Compute the next reviewed-hunks set after toggling, marking, or unmarking specific indices.
 * Pure helper shared by every code path that mutates reviewed state — keyboard toggles, file-level
 * toggles, daemon-driven mutations — so the auto-collapse and response-payload rules stay in sync.
 *
 * `mode === "toggle"` flips each id; otherwise sets the membership unconditionally. `hunkIndices`
 * being undefined means "all hunks of this file" (used by the file-level toggle and the agent's
 * file-scope path).
 */
export function applyReviewedChange(
  current: ReadonlySet<string>,
  file: DiffFile,
  options: {
    mode: "toggle" | "set";
    /** Required when mode === "set"; specifies the target membership state. */
    reviewed?: boolean;
    /** Specific hunk indices to operate on; undefined means every hunk in the file. */
    hunkIndices?: number[];
  },
): AppliedReviewedChange {
  const allHunkIds = fileHunkIds(file);
  const targetIndices = options.hunkIndices ?? allHunkIds.map((_, index) => index);
  const previouslyFullyReviewed =
    allHunkIds.length > 0 && allHunkIds.every((id) => current.has(id));

  const next = new Set(current);
  for (const index of targetIndices) {
    const id = diffHunkId(file.id, index);
    if (options.mode === "toggle") {
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
    } else if (options.reviewed) {
      next.add(id);
    } else {
      next.delete(id);
    }
  }

  let reviewedHunkCount = 0;
  for (const id of allHunkIds) {
    if (next.has(id)) {
      reviewedHunkCount += 1;
    }
  }
  const fullyReviewed = allHunkIds.length > 0 && reviewedHunkCount === allHunkIds.length;

  return {
    nextReviewedHunks: next,
    hunkIndices: targetIndices,
    fullyReviewed,
    fullyReviewedTransitioned: fullyReviewed !== previouslyFullyReviewed,
    reviewedHunkCount,
  };
}
