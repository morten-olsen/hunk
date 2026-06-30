import { describe, expect, test } from "bun:test";
import type { DiffFile } from "../../core/types";
import { diffHunkId } from "./ids";
import {
  applyReviewedChange,
  buildReviewProgressByFileId,
  computeFileReviewProgress,
  fileHunkIds,
  fileIdFromHunkId,
  pruneIdsAbsentFromFiles,
} from "./reviewProgress";

/** Build a minimal DiffFile shape sufficient for review-progress derivations. */
function createTestDiffFile(id: string, hunkCount: number): DiffFile {
  const hunks = Array.from({ length: hunkCount }, (_, index) => ({
    header: `@@ ${index}`,
    rows: [],
  }));
  return {
    id,
    path: `${id}.ts`,
    stats: { additions: 0, deletions: 0 },
    metadata: {
      type: "change",
      hunks,
    },
  } as unknown as DiffFile;
}

describe("computeFileReviewProgress", () => {
  test("treats a file with no hunks as fully reviewed", () => {
    const file = createTestDiffFile("a", 0);
    expect(computeFileReviewProgress(file, new Set())).toEqual({
      total: 0,
      reviewed: 0,
      fullyReviewed: true,
    });
  });

  test("counts reviewed hunks and marks the file fully reviewed only at total parity", () => {
    const file = createTestDiffFile("a", 3);
    const reviewed = new Set([diffHunkId("a", 0), diffHunkId("a", 2)]);
    expect(computeFileReviewProgress(file, reviewed)).toEqual({
      total: 3,
      reviewed: 2,
      fullyReviewed: false,
    });

    reviewed.add(diffHunkId("a", 1));
    expect(computeFileReviewProgress(file, reviewed).fullyReviewed).toBe(true);
  });

  test("ignores reviewed ids that belong to other files", () => {
    const file = createTestDiffFile("a", 2);
    const reviewed = new Set([diffHunkId("b", 0), diffHunkId("a", 0)]);
    expect(computeFileReviewProgress(file, reviewed).reviewed).toBe(1);
  });
});

describe("buildReviewProgressByFileId", () => {
  test("returns one entry per file keyed by file id", () => {
    const files = [createTestDiffFile("a", 2), createTestDiffFile("b", 1)];
    const reviewed = new Set([diffHunkId("a", 0)]);
    const progress = buildReviewProgressByFileId(files, reviewed);
    expect(progress.a?.reviewed).toBe(1);
    expect(progress.a?.fullyReviewed).toBe(false);
    expect(progress.b?.reviewed).toBe(0);
  });
});

describe("fileHunkIds", () => {
  test("produces the canonical id sequence for every hunk", () => {
    const file = createTestDiffFile("a", 3);
    expect(fileHunkIds(file)).toEqual([diffHunkId("a", 0), diffHunkId("a", 1), diffHunkId("a", 2)]);
  });
});

describe("fileIdFromHunkId", () => {
  test("extracts the file id from a diff-hunk key", () => {
    expect(fileIdFromHunkId("diff-hunk:src/file.ts:2")).toBe("src/file.ts");
  });

  test("returns null when the id has no recognisable prefix so callers can route by intent", () => {
    expect(fileIdFromHunkId("plain-id")).toBeNull();
  });

  test("returns null when the prefixed input lacks a trailing hunk-index segment", () => {
    expect(fileIdFromHunkId("diff-hunk:src/file.ts")).toBeNull();
  });

  test("preserves embedded colons inside the file portion", () => {
    expect(fileIdFromHunkId("diff-hunk:weird:path:5")).toBe("weird:path");
  });
});

describe("applyReviewedChange", () => {
  test("set-mode marks every requested hunk reviewed and reports transition", () => {
    const file = createTestDiffFile("a", 3);
    const change = applyReviewedChange(new Set(), file, {
      mode: "set",
      reviewed: true,
      hunkIndices: [0, 1, 2],
    });
    expect(change.fullyReviewed).toBe(true);
    expect(change.fullyReviewedTransitioned).toBe(true);
    expect(change.reviewedHunkCount).toBe(3);
    expect(change.nextReviewedHunks.size).toBe(3);
  });

  test("set-mode without hunkIndices marks the entire file", () => {
    const file = createTestDiffFile("a", 2);
    const change = applyReviewedChange(new Set(), file, { mode: "set", reviewed: true });
    expect(change.fullyReviewed).toBe(true);
    expect(change.hunkIndices).toEqual([0, 1]);
  });

  test("toggle flips a single hunk's membership", () => {
    const file = createTestDiffFile("a", 2);
    const seeded = new Set([diffHunkId("a", 0)]);
    const flipOff = applyReviewedChange(seeded, file, { mode: "toggle", hunkIndices: [0] });
    expect(flipOff.nextReviewedHunks.has(diffHunkId("a", 0))).toBe(false);
    expect(flipOff.fullyReviewedTransitioned).toBe(false);
  });

  test("reports the transition off the fully-reviewed boundary when partial-unmarking", () => {
    const file = createTestDiffFile("a", 2);
    const fully = new Set([diffHunkId("a", 0), diffHunkId("a", 1)]);
    const change = applyReviewedChange(fully, file, { mode: "set", reviewed: false, hunkIndices: [0] });
    expect(change.fullyReviewed).toBe(false);
    expect(change.fullyReviewedTransitioned).toBe(true);
    expect(change.reviewedHunkCount).toBe(1);
  });

  test("treats a file with zero hunks as not fully reviewed (no boundary to cross)", () => {
    const file = createTestDiffFile("a", 0);
    const change = applyReviewedChange(new Set(), file, { mode: "set", reviewed: true });
    expect(change.fullyReviewed).toBe(false);
    expect(change.fullyReviewedTransitioned).toBe(false);
    expect(change.hunkIndices).toEqual([]);
  });
});

describe("pruneIdsAbsentFromFiles", () => {
  test("keeps file-keyed ids that still match a current file", () => {
    const files = [createTestDiffFile("a", 0), createTestDiffFile("b", 0)];
    const result = pruneIdsAbsentFromFiles(new Set(["a", "b"]), files);
    // No drop required — same-set short circuit returns null.
    expect(result).toBeNull();
  });

  test("drops file ids no longer present", () => {
    const files = [createTestDiffFile("a", 0)];
    const result = pruneIdsAbsentFromFiles(new Set(["a", "ghost"]), files);
    expect(result).not.toBeNull();
    expect(Array.from(result!)).toEqual(["a"]);
  });

  test("uses the extractor to find the owning file for nested keys", () => {
    const files = [createTestDiffFile("a", 1)];
    const ids = new Set([diffHunkId("a", 0), diffHunkId("ghost", 0)]);
    const result = pruneIdsAbsentFromFiles(ids, files, fileIdFromHunkId);
    expect(result).not.toBeNull();
    expect(Array.from(result!)).toEqual([diffHunkId("a", 0)]);
  });
});
