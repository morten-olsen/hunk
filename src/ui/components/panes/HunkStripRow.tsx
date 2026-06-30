import { memo } from "react";
import { diffHunkId } from "../../lib/ids";
import type { AppTheme } from "../../themes";

const REVIEWED_DOT = "●";
const UNREVIEWED_DOT = "○";

interface HunkStripRowProps {
  fileId: string;
  hunkCount: number;
  /** Hunk index currently focused in the diff pane, or -1 when this file is not selected. */
  selectedHunkIndex: number;
  /** True when this file is the actively-selected one — drives the row-background highlight. */
  selected: boolean;
  reviewedHunks: ReadonlySet<string>;
  paddingLeft?: number;
  textWidth: number;
  theme: AppTheme;
  onSelectHunk: (hunkIndex: number) => void;
}

/**
 * Render the per-hunk review-progress strip directly beneath a file row in the sidebar.
 *
 * Each hunk gets its own colored dot so reviewed vs unreviewed state maps 1:1 to a position in
 * the row. When this file is the active selection, the currently-focused hunk's dot wears the
 * accent color and is bracketed so the user can see where the cursor is and which dot a click
 * would target.
 */
function HunkStripRowComponent({
  fileId,
  hunkCount,
  selectedHunkIndex,
  selected,
  reviewedHunks,
  paddingLeft = 3,
  textWidth,
  theme,
  onSelectHunk,
}: HunkStripRowProps) {
  const rowBackground = selected ? theme.panelAlt : theme.panel;
  // The current-hunk bracket adds 2 visible characters around the focused dot; reserve them up
  // front so the strip never overflows the sidebar text column.
  const currentBracketCost = selected && selectedHunkIndex >= 0 ? 2 : 0;
  const maxDots = Math.max(0, textWidth - currentBracketCost);
  const visibleCount = Math.min(hunkCount, Math.max(0, maxDots));
  const truncated = visibleCount < hunkCount;

  return (
    <box
      style={{
        width: "100%",
        height: 1,
        backgroundColor: rowBackground,
        flexDirection: "row",
      }}
    >
      <box
        style={{
          width: 1,
          height: 1,
          backgroundColor: selected ? theme.accent : rowBackground,
        }}
      />
      <box
        style={{
          flexGrow: 1,
          height: 1,
          paddingLeft,
          flexDirection: "row",
          backgroundColor: rowBackground,
        }}
      >
        {Array.from({ length: visibleCount }, (_, index) => {
          const reviewed = reviewedHunks.has(diffHunkId(fileId, index));
          const current = selected && index === selectedHunkIndex;
          const char = reviewed ? REVIEWED_DOT : UNREVIEWED_DOT;
          const dotColor = current ? theme.text : reviewed ? theme.fileNew : theme.muted;

          return (
            <box
              key={index}
              style={{ height: 1, flexDirection: "row", backgroundColor: rowBackground }}
              onMouseUp={() => onSelectHunk(index)}
            >
              {current ? <text fg={theme.accent}>[</text> : null}
              <text fg={dotColor}>{char}</text>
              {current ? <text fg={theme.accent}>]</text> : null}
            </box>
          );
        })}
        {truncated ? <text fg={theme.muted}>…</text> : null}
      </box>
    </box>
  );
}

export const HunkStripRow = memo(HunkStripRowComponent);
