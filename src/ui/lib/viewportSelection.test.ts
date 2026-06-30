import { describe, expect, test } from "bun:test";
import { createTestDiffFile, lines } from "../../../test/helpers/diff-helpers";
import { measureDiffSectionGeometry } from "../diff/diffSectionGeometry";
import { buildFileSectionLayouts, buildInStreamFileHeaderHeights } from "./fileSectionLayout";
import {
  computeViewportCursorRow,
  findViewportCenteredHunkTarget,
} from "./viewportSelection";
import { resolveTheme } from "../themes";

/** Build one tall file with two distant changed lines so the diff parser produces two hunks. */
function createWideTwoHunkFile(id: string, path: string, start = 1) {
  const beforeLines = Array.from(
    { length: 80 },
    (_, index) => `export const line${start + index} = ${start + index};`,
  );
  const afterLines = [...beforeLines];

  afterLines[0] = `export const line${start} = ${start + 1000};`;
  afterLines[59] = `export const line${start + 59} = ${start + 5900};`;

  return createTestDiffFile({
    after: lines(...afterLines),
    before: lines(...beforeLines),
    context: 3,
    id,
    path,
  });
}

/** Convert one desired viewport-center offset into the scrollTop that centers it on screen. */
function scrollTopForCenter(centerOffset: number, viewportHeight: number) {
  return Math.max(0, centerOffset - Math.max(0, Math.floor((viewportHeight - 1) / 2)));
}

/**
 * Build a scrollTop that places the cursor on a target row, given the new edge-riding formula
 * in `computeViewportCursorRow`. Falls back to the simple centered offset when the target lies
 * far enough from both edges; otherwise binary-searches the monotonic mapping.
 */
function scrollTopForCursor(
  targetRow: number,
  viewportHeight: number,
  totalContentHeight: number,
) {
  const halfViewport = Math.max(0, Math.floor((viewportHeight - 1) / 2));
  if (totalContentHeight <= viewportHeight) {
    return 0;
  }
  const maxScrollTop = totalContentHeight - viewportHeight;
  // Centered guess: works whenever the target sits in the comfortable middle zone.
  const centered = Math.min(Math.max(0, targetRow - halfViewport), maxScrollTop);
  if (computeViewportCursorRow(centered, viewportHeight, totalContentHeight) === targetRow) {
    return centered;
  }
  // Otherwise binary-search the monotonic mapping for an exact match.
  let lo = 0;
  let hi = maxScrollTop;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const row = computeViewportCursorRow(mid, viewportHeight, totalContentHeight);
    if (row === targetRow) return mid;
    if (row < targetRow) lo = mid + 1;
    else hi = mid - 1;
  }
  // Closest scrollTop the formula can hit when the target row isn't exactly reachable.
  return Math.min(Math.max(lo, 0), maxScrollTop);
}

describe("findViewportCenteredHunkTarget", () => {
  const theme = resolveTheme("github-dark-default", null);

  test("switches the active file when the viewport center enters a later file", () => {
    const firstFile = createTestDiffFile({
      after: "export const alpha = 2;\n",
      before: "export const alpha = 1;\n",
      id: "first",
      path: "first.ts",
    });
    const secondFile = createWideTwoHunkFile("second", "second.ts", 100);
    const files = [firstFile, secondFile];
    const sectionGeometry = files.map((file) =>
      measureDiffSectionGeometry(file, "split", true, theme, [], 160, true, false),
    );
    const fileSectionLayouts = buildFileSectionLayouts(
      files,
      sectionGeometry.map((geometry) => geometry.bodyHeight),
      buildInStreamFileHeaderHeights(files),
    );
    const viewportHeight = 7;
    const secondFileFirstHunkTop =
      fileSectionLayouts[1]!.bodyTop + sectionGeometry[1]!.hunkBounds.get(0)!.top;

    expect(
      findViewportCenteredHunkTarget({
        files,
        fileSectionLayouts,
        sectionGeometry,
        scrollTop: scrollTopForCenter(secondFileFirstHunkTop, viewportHeight),
        viewportHeight,
        totalContentHeight: fileSectionLayouts[1]!.sectionBottom,
      }),
    ).toEqual({ fileId: "second", hunkIndex: 0 });
  });

  test("picks the nearest hunk when the viewport center lands in a collapsed gap", () => {
    const file = createWideTwoHunkFile("gap", "gap.ts");
    const geometry = measureDiffSectionGeometry(file, "split", true, theme, [], 160, true, false);
    const viewportHeight = 7;
    const fileSectionLayouts = buildFileSectionLayouts(
      [file],
      [geometry.bodyHeight],
      buildInStreamFileHeaderHeights([file]),
    );
    const firstHunk = geometry.hunkBounds.get(0)!;
    const secondHunk = geometry.hunkBounds.get(1)!;
    const centeredGapOffset = Math.max(firstHunk.top + firstHunk.height, secondHunk.top - 1);

    const totalContentHeight = fileSectionLayouts[0]!.sectionBottom;
    expect(
      findViewportCenteredHunkTarget({
        files: [file],
        fileSectionLayouts,
        sectionGeometry: [geometry],
        scrollTop: scrollTopForCursor(
          fileSectionLayouts[0]!.bodyTop + centeredGapOffset,
          viewportHeight,
          totalContentHeight,
        ),
        viewportHeight,
        totalContentHeight,
      }),
    ).toEqual({ fileId: "gap", hunkIndex: 1 });
  });
});

