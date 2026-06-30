import type { SidebarEntry } from "./files";

export interface SidebarRenderWindowEntryItem {
  kind: "entry";
  entry: SidebarEntry;
  entryIndex: number;
}

export interface SidebarRenderWindowSpacerItem {
  kind: "spacer";
  key: string;
  height: number;
  startIndex: number;
  endIndex: number;
}

export type SidebarRenderWindowItem = SidebarRenderWindowEntryItem | SidebarRenderWindowSpacerItem;

export interface SidebarRenderWindowPlan {
  items: SidebarRenderWindowItem[];
  mountedEntryIndices: number[];
  visibleStartIndex: number | null;
  visibleEndIndex: number | null;
  topSpacerHeight: number;
  bottomSpacerHeight: number;
}

/**
 * Resolve which entries intersect the visible scroll window given each entry's row height. The
 * heights array is parallel to `entries` so file rows that own a per-hunk strip (height 2) and
 * plain rows (height 1) can coexist without forcing the windowing code to know what a strip is.
 *
 * Returns null when there is nothing to mount (empty entries or zero viewport).
 */
function findVisibleEntryRange(
  entryHeights: readonly number[],
  scrollTop: number,
  viewportHeight: number,
) {
  if (entryHeights.length === 0 || viewportHeight <= 0) {
    return null;
  }

  const minY = Math.max(0, scrollTop);
  const maxY = minY + Math.max(0, viewportHeight);

  let cursor = 0;
  let startIndex: number | null = null;
  let endIndex: number | null = null;

  for (let index = 0; index < entryHeights.length; index += 1) {
    const top = cursor;
    const bottom = cursor + entryHeights[index]!;
    if (bottom > minY && top < maxY) {
      if (startIndex === null) {
        startIndex = index;
      }
      endIndex = index;
    } else if (startIndex !== null && top >= maxY) {
      break;
    }
    cursor = bottom;
  }

  if (startIndex === null || endIndex === null) {
    return null;
  }
  return { startIndex, endIndex };
}

function addEntryIndexRange(
  indices: Set<number>,
  startIndex: number,
  endIndex: number,
  count: number,
) {
  const start = Math.max(0, startIndex);
  const end = Math.min(count - 1, endIndex);

  for (let index = start; index <= end; index += 1) {
    indices.add(index);
  }
}

/** Total height of the inclusive index range, computed from per-entry heights. */
function entryRangeHeight(entryHeights: readonly number[], startIndex: number, endIndex: number) {
  if (startIndex > endIndex) {
    return 0;
  }
  let total = 0;
  for (let index = startIndex; index <= endIndex; index += 1) {
    total += entryHeights[index] ?? 0;
  }
  return total;
}

/**
 * Build a sparse sidebar render plan that preserves exact scroll height with spacers. Entry
 * heights are caller-supplied so the sidebar's mix of single-row file entries and two-row file
 * entries (file + per-hunk strip) can be virtualised correctly — strips and their owning file
 * rows always mount together because they live on the same entry.
 */
export function buildSidebarRenderWindow({
  entries,
  entryHeights,
  estimatedViewportRows = 32,
  overscanRows = 4,
  scrollTop,
  selectedFileId,
  viewportHeight,
}: {
  entries: SidebarEntry[];
  entryHeights: readonly number[];
  estimatedViewportRows?: number;
  overscanRows?: number;
  scrollTop: number;
  selectedFileId?: string;
  viewportHeight: number;
}): SidebarRenderWindowPlan {
  const mountedIndices = new Set<number>();
  const effectiveViewportHeight =
    viewportHeight > 0 ? viewportHeight : Math.max(0, Math.floor(estimatedViewportRows));
  const visibleRange = findVisibleEntryRange(entryHeights, scrollTop, effectiveViewportHeight);
  const clampedOverscanRows = Math.max(0, Math.floor(overscanRows));

  if (visibleRange) {
    addEntryIndexRange(
      mountedIndices,
      visibleRange.startIndex - clampedOverscanRows,
      visibleRange.endIndex + clampedOverscanRows,
      entries.length,
    );
  }

  if (selectedFileId) {
    const selectedIndex = entries.findIndex(
      (entry) => entry.kind === "file" && entry.id === selectedFileId,
    );
    if (selectedIndex >= 0) {
      mountedIndices.add(selectedIndex);
    }
  }

  const mountedEntryIndices = Array.from(mountedIndices).sort((left, right) => left - right);
  const items: SidebarRenderWindowItem[] = [];
  let cursor = 0;
  let topSpacerHeight = 0;
  let bottomSpacerHeight = 0;

  const pushSpacer = (startIndex: number, endIndex: number) => {
    const height = entryRangeHeight(entryHeights, startIndex, endIndex);
    if (height <= 0) {
      return;
    }

    const item: SidebarRenderWindowSpacerItem = {
      kind: "spacer",
      key: `sidebar-spacer:${startIndex}:${endIndex}`,
      height,
      startIndex,
      endIndex,
    };
    if (startIndex === 0) {
      topSpacerHeight += height;
    }
    if (endIndex === entries.length - 1) {
      bottomSpacerHeight += height;
    }
    items.push(item);
  };

  for (const index of mountedEntryIndices) {
    if (index > cursor) {
      pushSpacer(cursor, index - 1);
    }

    const entry = entries[index];
    if (entry) {
      items.push({ kind: "entry", entry, entryIndex: index });
    }
    cursor = index + 1;
  }

  if (cursor < entries.length) {
    pushSpacer(cursor, entries.length - 1);
  }

  // With no mounted rows, one spacer represents the full sidebar extent so the scrollbox keeps
  // its planned height.
  if (mountedEntryIndices.length === 0 && entries.length > 0) {
    const fullHeight = entryRangeHeight(entryHeights, 0, entries.length - 1);
    topSpacerHeight = fullHeight;
    bottomSpacerHeight = fullHeight;
  }

  return {
    items,
    mountedEntryIndices,
    visibleStartIndex: visibleRange?.startIndex ?? null,
    visibleEndIndex: visibleRange?.endIndex ?? null,
    topSpacerHeight,
    bottomSpacerHeight,
  };
}
