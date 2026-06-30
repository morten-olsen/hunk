import type { ScrollBoxRenderable } from "@opentui/core";
import { useEffect, useMemo, useState, type RefObject } from "react";
import { sidebarEntryStatsWidth, type SidebarEntry } from "../../lib/files";
import { EMPTY_REVIEW_PROGRESS_BY_FILE_ID, type FileReviewProgress } from "../../lib/reviewProgress";
import { buildSidebarRenderWindow } from "../../lib/sidebarRenderWindow";
import type { AppTheme } from "../../themes";
import { FileGroupHeader, FileListItem } from "./FileListItem";
import { HunkStripRow } from "./HunkStripRow";

/**
 * Compute the vertical row count occupied by a sidebar entry. File rows are 1 row tall by
 * default but gain a second row when review tracking is active (we have a non-empty
 * `reviewedHunks` Set) and the file has more than one hunk — that's where the per-hunk strip
 * goes. Co-locating this with the renderer guarantees the windowing math and the visual layout
 * always agree, so a virtualisation pass can never split a file row from its hunk strip.
 */
function entryRowCount(entry: SidebarEntry, reviewModeOn: boolean): number {
  if (entry.kind === "file" && reviewModeOn && entry.hunkCount > 1) {
    return 2;
  }
  return 1;
}

/** Render the file navigation sidebar. */
export function SidebarPane({
  entries,
  reviewedHunks,
  reviewProgressByFileId = EMPTY_REVIEW_PROGRESS_BY_FILE_ID,
  scrollRef,
  selectedFileId,
  selectedHunkIndex,
  showTopChrome = true,
  textWidth,
  theme,
  width,
  estimatedViewportRows = 32,
  onSelectFile,
  onSelectHunk,
}: {
  entries: SidebarEntry[];
  /** When undefined, review tracking is off and hunk strips are not rendered. */
  reviewedHunks?: ReadonlySet<string>;
  reviewProgressByFileId?: Record<string, FileReviewProgress>;
  scrollRef: RefObject<ScrollBoxRenderable | null>;
  selectedFileId?: string;
  selectedHunkIndex?: number;
  showTopChrome?: boolean;
  textWidth: number;
  theme: AppTheme;
  width: number;
  estimatedViewportRows?: number;
  onSelectFile: (fileId: string) => void;
  onSelectHunk?: (fileId: string, hunkIndex: number) => void;
}) {
  const [scrollViewport, setScrollViewport] = useState({ top: 0, height: 0 });
  const reviewModeOn = reviewedHunks !== undefined;
  const fileEntries = useMemo(
    () => entries.filter((entry) => entry.kind === "file"),
    [entries],
  );
  const statsWidth = useMemo(
    () =>
      Math.max(
        0,
        ...fileEntries.map((entry) =>
          sidebarEntryStatsWidth(entry, reviewProgressByFileId[entry.id]),
        ),
      ),
    [fileEntries, reviewProgressByFileId],
  );
  const entryHeights = useMemo(
    () => entries.map((entry) => entryRowCount(entry, reviewModeOn)),
    [entries, reviewModeOn],
  );
  const renderWindow = useMemo(
    () =>
      buildSidebarRenderWindow({
        entries,
        entryHeights,
        estimatedViewportRows,
        overscanRows: 4,
        scrollTop: scrollViewport.top,
        selectedFileId,
        viewportHeight: scrollViewport.height,
      }),
    [
      entries,
      entryHeights,
      estimatedViewportRows,
      scrollViewport.height,
      scrollViewport.top,
      selectedFileId,
    ],
  );

  useEffect(() => {
    const scrollBox = scrollRef.current;
    if (!scrollBox) {
      return;
    }

    let cancelled = false;
    let scheduled = false;

    const readViewport = () => {
      const nextTop = scrollBox.scrollTop ?? 0;
      const nextHeight = scrollBox.viewport.height ?? 0;
      setScrollViewport((current) =>
        current.top === nextTop && current.height === nextHeight
          ? current
          : { top: nextTop, height: nextHeight },
      );
    };

    const handleViewportChange = () => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      queueMicrotask(() => {
        if (cancelled) {
          scheduled = false;
          return;
        }

        try {
          readViewport();
        } finally {
          scheduled = false;
        }
      });
    };

    readViewport();
    scrollBox.verticalScrollBar.on("change", handleViewportChange);
    scrollBox.viewport.on("layout-changed", handleViewportChange);
    scrollBox.viewport.on("resized", handleViewportChange);

    return () => {
      cancelled = true;
      scrollBox.verticalScrollBar.off("change", handleViewportChange);
      scrollBox.viewport.off("layout-changed", handleViewportChange);
      scrollBox.viewport.off("resized", handleViewportChange);
    };
  }, [entries.length, scrollRef]);

  return (
    <box
      style={{
        width,
        border: showTopChrome ? ["top"] : [],
        borderColor: theme.border,
        backgroundColor: theme.panel,
        paddingX: 0,
        flexDirection: "column",
        ...(showTopChrome ? { paddingY: 1 } : { paddingTop: 0, paddingBottom: 1 }),
      }}
    >
      <scrollbox
        ref={scrollRef}
        width="100%"
        height="100%"
        focused={false}
        scrollY={true}
        viewportCulling={true}
        rootOptions={{ backgroundColor: theme.panel }}
        wrapperOptions={{ backgroundColor: theme.panel }}
        viewportOptions={{ backgroundColor: theme.panel }}
        contentOptions={{ backgroundColor: theme.panel }}
        verticalScrollbarOptions={{ visible: false }}
        horizontalScrollbarOptions={{ visible: false }}
      >
        <box style={{ width: "100%", flexDirection: "column" }}>
          {renderWindow.items.map((item) => {
            if (item.kind === "spacer") {
              return (
                <box
                  key={item.key}
                  style={{ width: "100%", height: item.height, backgroundColor: theme.panel }}
                />
              );
            }

            const { entry } = item;
            if (entry.kind === "group") {
              return (
                <FileGroupHeader
                  key={entry.id}
                  entry={entry}
                  textWidth={textWidth}
                  theme={theme}
                />
              );
            }

            const isSelected = entry.id === selectedFileId;
            const showHunkStrip = reviewModeOn && entry.hunkCount > 1;
            return (
              <box key={entry.id} style={{ width: "100%", flexDirection: "column" }}>
                <FileListItem
                  entry={entry}
                  reviewBadge={reviewProgressByFileId[entry.id]}
                  selected={isSelected}
                  statsWidth={statsWidth}
                  textWidth={textWidth}
                  theme={theme}
                  onSelectFile={onSelectFile}
                />
                {showHunkStrip && reviewedHunks ? (
                  <HunkStripRow
                    fileId={entry.id}
                    hunkCount={entry.hunkCount}
                    selected={isSelected}
                    selectedHunkIndex={isSelected ? (selectedHunkIndex ?? -1) : -1}
                    reviewedHunks={reviewedHunks}
                    textWidth={textWidth}
                    theme={theme}
                    onSelectHunk={(hunkIndex) => onSelectHunk?.(entry.id, hunkIndex)}
                  />
                ) : null}
              </box>
            );
          })}
        </box>
      </scrollbox>
    </box>
  );
}
