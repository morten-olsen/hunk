import type { DiffFile } from "../../../core/types";
import { fileLabelParts } from "../../lib/files";
import { diffHunkId } from "../../lib/ids";
import type { FileReviewProgress } from "../../lib/reviewProgress";
import { fitText } from "../../lib/text";
import type { AppTheme } from "../../themes";

interface DiffFileHeaderRowProps {
  file: DiffFile;
  headerLabelWidth: number;
  headerStatsWidth: number;
  isCollapsed?: boolean;
  /** Hunk index currently focused in the diff pane, or -1 when this file is not the active one. */
  selectedHunkIndex?: number;
  reviewProgress?: FileReviewProgress;
  reviewedHunks?: ReadonlySet<string>;
  theme: AppTheme;
  onSelect?: () => void;
}

const REVIEWED_DOT = "●";
const UNREVIEWED_DOT = "○";
/** Maximum hunks before we drop the per-hunk dot strip and fall back to just the count. */
const MAX_HUNKS_FOR_DOT_STRIP = 15;

/**
 * Build per-hunk dot data for a file. Returns null when there are no hunks or too many to fit
 * inline; otherwise returns one entry per hunk so the renderer can color reviewed and unreviewed
 * dots differently (the visual contrast that makes the strip glanceable).
 */
function reviewedDotData(
  file: DiffFile,
  reviewedHunks: ReadonlySet<string> | undefined,
): Array<{ char: string; reviewed: boolean }> | null {
  const total = file.metadata.hunks.length;
  if (!reviewedHunks || total === 0 || total > MAX_HUNKS_FOR_DOT_STRIP) {
    return null;
  }

  const data: Array<{ char: string; reviewed: boolean }> = [];
  for (let index = 0; index < total; index += 1) {
    const reviewed = reviewedHunks.has(diffHunkId(file.id, index));
    data.push({ char: reviewed ? REVIEWED_DOT : UNREVIEWED_DOT, reviewed });
  }
  return data;
}

/** Build the short reviewed-progress chip shown next to the file name. */
function reviewedChipText(progress: FileReviewProgress | undefined, isCollapsed: boolean) {
  if (!progress || progress.total === 0) {
    return null;
  }

  if (progress.fullyReviewed) {
    return isCollapsed ? "✓ reviewed (collapsed)" : "✓ reviewed";
  }

  if (progress.reviewed === 0) {
    return isCollapsed ? "(collapsed)" : null;
  }

  return isCollapsed
    ? `${progress.reviewed}/${progress.total} reviewed (collapsed)`
    : `${progress.reviewed}/${progress.total} reviewed`;
}

/** Render one file header row in the review stream or sticky overlay. */
export function DiffFileHeaderRow({
  file,
  headerLabelWidth,
  headerStatsWidth,
  isCollapsed = false,
  selectedHunkIndex = -1,
  reviewProgress,
  reviewedHunks,
  theme,
  onSelect,
}: DiffFileHeaderRowProps) {
  const additionsText = `+${file.stats.additions}${file.statsTruncated ? "+" : ""}`;
  const deletionsText = `-${file.stats.deletions}`;
  const { filename, stateLabel } = fileLabelParts(file);
  const reviewedChip = reviewedChipText(reviewProgress, isCollapsed);
  const dots = reviewedDotData(file, reviewedHunks);
  // Reserve space for the chip up front so the filename truncates around it instead of being
  // shoved off-screen by long progress strings on narrow terminals. The dot strip costs one extra
  // leading space plus two extra characters for the current-hunk `[` and `]` brackets when this
  // file is the active selection.
  const reviewedChipWidth = reviewedChip ? reviewedChip.length + 1 : 0;
  const showCurrentHunkMarker = Boolean(
    dots && selectedHunkIndex >= 0 && selectedHunkIndex < dots.length,
  );
  const dotStripWidth = dots ? dots.length + 1 + (showCurrentHunkMarker ? 2 : 0) : 0;
  const filenameWidth = Math.max(
    1,
    headerLabelWidth - (stateLabel?.length ?? 0) - reviewedChipWidth - dotStripWidth,
  );
  const fullyReviewed = Boolean(reviewProgress?.fullyReviewed);
  const filenameColor = fullyReviewed ? theme.muted : theme.text;
  const chipColor = fullyReviewed ? theme.fileNew : theme.muted;

  return (
    <box
      style={{
        width: "100%",
        height: 1,
        flexShrink: 0,
        flexDirection: "row",
        justifyContent: "space-between",
        paddingLeft: 1,
        paddingRight: 1,
        backgroundColor: theme.panel,
      }}
      onMouseUp={onSelect}
    >
      {/* Clicking the file header jumps the main stream selection without collapsing to a single-file view. */}
      <box style={{ flexDirection: "row" }}>
        <text fg={filenameColor}>{fitText(filename, filenameWidth)}</text>
        {stateLabel && <text fg={theme.muted}>{stateLabel}</text>}
        {dots && (
          <>
            <text fg={theme.muted}> </text>
            {dots.map((dot, index) => {
              const current = showCurrentHunkMarker && index === selectedHunkIndex;
              const dotColor = current
                ? theme.text
                : dot.reviewed
                  ? theme.fileNew
                  : theme.muted;
              return (
                <box
                  key={index}
                  style={{ height: 1, flexDirection: "row", backgroundColor: theme.panel }}
                >
                  {current ? <text fg={theme.accent}>[</text> : null}
                  <text fg={dotColor}>{dot.char}</text>
                  {current ? <text fg={theme.accent}>]</text> : null}
                </box>
              );
            })}
          </>
        )}
        {reviewedChip && <text fg={chipColor}> {reviewedChip}</text>}
      </box>
      <box
        style={{
          width: headerStatsWidth,
          height: 1,
          flexDirection: "row",
          justifyContent: "flex-end",
        }}
      >
        <text fg={theme.badgeAdded}>{additionsText}</text>
        <text fg={theme.muted}> </text>
        <text fg={theme.badgeRemoved}>{deletionsText}</text>
        <text fg={theme.muted}> </text>
      </box>
    </box>
  );
}
