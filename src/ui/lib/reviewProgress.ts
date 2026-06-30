import type { DiffFile } from "../../core/types";
import { diffHunkId } from "./ids";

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

/** Build the set of stale (no longer present) file ids when the file list changes. */
export function pruneIdsAbsentFromFiles(
  ids: ReadonlySet<string>,
  files: readonly DiffFile[],
  extractIdPrefix?: (id: string) => string,
): Set<string> | null {
  if (ids.size === 0) {
    return null;
  }

  const validFileIds = new Set(files.map((file) => file.id));
  let stale = false;
  const next = new Set<string>();
  for (const id of ids) {
    const owningFileId = extractIdPrefix ? extractIdPrefix(id) : id;
    if (validFileIds.has(owningFileId)) {
      next.add(id);
    } else {
      stale = true;
    }
  }
  return stale ? next : null;
}

/** Extract the file id portion from a diffHunkId-style key. */
export function fileIdFromHunkId(hunkId: string): string {
  // diffHunkId format: `diff-hunk:${fileId}:${hunkIndex}`. Strip the prefix and trailing index.
  const withoutPrefix = hunkId.startsWith("diff-hunk:") ? hunkId.slice("diff-hunk:".length) : hunkId;
  const lastColon = withoutPrefix.lastIndexOf(":");
  return lastColon < 0 ? withoutPrefix : withoutPrefix.slice(0, lastColon);
}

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
