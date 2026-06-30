/**
 * Review-tracking state machine for the Hunk app.
 *
 * Owns the per-hunk reviewed set, per-file collapse intents, and the review-mode UI toggle. Every
 * mutation path — keyboard handlers (v / V / Shift-C / Shift-R), the agent CLI bridge, and the
 * auto-uncollapse-on-navigation effect — funnels through one place so the diff pane, sidebar,
 * and status bar can never disagree about what is reviewed and what is collapsed.
 *
 * Collapse state is *derived* from `(reviewedHunks, collapseIntents)`. The default rule —
 * "fully reviewed files are collapsed" — is implicit, and each user override carries an anchor
 * that pins it to the file's review state at the time of the override; when reviewed-ness flips,
 * the anchor stops matching and the default takes back over. That eliminates the multi-writer
 * race the imperative `collapsedFiles` Set could exhibit when agent and keyboard paths landed in
 * the same React commit.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { findDiffFileByPath } from "../../core/liveComments";
import type { DiffFile } from "../../core/types";
import type { MarkReviewedResult } from "../../hunk-session/types";
import type { SidebarEntry } from "../lib/files";
import { fileIdFromHunkId } from "../lib/ids";
import {
  applyReviewedChange,
  buildReviewProgressByFileId,
  computeFileReviewProgress,
  EMPTY_REVIEW_PROGRESS_BY_FILE_ID,
  fileHunkIds,
  pruneIdsAbsentFromFiles,
  type FileReviewProgress,
} from "../lib/reviewProgress";
import type { ReviewController } from "./useReviewController";

const EMPTY_COLLAPSED_FILES: ReadonlySet<string> = new Set();

/**
 * Per-file user override of the default "fully reviewed → collapsed" rule. The `anchor` field
 * captures the file's fully-reviewed state at the moment the override was placed; the override
 * applies only while that anchor still matches, so re-marking or un-marking the file naturally
 * retires a stale override without an explicit "clear" call from the caller.
 */
interface CollapseIntent {
  state: "collapsed" | "expanded";
  anchorFullyReviewed: boolean;
}

interface UseReviewTrackingInputs {
  files: readonly DiffFile[];
  review: ReviewController;
  showNotice: (message: string) => void;
}

export interface ReviewTracking {
  /** True when the review-tracking UI is visible. Underlying state survives toggles. */
  reviewMode: boolean;
  /** Effective reviewed-hunk set passed to renderers; `undefined` when review mode is off. */
  reviewedHunks: ReadonlySet<string> | undefined;
  /** Effective collapsed-file set passed to renderers; empty when review mode is off. */
  collapsedFiles: ReadonlySet<string>;
  /** Effective per-file progress map; empty when review mode is off. */
  reviewProgressByFileId: Record<string, FileReviewProgress>;
  /** Sidebar entries filtered to drop hunk-strips when review mode is off. */
  sidebarEntries: SidebarEntry[];

  toggleReviewMode: () => void;
  toggleSelectedHunkReviewed: () => void;
  toggleSelectedFileReviewed: () => void;
  toggleSelectedFileCollapsed: () => void;

  /** Sidebar dot click — navigate to a specific hunk, expanding the file if needed. */
  navigateToHunk: (fileId: string, hunkIndex: number) => void;

  /** Daemon bridge entry point: mark or unmark hunks via the agent CLI. */
  setReviewedFromAgent: (input: {
    filePath: string;
    hunkIndex?: number;
    reviewed: boolean;
  }) => MarkReviewedResult;
}

/** Pure derivation: compute which files are collapsed given reviewed state + user intents. */
function computeCollapsedFiles(
  files: readonly DiffFile[],
  reviewedHunks: ReadonlySet<string>,
  intents: ReadonlyMap<string, CollapseIntent>,
): ReadonlySet<string> {
  const result = new Set<string>();
  for (const file of files) {
    const fullyReviewed = computeFileReviewProgress(file, reviewedHunks).fullyReviewed;
    const intent = intents.get(file.id);
    const collapsed =
      intent && intent.anchorFullyReviewed === fullyReviewed
        ? intent.state === "collapsed"
        : fullyReviewed;
    if (collapsed) {
      result.add(file.id);
    }
  }
  return result;
}

