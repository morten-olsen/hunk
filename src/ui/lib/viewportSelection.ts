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
 * Linearly interpolates the cursor's offset within the viewport from `0` (when fully scrolled up)
 * to `viewportHeight - 1` (when fully scrolled down). The midpoint scroll position naturally
 * produces an offset equal to `floor((viewportHeight - 1) / 2)`, so the user still gets the
 * familiar "centered" feel through the bulk of the document while the cursor can reach every
 * content row at the edges — including the very first and very last hunk. The mapping is
 * monotonic and free of the row gaps that a piecewise ramp formula produces at zone boundaries.
 */
export function computeViewportCursorRow(
  scrollTop: number,
  viewportHeight: number,
  totalContentHeight: number,
): number {
  if (viewportHeight <= 0) {
    return Math.max(0, scrollTop);
  }

  // When the entire content fits in the viewport, the cursor naturally belongs at the top — the
  // user cannot scroll, so there is no monotonic mapping to maintain.
  if (totalContentHeight <= viewportHeight) {
    return Math.max(0, scrollTop);
  }

  const clampedScrollTop = Math.max(0, Math.min(scrollTop, totalContentHeight - viewportHeight));
  const maxScrollTop = totalContentHeight - viewportHeight;
  const offsetFromViewportTop = Math.round(
    (clampedScrollTop * (viewportHeight - 1)) / maxScrollTop,
  );
  return clampedScrollTop + offsetFromViewportTop;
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
