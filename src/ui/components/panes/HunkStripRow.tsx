import { memo } from "react";
import type { AppTheme } from "../../themes";
import { HunkDots, measureHunkDotsWidth } from "./HunkDots";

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
 * The dot rendering itself lives in {@link HunkDots} so it can stay 1:1 with the in-stream file
 * header. This component owns only the sidebar-specific wrapper: row background, accent rail when
 * selected, and an ellipsis when the dot strip is too wide to fit the sidebar text column.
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
  const effectiveSelectedHunkIndex = selected ? selectedHunkIndex : -1;
  // Drop the strip when it cannot fit. We use the same width measurement HunkDots renders by,
  // so what the sidebar shows matches what would have been painted to the cell.
  const dotsWidth = measureHunkDotsWidth(
    hunkCount,
    reviewedHunks,
    effectiveSelectedHunkIndex,
    Number.MAX_SAFE_INTEGER,
  );
  const fits = dotsWidth > 0 && dotsWidth <= textWidth;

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
        {fits ? (
          <HunkDots
            fileId={fileId}
            hunkCount={hunkCount}
            reviewedHunks={reviewedHunks}
            selectedHunkIndex={effectiveSelectedHunkIndex}
            maxHunks={Number.MAX_SAFE_INTEGER}
            backgroundColor={rowBackground}
            theme={theme}
            onSelectHunk={onSelectHunk}
          />
        ) : (
          <text fg={theme.muted}>…</text>
        )}
      </box>
    </box>
  );
}

export const HunkStripRow = memo(HunkStripRowComponent);
