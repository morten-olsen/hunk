import type { DiffFile } from "../../core/types";
import type { DiffSectionGeometry } from "../diff/diffSectionGeometry";
import { findFileSectionAtOffset, type FileSectionLayout } from "./fileSectionLayout";

export interface ViewportCenteredHunkTarget {
  fileId: string;
  hunkIndex: number;
}

/** Pick the hunk nearest one vertical offset within a file body. */
function findNearestHunkIndexAtBodyOffset(
  sectionGeometry: DiffSectionGeometry | undefined,
  bodyOffset: number,
  hunkCount: number,
) {
  if (!sectionGeometry || hunkCount <= 1 || sectionGeometry.hunkBounds.size === 0) {
    return 0;
  }

  let nearestHunkIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let hunkIndex = 0; hunkIndex < hunkCount; hunkIndex += 1) {
    const hunkBounds = sectionGeometry.hunkBounds.get(hunkIndex);
    if (!hunkBounds) {
      continue;
    }

    const hunkBottom = hunkBounds.top + hunkBounds.height - 1;
    if (bodyOffset >= hunkBounds.top && bodyOffset <= hunkBottom) {
      return hunkIndex;
    }

    const distance =
      bodyOffset < hunkBounds.top ? hunkBounds.top - bodyOffset : bodyOffset - hunkBottom;

    // Favor the later hunk on exact ties so ownership hands off when the midpoint reaches center.
    if (
      distance < nearestDistance ||
      (distance === nearestDistance && hunkIndex > nearestHunkIndex)
    ) {
      nearestDistance = distance;
      nearestHunkIndex = hunkIndex;
    }
  }

  return nearestHunkIndex;
}

/**
 * Compute the row that the cursor should follow as the viewport scrolls.
 *
 * Pure "centered" tracking (`scrollTop + viewportHeight / 2`) traps the cursor in the middle of
 * the screen, making the top and bottom `viewportHeight / 2` rows of content unreachable — the
 * first few hunks of the first file and the last few hunks of the last file can never be selected
 * via scrolling. This function shifts the cursor toward the nearer content edge so every row is
 * reachable: at the very top the cursor rides the top of the view, in the middle it stays
 * centered, and near the bottom it rides the bottom of the view. Smooth and monotonic across all
 * scroll positions.
 */
export function computeViewportCursorRow(
  scrollTop: number,
  viewportHeight: number,
  totalContentHeight: number,
): number {
  if (viewportHeight <= 0) {
    return Math.max(0, scrollTop);
  }

  // When the entire content fits in the viewport, the cursor naturally belongs at the top.
  if (totalContentHeight <= viewportHeight) {
    return Math.max(0, scrollTop);
  }

  const halfViewport = Math.floor((viewportHeight - 1) / 2);
  const distanceFromTop = Math.max(0, scrollTop);
  const distanceFromBottom = Math.max(0, totalContentHeight - scrollTop - viewportHeight);

  // Near the top edge: cursor offset within the view shrinks as we approach scrollTop = 0, so
  // when fully scrolled up the cursor sits at row 0 of the content.
  if (distanceFromTop < halfViewport) {
    return scrollTop + distanceFromTop;
  }
  // Near the bottom edge: cursor offset within the view grows toward (viewportHeight - 1) as we
  // approach the document end, keeping the final hunks selectable.
  if (distanceFromBottom < halfViewport) {
    return scrollTop + (viewportHeight - 1 - distanceFromBottom);
  }

  // Comfortable middle: stay centered.
  return scrollTop + halfViewport;
}

/** Resolve the file and hunk nearest the current review viewport cursor. */
export function findViewportCenteredHunkTarget({
  files,
  fileSectionLayouts,
  sectionGeometry,
  scrollTop,
  viewportHeight,
  totalContentHeight,
}: {
  files: DiffFile[];
  fileSectionLayouts: FileSectionLayout[];
  sectionGeometry: DiffSectionGeometry[];
  scrollTop: number;
  viewportHeight: number;
  /** Total height of the review stream content; required so the cursor can reach the bottom edge. */
  totalContentHeight: number;
}): ViewportCenteredHunkTarget | null {
  if (files.length === 0 || fileSectionLayouts.length === 0) {
    return null;
  }

  const cursorRow = computeViewportCursorRow(scrollTop, viewportHeight, totalContentHeight);
  const targetSection = findFileSectionAtOffset(fileSectionLayouts, cursorRow);
  if (!targetSection) {
    return null;
  }

  const targetFile = files[targetSection.sectionIndex];
  if (!targetFile) {
    return null;
  }

  return {
    fileId: targetFile.id,
    hunkIndex: findNearestHunkIndexAtBodyOffset(
      sectionGeometry[targetSection.sectionIndex],
      cursorRow - targetSection.bodyTop,
      targetFile.metadata.hunks.length,
    ),
  };
}