describe("computeViewportCursorRow", () => {
  test("rides the top of the viewport so the first content row is reachable", () => {
    // At scrollTop=0 the cursor sits at the very top of the content; the very first hunk must be
    // selectable just by scrolling to the top.
    expect(computeViewportCursorRow(0, 30, 200)).toBe(0);
  });

  test("rides the bottom of the viewport so the last content row is reachable", () => {
    // At max scrollTop the cursor reaches the final content row (199); without this the last
    // hunks can never be the centered selection target.
    expect(computeViewportCursorRow(170, 30, 200)).toBe(199);
  });

  test("places the cursor near the viewport midpoint at the midpoint scroll position", () => {
    // Linear interpolation: at scrollTop = maxScrollTop / 2 the cursor offset within the view is
    // approximately halfViewport, giving the user the familiar "centered" feel through the bulk
    // of the document.
    const halfViewport = Math.floor(29 / 2);
    const offset = computeViewportCursorRow(85, 30, 200) - 85;
    expect(Math.abs(offset - halfViewport)).toBeLessThanOrEqual(1);
  });

  test("returns scrollTop when the entire content fits inside the viewport", () => {
    expect(computeViewportCursorRow(0, 30, 10)).toBe(0);
    expect(computeViewportCursorRow(5, 30, 10)).toBe(5);
  });

  test("cursor row is monotonically non-decreasing as scrollTop grows", () => {
    let previous = -1;
    for (let scrollTop = 0; scrollTop <= 200; scrollTop += 1) {
      const row = computeViewportCursorRow(scrollTop, 30, 230);
      expect(row).toBeGreaterThanOrEqual(previous);
      previous = row;
    }
  });

  test("content rows are reached densely, with no large gaps between selectable rows", () => {
    // Pigeonhole prevents hitting every row when (maxScrollTop + 1) < totalContentHeight, but the
    // linear-interpolation formula must reach the absolute endpoints and never skip more than one
    // row between reached rows — that's the guarantee `findNearestHunkIndexAtBodyOffset` relies
    // on so every hunk remains selectable.
    const viewportHeight = 30;
    const totalContentHeight = 200;
    const maxScrollTop = totalContentHeight - viewportHeight;
    const reached = new Set<number>();
    for (let scrollTop = 0; scrollTop <= maxScrollTop; scrollTop += 1) {
      reached.add(computeViewportCursorRow(scrollTop, viewportHeight, totalContentHeight));
    }
    expect(reached.has(0)).toBe(true);
    expect(reached.has(totalContentHeight - 1)).toBe(true);
    // We reach one row per scrollTop step; collisions from rounding are bounded by viewportHeight.
    expect(reached.size).toBeGreaterThanOrEqual(maxScrollTop - viewportHeight);
    const sorted = Array.from(reached).sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(sorted[index]! - sorted[index - 1]!).toBeLessThanOrEqual(2);
    }
  });
});
