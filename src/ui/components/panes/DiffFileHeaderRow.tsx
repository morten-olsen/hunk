import type { DiffFile } from "../../../core/types";
import { fileLabelParts } from "../../lib/files";
import type { FileReviewProgress } from "../../lib/reviewProgress";
import { fitText } from "../../lib/text";
import type { AppTheme } from "../../themes";
import { HunkDots, measureHunkDotsWidth } from "./HunkDots";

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
  // Reserve space for the chip up front so the filename truncates around it instead of being
  // shoved off-screen by long progress strings on narrow terminals. The dot strip width comes
  // straight from the shared measurement helper so what we reserve matches what is painted.
  const reviewedChipWidth = reviewedChip ? reviewedChip.length + 1 : 0;
  const hunkCount = file.metadata.hunks.length;
  const dotsWidth = measureHunkDotsWidth(hunkCount, reviewedHunks, selectedHunkIndex);
  const dotsLeadingSpace = dotsWidth > 0 ? 1 : 0;
  const filenameWidth = Math.max(
    1,
    headerLabelWidth - (stateLabel?.length ?? 0) - reviewedChipWidth - dotsWidth - dotsLeadingSpace,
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
        {dotsWidth > 0 && (
          <>
            <text fg={theme.muted}> </text>
            <HunkDots
              fileId={file.id}
              hunkCount={hunkCount}
              reviewedHunks={reviewedHunks}
              selectedHunkIndex={selectedHunkIndex}
              backgroundColor={theme.panel}
              theme={theme}
            />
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