/** Build a new intents map that replaces just one file's intent (or removes it when null). */
function withIntent(
  intents: ReadonlyMap<string, CollapseIntent>,
  fileId: string,
  next: CollapseIntent | null,
): ReadonlyMap<string, CollapseIntent> {
  const result = new Map(intents);
  if (next === null) {
    result.delete(fileId);
  } else {
    result.set(fileId, next);
  }
  return result;
}

/** Hook that owns Hunk's review-tracking state machine and exposes one orchestration surface. */
export function useReviewTracking({
  files,
  review,
  showNotice,
}: UseReviewTrackingInputs): ReviewTracking {
  const [reviewedHunks, setReviewedHunks] = useState<ReadonlySet<string>>(() => new Set());
  const [collapseIntents, setCollapseIntents] = useState<ReadonlyMap<string, CollapseIntent>>(
    () => new Map(),
  );
  const [reviewMode, setReviewMode] = useState(false);

  // Mirror reviewedHunks so the daemon bridge can compute accurate response payloads
  // synchronously — `setReviewed` may run twice in one microtask before React commits, which
  // would otherwise let the second invocation observe a stale closure copy of `reviewedHunks`.
  const reviewedHunksRef = useRef(reviewedHunks);
  reviewedHunksRef.current = reviewedHunks;

  const selectedFile = review.selectedFile;
  const selectedHunkIndex = review.selectedHunkIndex;

  // Prune review-tracking state when the underlying file list changes (soft reload, filter
  // changes that swap the file set). Hunk indices are unstable across reloads, so dropping
  // stale entries is safer than trying to remap them.
  useEffect(() => {
    setReviewedHunks((current) => {
      const pruned = pruneIdsAbsentFromFiles(current, files, fileIdFromHunkId);
      return pruned ?? current;
    });
    setCollapseIntents((current) => {
      if (current.size === 0) {
        return current;
      }
      const validIds = new Set(files.map((file) => file.id));
      let changed = false;
      const next = new Map(current);
      for (const fileId of current.keys()) {
        if (!validIds.has(fileId)) {
          next.delete(fileId);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [files]);

  const visibleFiles = review.visibleFiles;

  // Hold the previous per-file progress map across renders so unchanged entries keep their
  // object identity — DiffSection's React.memo comparator uses reference equality to skip
  // re-rendering files whose progress did not actually change after a single-hunk toggle.
  const previousReviewProgressRef = useRef<Record<string, FileReviewProgress>>({});
  const reviewProgressByFileId = useMemo(() => {
    const next = buildReviewProgressByFileId(
      visibleFiles,
      reviewedHunks,
      previousReviewProgressRef.current,
    );
    previousReviewProgressRef.current = next;
    return next;
  }, [visibleFiles, reviewedHunks]);

  const derivedCollapsedFiles = useMemo(
    () => computeCollapsedFiles(visibleFiles, reviewedHunks, collapseIntents),
    [collapseIntents, reviewedHunks, visibleFiles],
  );

  // Mask review-tracking state behind a `reviewMode` switch so users who just want to read a
  // diff see a clean view. `undefined` is the off signal for the dot strip — an empty Set is
  // truthy and would render all-unreviewed dots. Other masks use module-stable sentinels so
  // downstream memo comparators short-circuit by reference equality across mode toggles.
  const effectiveReviewedHunks = reviewMode ? reviewedHunks : undefined;
  const effectiveCollapsedFiles = reviewMode ? derivedCollapsedFiles : EMPTY_COLLAPSED_FILES;
  const effectiveReviewProgressByFileId = reviewMode
    ? reviewProgressByFileId
    : EMPTY_REVIEW_PROGRESS_BY_FILE_ID;
  // Entries pass through unchanged — SidebarPane decides whether to render hunk strips based on
  // whether `reviewedHunks` is defined (the same signal that gates the in-stream dot strip).
  const sidebarEntries = review.sidebarEntries;

  /** Briefly show the review-mode status notice and flip the persistent state. */
  const toggleReviewMode = useCallback(() => {
    setReviewMode((current) => {
      const next = !current;
      showNotice(next ? "Review mode enabled" : "Review mode disabled");
      return next;
    });
  }, [showNotice]);

  /**
   * Anchor the viewport to a file's header after a section's height changes (collapse or
   * expand). Without this, collapsing the currently-viewed file shrinks its section while the
   * absolute scrollTop stays the same, leaving the viewport stranded inside whatever file slid
   * under the old scroll offset. Preserves the caller's current hunk position.
   */
  const anchorViewportToFile = useCallback(
    (fileId: string, hunkIndex: number) => {
      review.selectFile(fileId, hunkIndex, { alignFileHeaderTop: true });
    },
    [review.selectFile],
  );

  /**
   * Shared precondition for keyboard review-tracking actions: review mode must be enabled and a
   * file must be selected. Returns the selected DiffFile when allowed to proceed, or `null`
   * after surfacing the relevant notice. Centralizes the disabled-notice copy and the order of
   * checks so the three toggle handlers cannot drift.
   */
  const requireReviewModeAndFile = useCallback((): DiffFile | null => {
    if (!reviewMode) {
      showNotice("Review mode is off. Press Shift-R to enable.");
      return null;
    }
    if (!selectedFile) {
      showNotice("No file selected.");
      return null;
    }
    return selectedFile;
  }, [reviewMode, selectedFile, showNotice]);

  /**
   * Apply a reviewed-state mutation against the latest committed set. Updates the ref mirror
   * synchronously (for the agent response payload) and returns the change snapshot so the
   * caller can derive notices and anchor decisions from the same atomic delta.
   */
  const mutateReviewedState = useCallback(
    (
      file: DiffFile,
      options: {
        mode: "toggle" | "set";
        reviewed?: boolean;
        hunkIndices?: number[];
      },
    ) => {
      const change = applyReviewedChange(reviewedHunksRef.current, file, options);
      reviewedHunksRef.current = change.nextReviewedHunks;
      setReviewedHunks(change.nextReviewedHunks);
      return change;
    },
    [],
  );

  /** Toggle reviewed state for the currently selected hunk. */
  const toggleSelectedHunkReviewed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }
    if (!file.metadata.hunks[selectedHunkIndex]) {
      // The selected file is a pure rename, mode change, or otherwise has zero hunks — `v` has
      // nothing to toggle. Surface the silent failure so users don't think the key is broken.
      showNotice(`${file.path} has no hunks to mark. Use V to mark the file reviewed.`);
      return;
    }

    const totalHunks = file.metadata.hunks.length;
    const reviewedBefore = computeFileReviewProgress(file, reviewedHunksRef.current).reviewed;
    const change = mutateReviewedState(file, {
      mode: "toggle",
      hunkIndices: [selectedHunkIndex],
    });
    const wasMarked = change.reviewedHunkCount > reviewedBefore;
    showNotice(
      `${wasMarked ? "Marked" : "Unmarked"} hunk ${selectedHunkIndex + 1} of ${file.path} (${change.reviewedHunkCount}/${totalHunks} reviewed)`,
    );
    // When this flip crosses the fully-reviewed boundary, any stale intent on this file is
    // implicitly retired (the anchor no longer matches) and the section's height changes.
    // Anchor the viewport so the user stays oriented on the file they just acted on.
    if (change.fullyReviewedTransitioned) {
      anchorViewportToFile(file.id, selectedHunkIndex);
    }
  }, [
    anchorViewportToFile,
    mutateReviewedState,
    requireReviewModeAndFile,
    selectedHunkIndex,
    showNotice,
  ]);

  /** Toggle reviewed state for the currently selected file (every hunk). */
  const toggleSelectedFileReviewed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }

    // Decide direction against the freshest committed state via the ref mirror — concurrent
    // toggles must observe each other rather than re-reading a stale closure copy.
    const currentReviewed = reviewedHunksRef.current;
    const allHunkIds = fileHunkIds(file);
    const previouslyFullyReviewed =
      allHunkIds.length > 0 && allHunkIds.every((id) => currentReviewed.has(id));
    const targetReviewed = !previouslyFullyReviewed;

    mutateReviewedState(file, { mode: "set", reviewed: targetReviewed });
    // V drops any user override for this file: the default rule (collapsed iff fully reviewed)
    // is the user's intent now. Without this, an existing 'expanded' override (e.g. from a
    // prior nav into a fully-reviewed file) would keep the file expanded even after V tries
    // to re-collapse it.
    setCollapseIntents((current) => withIntent(current, file.id, null));
    showNotice(
      targetReviewed
        ? `Marked ${file.path} reviewed (${allHunkIds.length}/${allHunkIds.length})`
        : `Unmarked ${file.path} (0/${allHunkIds.length} reviewed)`,
    );
    if (allHunkIds.length > 0) {
      anchorViewportToFile(file.id, selectedHunkIndex);
    }
  }, [
    anchorViewportToFile,
    mutateReviewedState,
    requireReviewModeAndFile,
    selectedHunkIndex,
    showNotice,
  ]);

  /** Toggle collapse state for the currently selected file, independent of review state. */
  const toggleSelectedFileCollapsed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }
    const fullyReviewed = computeFileReviewProgress(file, reviewedHunksRef.current).fullyReviewed;
    const wasCollapsed = derivedCollapsedFiles.has(file.id);
    const nextIntent: CollapseIntent = {
      state: wasCollapsed ? "expanded" : "collapsed",
      anchorFullyReviewed: fullyReviewed,
    };
    setCollapseIntents((current) => withIntent(current, file.id, nextIntent));
    showNotice(wasCollapsed ? `Expanded ${file.path}` : `Collapsed ${file.path}`);
    anchorViewportToFile(file.id, selectedHunkIndex);
  }, [
    anchorViewportToFile,
    derivedCollapsedFiles,
    requireReviewModeAndFile,
    selectedHunkIndex,
    showNotice,
  ]);

  /** Sidebar dot click — navigate to a specific hunk; expand the target file if collapsed. */
  const navigateToHunk = useCallback(
    (fileId: string, hunkIndex: number) => {
      // Clicking a dot is an explicit "show me this hunk" intent. The auto-uncollapse layout
      // effect below only fires when the file id changes, so a click on the *currently
      // selected* collapsed file would bump the reveal request and silently land on the
      // placeholder. Expand the target directly by writing an explicit 'expanded' intent
      // anchored to the file's current reviewed state.
      const file = files.find((candidate) => candidate.id === fileId);
      if (file) {
        const fullyReviewed = computeFileReviewProgress(file, reviewedHunksRef.current)
          .fullyReviewed;
        setCollapseIntents((current) =>
          withIntent(current, fileId, { state: "expanded", anchorFullyReviewed: fullyReviewed }),
        );
      }
      review.selectHunk(fileId, hunkIndex);
    },
    [files, review.selectHunk],
  );

  /** Apply a daemon-driven reviewed-state change against the live changeset. */
  const setReviewedFromAgent = useCallback(
    (input: {
      filePath: string;
      hunkIndex?: number;
      reviewed: boolean;
    }): MarkReviewedResult => {
      const file = findDiffFileByPath(files, input.filePath);
      if (!file) {
        throw new Error(`No diff file matches ${input.filePath}.`);
      }

      let hunkIndices: number[] | undefined;
      if (input.hunkIndex !== undefined) {
        const total = file.metadata.hunks.length;
        if (input.hunkIndex < 0 || input.hunkIndex >= total) {
          throw new Error(
            `Hunk index ${input.hunkIndex + 1} is out of range for ${file.path} (has ${total}).`,
          );
        }
        hunkIndices = [input.hunkIndex];
      }

      const change = mutateReviewedState(file, {
        mode: "set",
        reviewed: input.reviewed,
        hunkIndices,
      });

      // File-scope agent calls clear any stale intent so the auto-collapse rule applies. Hunk-
      // scope agent calls leave the intent alone — they're targeted at a single hunk, not the
      // collapse decision.
      if (input.hunkIndex === undefined) {
        setCollapseIntents((current) => withIntent(current, file.id, null));
      }

      // Mirror the keyboard path: when an agent mutation crosses the fully-reviewed boundary on
      // the currently-viewed file, the section's height just changed. Anchor only when the
      // change is to the active file — agent ops on a non-active file are background work.
      if (change.fullyReviewedTransitioned && file.id === selectedFile?.id) {
        anchorViewportToFile(file.id, selectedHunkIndex);
      }

      return {
        fileId: file.id,
        filePath: file.path,
        reviewed: input.reviewed,
        hunkIndices: change.hunkIndices,
        fileReviewedHunkCount: change.reviewedHunkCount,
        fileHunkCount: file.metadata.hunks.length,
        fileFullyReviewed: change.fullyReviewed,
      };
    },
    [
      anchorViewportToFile,
      files,
      mutateReviewedState,
      selectedFile?.id,
      selectedHunkIndex,
    ],
  );

  // Auto-uncollapse on focus into a previously-collapsed file. Three conditions must hold:
  //   1) review mode is enabled (off mode preserves underlying state across toggles),
  //   2) the selected file id actually changed (within-file `]`/`[` leaves collapse alone),
  //   3) either selectedHunkRevealRequestId or selectedFileTopAlignRequestId bumped — that's
  //      what tells "explicit navigation" apart from passive viewport-driven selection sync,
  //      which never bumps either id.
  // `useLayoutEffect` commits the override before paint so cross-file navigation never shows a
  // placeholder flash.
  const previousSelectedFileIdRef = useRef<string | undefined>(selectedFile?.id);
  const previousRevealRequestIdRef = useRef<number>(review.selectedHunkRevealRequestId);
  const previousTopAlignRequestIdRef = useRef<number>(review.selectedFileTopAlignRequestId);
  useLayoutEffect(() => {
    const previousId = previousSelectedFileIdRef.current;
    const currentId = selectedFile?.id;
    const previousReveal = previousRevealRequestIdRef.current;
    const currentReveal = review.selectedHunkRevealRequestId;
    const previousTopAlign = previousTopAlignRequestIdRef.current;
    const currentTopAlign = review.selectedFileTopAlignRequestId;

    previousSelectedFileIdRef.current = currentId;
    previousRevealRequestIdRef.current = currentReveal;
    previousTopAlignRequestIdRef.current = currentTopAlign;

    if (!reviewMode || !currentId || currentId === previousId || !selectedFile) {
      return;
    }
    const explicitlyNavigated =
      currentReveal !== previousReveal || currentTopAlign !== previousTopAlign;
    if (!explicitlyNavigated) {
      return;
    }
    if (!derivedCollapsedFiles.has(currentId)) {
      return;
    }
    const fullyReviewed = computeFileReviewProgress(selectedFile, reviewedHunksRef.current)
      .fullyReviewed;
    setCollapseIntents((current) =>
      withIntent(current, currentId, { state: "expanded", anchorFullyReviewed: fullyReviewed }),
    );
  }, [
    derivedCollapsedFiles,
    reviewMode,
    review.selectedHunkRevealRequestId,
    review.selectedFileTopAlignRequestId,
    selectedFile,
  ]);

  return {
    reviewMode,
    reviewedHunks: effectiveReviewedHunks,
    collapsedFiles: effectiveCollapsedFiles,
    reviewProgressByFileId: effectiveReviewProgressByFileId,
    sidebarEntries,
    toggleReviewMode,
    toggleSelectedHunkReviewed,
    toggleSelectedFileReviewed,
    toggleSelectedFileCollapsed,
    navigateToHunk,
    setReviewedFromAgent,
  };
}
