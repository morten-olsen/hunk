import { memo } from "react";
import { diffHunkId } from "../../lib/ids";
import type { AppTheme } from "../../themes";

const REVIEWED_DOT = "●";
const UNREVIEWED_DOT = "○";

/**
 * Default cap for the per-hunk dot strip in compact contexts (the in-stream file header). Files
 * with more hunks fall back to a numeric chip in the caller. Sidebar callers may opt out by
 * passing a larger limit.
 */
export const HUNK_DOTS_DEFAULT_MAX = 15;

interface HunkDotsProps {
  fileId: string;
  hunkCount: number;
  reviewedHunks: ReadonlySet<string> | undefined;
  /** Hunk index of the active cursor on this file, or -1 when the file is not focused. */
  selectedHunkIndex: number;
  /** Maximum dots to render inline; the strip is hidden when hunkCount exceeds this. */
  maxHunks?: number;
  /** Background color of the row that owns the strip — propagated to the dot boxes. */
  backgroundColor: string;
  theme: AppTheme;
  /** Optional per-dot click handler. Sidebar uses this to jump to a specific hunk. */
  onSelectHunk?: (hunkIndex: number) => void;
}

/**
 * Measure the width (in cells) that {@link HunkDots} will render given the same inputs. Callers
 * use this to reserve space in single-row layouts (file headers) so the filename can truncate
 * around the strip instead of being shoved off-screen by it.
 */
export function measureHunkDotsWidth(
  hunkCount: number,
  reviewedHunks: ReadonlySet<string> | undefined,
  selectedHunkIndex: number,
  maxHunks: number = HUNK_DOTS_DEFAULT_MAX,
): number {
  if (!reviewedHunks || hunkCount === 0 || hunkCount > maxHunks) {
    return 0;
  }
  const currentBracketCost =
    selectedHunkIndex >= 0 && selectedHunkIndex < hunkCount ? 2 : 0;
  return hunkCount + currentBracketCost;
}

/**
 * Render the per-hunk dot strip. Each hunk gets one `●` (reviewed) or `○` (unreviewed); the
 * currently-focused hunk is wrapped in accent-colored `[`/`]` brackets. Skips rendering entirely
 * when there are no reviewed-hunk tracking inputs or the file has too many hunks to display
 * inline.
 *
 * Shared by the in-stream file header (DiffFileHeaderRow) and the sidebar hunk strip
 * (HunkStripRow). All visual rules (characters, colors, brackets, width) live in one place so the
 * two surfaces cannot drift.
 */
function HunkDotsComponent({
  fileId,
  hunkCount,
  reviewedHunks,
  selectedHunkIndex,
  maxHunks = HUNK_DOTS_DEFAULT_MAX,
  backgroundColor,
  theme,
  onSelectHunk,
}: HunkDotsProps) {
  if (!reviewedHunks || hunkCount === 0 || hunkCount > maxHunks) {
    return null;
  }
  const showCurrentHunkMarker = selectedHunkIndex >= 0 && selectedHunkIndex < hunkCount;

  return (
    <>
      {Array.from({ length: hunkCount }, (_, index) => {
        const reviewed = reviewedHunks.has(diffHunkId(fileId, index));
        const current = showCurrentHunkMarker && index === selectedHunkIndex;
        const dotColor = current ? theme.text : reviewed ? theme.fileNew : theme.muted;
        const char = reviewed ? REVIEWED_DOT : UNREVIEWED_DOT;
        const handleSelect = onSelectHunk ? () => onSelectHunk(index) : undefined;

        return (
          <box
            key={index}
            style={{ height: 1, flexDirection: "row", backgroundColor }}
            onMouseUp={handleSelect}
          >
            {current ? <text fg={theme.accent}>[</text> : null}
            <text fg={dotColor}>{char}</text>
            {current ? <text fg={theme.accent}>]</text> : null}
          </box>
        );
      })}
    </>
  );
}

// Wrap in a memo so consumers that re-render frequently (DiffPane on scroll, SidebarPane on
// every hunk toggle via the reviewedHunks identity) can skip the dot tree when nothing changed.
export const HunkDots = memo(HunkDotsComponent);
