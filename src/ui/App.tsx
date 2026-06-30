import {
  MouseButton,
  type MouseEvent as TuiMouseEvent,
  type ScrollBoxRenderable,
} from "@opentui/core";
import { useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AppBootstrap,
  CliInput,
  DiffFile,
  LayoutMode,
  UserNoteLineTarget,
} from "../core/types";
import { canReloadInput, computeWatchSignature } from "../core/watch";
import { findDiffFileByPath } from "../core/liveComments";
import type {
  HunkSessionBrokerClient,
  MarkReviewedResult,
  ReloadedSessionResult,
} from "../hunk-session/types";
import { MenuBar } from "./components/chrome/MenuBar";
import { StatusBar } from "./components/chrome/StatusBar";
import { DiffPane } from "./components/panes/DiffPane";
import { SidebarPane } from "./components/panes/SidebarPane";
import { PaneDivider } from "./components/panes/PaneDivider";
import {
  findMaxLineNumber,
  maxFileCodeLineWidth,
  resolveCodeViewportWidth,
} from "./diff/codeColumns";
import type { ActiveAddNoteAffordance } from "./diff/PierreDiffView";
import { useAppKeyboardShortcuts } from "./hooks/useAppKeyboardShortcuts";
import { useHunkSessionBridge } from "./hooks/useHunkSessionBridge";
import { useMenuController } from "./hooks/useMenuController";
import { useReviewController } from "./hooks/useReviewController";
import { buildAppMenus } from "./lib/appMenus";
import { fileRowId } from "./lib/ids";
import { openSelectedFileInEditor } from "./lib/openInEditor";
import { resolveResponsiveLayout } from "./lib/responsive";
import {
  applyReviewedChange,
  buildReviewProgressByFileId,
  computeFileReviewProgress,
  EMPTY_REVIEW_PROGRESS_BY_FILE_ID,
  fileHunkIds,
  fileIdFromHunkId,
  pruneIdsAbsentFromFiles,
  type FileReviewProgress,
} from "./lib/reviewProgress";
import { resizeSidebarWidth } from "./lib/sidebar";
import { availableThemes, resolveTheme, withTransparentBackground } from "./themes";

type FocusArea = "files" | "filter" | "note";
type ActiveAddNoteTarget = ActiveAddNoteAffordance & { fileId: string };
type ThemeSelectorState = {
  open: boolean;
  selectedIndex: number;
  previewThemeId: string | null;
};

const FAST_CODE_HORIZONTAL_SCROLL_COLUMNS = 8;
// Stable empty reference used to mask collapsedFiles when review mode is off. Co-located with
// the other module-level sentinels in case more arrive. `reviewedHunks` is masked by passing
// `undefined` instead of an empty Set so the file header's dot-strip predicate can tell "review
// tracking off" apart from "0 hunks reviewed". The empty progress map is re-exported from
// `reviewProgress.ts` so SidebarPane / DiffPane / App.tsx all share one identity.
const EMPTY_COLLAPSED_FILES: ReadonlySet<string> = new Set();

const LazyAgentSkillDialog = lazy(async () => ({
  default: (await import("./components/chrome/AgentSkillDialog")).AgentSkillDialog,
}));
const LazyHelpDialog = lazy(async () => ({
  default: (await import("./components/chrome/HelpDialog")).HelpDialog,
}));
const LazyMenuDropdown = lazy(async () => ({
  default: (await import("./components/chrome/MenuDropdown")).MenuDropdown,
}));
const LazyThemeSelectorDialog = lazy(async () => ({
  default: (await import("./components/chrome/ThemeSelectorDialog")).ThemeSelectorDialog,
}));

/** Clamp a value into an inclusive range. */
function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** Preserve the active app view settings when rebuilding the current input. */
function withCurrentViewOptions(
  input: CliInput,
  view: {
    layoutMode: LayoutMode;
    themeId: string;
    showAgentNotes: boolean;
    showHunkHeaders: boolean;
    showLineNumbers: boolean;
    showMenuBar: boolean;
    wrapLines: boolean;
  },
): CliInput {
  return {
    ...input,
    options: {
      ...input.options,
      mode: view.layoutMode,
      theme: view.themeId,
      agentNotes: view.showAgentNotes,
      hunkHeaders: view.showHunkHeaders,
      lineNumbers: view.showLineNumbers,
      menuBar: view.showMenuBar,
      wrapLines: view.wrapLines,
    },
  };
}

/** Orchestrate global app state, layout, navigation, and pane coordination. */
export function App({
  bootstrap,
  hostClient,
  noticeText,
  onQuit = () => process.exit(0),
  onReloadSession,
}: {
  bootstrap: AppBootstrap;
  hostClient?: HunkSessionBrokerClient;
  noticeText?: string | null;
  onQuit?: () => void;
  onReloadSession: (
    nextInput: CliInput,
    options?: { resetApp?: boolean; sourcePath?: string },
  ) => Promise<ReloadedSessionResult>;
}) {
  const SIDEBAR_MIN_WIDTH = 22;
  const DIFF_MIN_WIDTH = 48;
  const BODY_PADDING = 2;
  const DIVIDER_WIDTH = 1;
  const DIVIDER_HIT_WIDTH = 5;

  const pagerMode = Boolean(bootstrap.input.options.pager);
  const renderer = useRenderer();
  const terminal = useTerminalDimensions();
  const sidebarScrollRef = useRef<ScrollBoxRenderable | null>(null);
  const diffScrollRef = useRef<ScrollBoxRenderable | null>(null);
  const wrapToggleScrollTopRef = useRef<number | null>(null);
  const layoutToggleScrollTopRef = useRef<number | null>(null);
  const cancelCopySelectionRef = useRef<(() => void) | null>(null);
  const [layoutToggleRequestId, setLayoutToggleRequestId] = useState(0);
  const [transientNoticeText, setTransientNoticeText] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(bootstrap.initialMode);
  const [themeId, setThemeId] = useState(
    () =>
      resolveTheme(
        bootstrap.initialTheme,
        bootstrap.initialThemeMode ?? renderer.themeMode,
        bootstrap.customTheme,
      ).id,
  );
  // Soft reloads replace bootstrap without re-running startup terminal theme detection.
  const [detectedThemeMode] = useState(() => bootstrap.initialThemeMode);
  const [showAgentNotes, setShowAgentNotes] = useState(bootstrap.initialShowAgentNotes ?? false);
  const [showLineNumbers, setShowLineNumbers] = useState(bootstrap.initialShowLineNumbers ?? true);
  const [wrapLines, setWrapLines] = useState(bootstrap.initialWrapLines ?? false);
  const [copyDecorations, setCopyDecorations] = useState(bootstrap.initialCopyDecorations ?? false);
  const [codeHorizontalOffset, setCodeHorizontalOffset] = useState(0);
  const [showHunkHeaders, setShowHunkHeaders] = useState(bootstrap.initialShowHunkHeaders ?? true);
  const [showMenuBar, setShowMenuBar] = useState(bootstrap.initialShowMenuBar ?? true);
  const [themeSelectorState, setThemeSelectorState] = useState<ThemeSelectorState>({
    open: false,
    selectedIndex: 0,
    previewThemeId: null,
  });
  const [sidebarVisible, setSidebarVisible] = useState(() => !pagerMode);
  const [forceSidebarOpen, setForceSidebarOpen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showAgentSkill, setShowAgentSkill] = useState(false);
  const [focusArea, setFocusArea] = useState<FocusArea>("files");
  const [activeAddNoteTarget, setActiveAddNoteTarget] = useState<ActiveAddNoteTarget | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(34);
  const [resizeDragOriginX, setResizeDragOriginX] = useState<number | null>(null);
  const [resizeStartWidth, setResizeStartWidth] = useState<number | null>(null);
  const [sessionNoticeText, setSessionNoticeText] = useState<string | null>(null);
  const sessionNoticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Session-only review-tracking state. `reviewedHunks` keys hunks by `diffHunkId(fileId, hunkIndex)`;
  // a file is "fully reviewed" iff every hunk id is present. `collapsedFiles` keys by file id and is
  // independent — collapse can be toggled on un-reviewed files via the `c` shortcut, and marking a
  // file reviewed auto-collapses it. Soft reloads of the same diff prune stale ids below.
  const [reviewedHunks, setReviewedHunks] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(() => new Set());
  // Review mode is OFF by default — the review-tracking UI is opt-in so users who just want to
  // read a diff see no decorations. When OFF: chips, dot strips, hunk-strip rows, and collapsed
  // placeholders are hidden, and v/V/Shift-C surface a hint instead of mutating state. The
  // backing state is preserved across mode toggles so a session can flip in and out without
  // losing progress.
  const [reviewMode, setReviewMode] = useState(false);
  // Mirror reviewedHunks so daemon-driven mutations can compute and return accurate response
  // payloads without depending on closure timing — `setReviewed` runs synchronously from the
  // bridge handler and may be invoked twice in one microtask before React commits, which would
  // otherwise let the second call observe a stale reviewedHunks closure.
  const reviewedHunksRef = useRef(reviewedHunks);
  reviewedHunksRef.current = reviewedHunks;
  // Same pattern for collapsedFiles — read synchronously inside toggle handlers so post-state
  // status messages reflect what actually changed without scheduling work in a setState updater.
  const collapsedFilesRef = useRef(collapsedFiles);
  collapsedFilesRef.current = collapsedFiles;

  const themeOptions = useMemo(
    () => availableThemes(bootstrap.customTheme),
    [bootstrap.customTheme],
  );
  const effectiveThemeId = themeSelectorState.previewThemeId ?? themeId;
  const baseTheme = useMemo(
    () => resolveTheme(effectiveThemeId, detectedThemeMode ?? null, bootstrap.customTheme),
    [effectiveThemeId, detectedThemeMode, bootstrap.customTheme],
  );
  const activeTheme = useMemo(
    () =>
      bootstrap.input.options.transparentBackground
        ? withTransparentBackground(baseTheme)
        : baseTheme,
    [baseTheme, bootstrap.input.options.transparentBackground],
  );

  const themeSelectorItems = useMemo(
    () =>
      themeOptions.map((theme) => ({
        id: theme.id,
        label: theme.label,
        description: theme.id === activeTheme.id ? "active" : "",
        active: theme.id === activeTheme.id,
      })),
    [activeTheme.id, themeOptions],
  );
  const review = useReviewController({ files: bootstrap.changeset.files });
  const filteredFiles = review.visibleFiles;
  const selectedFile = review.selectedFile;
  const selectedHunkIndex = review.selectedHunkIndex;
  const moveToAnnotatedFile = review.moveToAnnotatedFile;
  const moveToAnnotatedHunk = review.moveToAnnotatedHunk;
  const moveToFile = review.moveToFile;

  /** Briefly surface a status-bar message; replaces any prior pending notice. */
  const showSessionNotice = useCallback((message: string) => {
    setSessionNoticeText(message);
    if (sessionNoticeTimeoutRef.current) {
      clearTimeout(sessionNoticeTimeoutRef.current);
    }

    sessionNoticeTimeoutRef.current = setTimeout(() => {
      setSessionNoticeText((current) => (current === message ? null : current));
      sessionNoticeTimeoutRef.current = null;
    }, 4000);
  }, []);

  // Prune review-tracking state when the underlying file list changes (soft reload, filter, etc.).
  // Hunk indices are unstable across reloads, so dropping stale entries is safer than guessing.
  useEffect(() => {
    setReviewedHunks((current) => {
      const pruned = pruneIdsAbsentFromFiles(current, bootstrap.changeset.files, fileIdFromHunkId);
      return pruned ?? current;
    });
    setCollapsedFiles((current) => {
      const pruned = pruneIdsAbsentFromFiles(current, bootstrap.changeset.files);
      return pruned ?? current;
    });
  }, [bootstrap.changeset.files]);

  // Pass the previous map back into the builder so unchanged per-file progress entries keep their
  // object identity — DiffSection's React.memo comparator relies on it to skip re-rendering files
  // whose progress did not actually change when a single hunk toggles.
  const previousReviewProgressRef = useRef<Record<string, FileReviewProgress>>({});
  const reviewProgressByFileId = useMemo(() => {
    const next = buildReviewProgressByFileId(
      filteredFiles,
      reviewedHunks,
      previousReviewProgressRef.current,
    );
    previousReviewProgressRef.current = next;
    return next;
  }, [filteredFiles, reviewedHunks]);

  // Mask review-tracking state when review mode is off so downstream renderers receive a pristine
  // view — no chips, no dots, no collapse placeholders. Pass `undefined` rather than empty
  // sentinels here: the file-header dot strip happily renders all-unreviewed dots for any
  // truthy-but-empty Set, so absence has to be conveyed via undefined. The underlying state is
  // kept intact so a later toggle restores it.
  const effectiveReviewedHunks = reviewMode ? reviewedHunks : undefined;
  const effectiveCollapsedFiles = reviewMode ? collapsedFiles : EMPTY_COLLAPSED_FILES;
  const effectiveReviewProgressByFileId = reviewMode
    ? reviewProgressByFileId
    : EMPTY_REVIEW_PROGRESS_BY_FILE_ID;
  const sidebarEntries = useMemo(() => {
    if (reviewMode) {
      return review.sidebarEntries;
    }
    // Hunk-strip entries only make sense alongside the review UI. Filter them out so the sidebar
    // collapses back to one row per file when review mode is off.
    return review.sidebarEntries.filter((entry) => entry.kind !== "hunk-strip");
  }, [review.sidebarEntries, reviewMode]);

  /** Toggle the review-tracking UI on or off; underlying state survives. */
  const toggleReviewMode = useCallback(() => {
    setReviewMode((current) => {
      const next = !current;
      showSessionNotice(next ? "Review mode enabled" : "Review mode disabled");
      return next;
    });
  }, [showSessionNotice]);

  /**
   * Apply one reviewed-state mutation against the latest committed state.
   *
   * Updates both reviewedHunksRef (synchronously, for the response payload) and the reviewedHunks
   * state, then derives the collapse-coupling side effect from the same `change` snapshot so all
   * three call paths — hunk toggle, file toggle, agent CLI — share one rule for when a file
   * collapses or expands across the fully-reviewed boundary.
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

      if (change.fullyReviewedTransitioned) {
        // The file just crossed the fully-reviewed boundary in some direction — collapse on the
        // way up, expand on the way down. This keeps the diff pane and sidebar in agreement when
        // any single hunk toggles a previously fully-reviewed file out of "done."
        setCollapsedFiles((current) => {
          if (change.fullyReviewed) {
            if (current.has(file.id)) {
              return current;
            }
            const next = new Set(current);
            next.add(file.id);
            return next;
          }
          if (!current.has(file.id)) {
            return current;
          }
          const next = new Set(current);
          next.delete(file.id);
          return next;
        });
      }

      return change;
    },
    [],
  );

  /**
   * Anchor the viewport to a file's header after the file's height changes (collapse or expand).
   * Without this, collapsing the currently-viewed file shrinks its section while the absolute
   * scrollTop stays the same, leaving the viewport stranded inside whatever file now sits at the
   * old scroll offset. selectFile with alignFileHeaderTop bumps the topAlign request id that
   * DiffPane watches; the auto-uncollapse useLayoutEffect ignores it because the file id is
   * unchanged, so explicit collapses survive the scroll restoration.
   *
   * Preserves the caller's current hunk position. Passing `0` here would silently snap the user
   * back to hunk 0 on every collapse transition — a real loss when the user just marked hunk 5
   * reviewed and the file auto-collapsed.
   */
  const anchorViewportToFile = useCallback(
    (fileId: string, hunkIndex: number) => {
      review.selectFile(fileId, hunkIndex, { alignFileHeaderTop: true });
    },
    [review.selectFile],
  );

  /**
   * Precondition shared by every keyboard review-tracking action: review mode must be enabled
   * and a file must be selected. Returns the selected DiffFile when allowed to proceed, or
   * `null` after surfacing the relevant notice. Co-locating the disabled-notice copy and the
   * gate logic here keeps the three toggle handlers from drifting in either the text or the
   * order of checks.
   */
  const requireReviewModeAndFile = useCallback((): DiffFile | null => {
    if (!reviewMode) {
      showSessionNotice("Review mode is off. Press Shift-R to enable.");
      return null;
    }
    if (!selectedFile) {
      showSessionNotice("No file selected.");
      return null;
    }
    return selectedFile;
  }, [reviewMode, selectedFile, showSessionNotice]);

  /** Toggle reviewed state for the currently selected hunk. */
  const toggleSelectedHunkReviewed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }
    if (!file.metadata.hunks[selectedHunkIndex]) {
      // Common path here: the selected file is a pure rename, mode change, or otherwise has zero
      // hunks — `v` has nothing to toggle. Surface the silent failure so users don't think the
      // key is broken; the file can still be marked whole-file-reviewed via `V`.
      showSessionNotice(
        `${file.path} has no hunks to mark. Use V to mark the file reviewed.`,
      );
      return;
    }

    const totalHunks = file.metadata.hunks.length;
    const reviewedBefore = computeFileReviewProgress(file, reviewedHunksRef.current).reviewed;
    const change = mutateReviewedState(file, {
      mode: "toggle",
      hunkIndices: [selectedHunkIndex],
    });
    const wasMarked = change.reviewedHunkCount > reviewedBefore;
    showSessionNotice(
      `${wasMarked ? "Marked" : "Unmarked"} hunk ${selectedHunkIndex + 1} of ${file.path} (${change.reviewedHunkCount}/${totalHunks} reviewed)`,
    );
    // When this flip crosses the fully-reviewed boundary, the section's height just changed
    // (collapsed/expanded). Anchor the viewport to the file's header so the user stays oriented
    // on the file they were just acting on instead of being stranded mid-document.
    if (change.fullyReviewedTransitioned) {
      anchorViewportToFile(file.id, selectedHunkIndex);
    }
  }, [anchorViewportToFile, mutateReviewedState, requireReviewModeAndFile, selectedHunkIndex, showSessionNotice]);

  /** Toggle reviewed state for the currently selected file (every hunk). */
  const toggleSelectedFileReviewed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }

    // Decide direction against the freshest committed state via the ref mirror, not the closure
    // value, so concurrent toggles (rapid keypresses, or an agent mutation between renders)
    // observe the latest world.
    const currentReviewed = reviewedHunksRef.current;
    const allHunkIds = fileHunkIds(file);
    const previouslyFullyReviewed =
      allHunkIds.length > 0 && allHunkIds.every((id) => currentReviewed.has(id));
    const targetReviewed = !previouslyFullyReviewed;

    mutateReviewedState(file, { mode: "set", reviewed: targetReviewed });
    showSessionNotice(
      targetReviewed
        ? `Marked ${file.path} reviewed (${allHunkIds.length}/${allHunkIds.length})`
        : `Unmarked ${file.path} (0/${allHunkIds.length} reviewed)`,
    );
    // V always changes the file's collapse state (marks → collapsed; unmarks → expanded), so
    // always anchor back to the file's header for stable navigation. Preserve the current hunk
    // position so the user doesn't snap to hunk 0 after marking the whole file.
    if (allHunkIds.length > 0) {
      anchorViewportToFile(file.id, selectedHunkIndex);
    }
  }, [anchorViewportToFile, mutateReviewedState, requireReviewModeAndFile, selectedHunkIndex, showSessionNotice]);

  /** Apply a daemon-driven reviewed-state change against the live changeset. */
  const setReviewedFromAgent = useCallback(
    (input: {
      filePath: string;
      hunkIndex?: number;
      reviewed: boolean;
    }): MarkReviewedResult => {
      const file = findDiffFileByPath(bootstrap.changeset.files, input.filePath);
      if (!file) {
        throw new Error(`No diff file matches ${input.filePath}.`);
      }

      // Resolve the affected hunk indices. Out-of-range hunk numbers fail loudly so callers can
      // recover rather than silently no-op.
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

      // Mirror the keyboard path: when an agent mutation crosses the fully-reviewed boundary on
      // the currently-viewed file, the section's height just changed and the viewport will be
      // stranded inside whatever file slid under the old scrollTop. Anchor only when the change
      // is to the active file — agent ops on a non-active file are background work.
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
    [anchorViewportToFile, bootstrap.changeset.files, mutateReviewedState, selectedFile?.id, selectedHunkIndex],
  );

  /** Toggle collapse state for the currently selected file, independent of review state. */
  const toggleSelectedFileCollapsed = useCallback(() => {
    const file = requireReviewModeAndFile();
    if (!file) {
      return;
    }
    const fileId = file.id;
    const wasCollapsed = collapsedFilesRef.current.has(fileId);
    const next = new Set(collapsedFilesRef.current);
    if (wasCollapsed) {
      next.delete(fileId);
    } else {
      next.add(fileId);
    }
    collapsedFilesRef.current = next;
    setCollapsedFiles(next);
    showSessionNotice(wasCollapsed ? `Expanded ${file.path}` : `Collapsed ${file.path}`);
    // Anchor the viewport to the file we just toggled — otherwise the section's height change
    // strands the user inside whatever file moves under the old scroll position. Preserve the
    // hunk position so collapse-then-expand doesn't snap the user away from where they were.
    anchorViewportToFile(fileId, selectedHunkIndex);
  }, [anchorViewportToFile, requireReviewModeAndFile, selectedHunkIndex, showSessionNotice]);

  // Auto-uncollapse only when focus crosses INTO a previously-collapsed file via *explicit*
  // navigation (`[`/`]`/`,`/sidebar click/agent). Three things must agree:
  //   1) the selected file id actually changed (within-file navigation leaves collapse intact),
  //   2) either `selectedHunkRevealRequestId` or `selectedFileTopAlignRequestId` bumped (this is
  //      what distinguishes a real navigation request from passive viewport-driven selection
  //      sync, which uses `preserveViewport: true` and does NOT bump either),
  //   3) the new file is actually collapsed — otherwise we no-op so other listeners aren't
  //      perturbed.
  // The effect also bails entirely when review mode is off so the underlying `collapsedFiles`
  // state is preserved verbatim across mode toggles — review mode is documented as "just a UI
  // switch" and would not behave like one if navigation silently mutated tracking state behind
  // the mask. `useLayoutEffect` commits the uncollapse before paint, so cross-file navigation
  // never shows a placeholder flash.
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

    if (!reviewMode || !currentId || currentId === previousId) {
      return;
    }
    const explicitlyNavigated =
      currentReveal !== previousReveal || currentTopAlign !== previousTopAlign;
    if (!explicitlyNavigated) {
      return;
    }
    setCollapsedFiles((current) => {
      if (!current.has(currentId)) {
        return current;
      }
      const next = new Set(current);
      next.delete(currentId);
      return next;
    });
  }, [
    reviewMode,
    selectedFile?.id,
    review.selectedHunkRevealRequestId,
    review.selectedFileTopAlignRequestId,
  ]);

  const jumpToFile = useCallback(
    (fileId: string, nextHunkIndex = 0, options?: { alignFileHeaderTop?: boolean }) => {
      review.selectFile(fileId, nextHunkIndex, {
        alignFileHeaderTop: options?.alignFileHeaderTop,
      });
    },
    [review.selectFile],
  );

  const openAgentNotes = useCallback(() => {
    setShowAgentNotes(true);
  }, []);

  useEffect(() => {
    return () => {
      if (sessionNoticeTimeoutRef.current) {
        clearTimeout(sessionNoticeTimeoutRef.current);
      }
    };
  }, []);

  useHunkSessionBridge({
    addLiveComment: review.addLiveComment,
    addLiveCommentBatch: review.addLiveCommentBatch,
    clearLiveComments: review.clearLiveComments,
    hostClient,
    liveCommentCount: review.liveCommentCount,
    liveCommentSummaries: review.liveCommentSummaries,
    navigateToLocation: review.navigateToLocation,
    openAgentNotes,
    reloadSession: onReloadSession,
    removeLiveComment: review.removeLiveComment,
    reviewNoteCount: review.reviewNoteCount,
    reviewNoteSummaries: review.reviewNoteSummaries,
    selectedFile,
    selectedHunk: review.selectedHunk,
    selectedHunkIndex,
    setReviewed: setReviewedFromAgent,
    showAgentNotes,
  });

  const bodyPadding = pagerMode ? 0 : BODY_PADDING;
  const bodyWidth = Math.max(0, terminal.width - bodyPadding);
  const responsiveLayout = resolveResponsiveLayout(layoutMode, terminal.width);
  const canForceShowSidebar = bodyWidth >= SIDEBAR_MIN_WIDTH + DIVIDER_WIDTH + DIFF_MIN_WIDTH;
  const renderSidebar =
    sidebarVisible && (responsiveLayout.showSidebar || (forceSidebarOpen && canForceShowSidebar));
  const centerWidth = bodyWidth;
  const resolvedLayout = responsiveLayout.layout;
  const availableCenterWidth = renderSidebar
    ? Math.max(0, centerWidth - DIVIDER_WIDTH)
    : Math.max(0, centerWidth);
  const maxSidebarWidth = renderSidebar
    ? Math.max(SIDEBAR_MIN_WIDTH, availableCenterWidth - DIFF_MIN_WIDTH)
    : SIDEBAR_MIN_WIDTH;
  const clampedSidebarWidth = renderSidebar
    ? clamp(sidebarWidth, SIDEBAR_MIN_WIDTH, maxSidebarWidth)
    : 0;
  const diffPaneWidth = renderSidebar
    ? Math.max(DIFF_MIN_WIDTH, availableCenterWidth - clampedSidebarWidth)
    : Math.max(0, availableCenterWidth);
  const diffContentWidth = Math.max(12, diffPaneWidth - 2);
  const maxVisibleLineNumber = useMemo(
    () =>
      filteredFiles.reduce(
        (maxLineNumber, file) => Math.max(maxLineNumber, findMaxLineNumber(file)),
        1,
      ),
    [filteredFiles],
  );
  const maxLineNumberDigits = String(maxVisibleLineNumber).length;
  const codeViewportWidth = useMemo(
    () =>
      resolveCodeViewportWidth(
        resolvedLayout,
        diffContentWidth,
        maxLineNumberDigits,
        showLineNumbers,
      ),
    [diffContentWidth, maxLineNumberDigits, resolvedLayout, showLineNumbers],
  );
  const isResizingSidebar = resizeDragOriginX !== null && resizeStartWidth !== null;
  const dividerHitLeft = Math.max(
    1,
    1 + clampedSidebarWidth - Math.floor((DIVIDER_HIT_WIDTH - DIVIDER_WIDTH) / 2),
  );

  useEffect(() => {
    if (!renderSidebar) {
      setResizeDragOriginX(null);
      setResizeStartWidth(null);
      return;
    }

    setSidebarWidth((current) => clamp(current, SIDEBAR_MIN_WIDTH, maxSidebarWidth));
  }, [maxSidebarWidth, renderSidebar]);

  useEffect(() => {
    // Force an intermediate redraw when app geometry or row-wrapping changes so pane relayout
    // feels immediate after toggling split/stack or line wrapping.
    renderer.intermediateRender();
  }, [renderer, renderSidebar, resolvedLayout, terminal.height, terminal.width, wrapLines]);

  useEffect(() => {
    if (!selectedFile) {
      return;
    }

    sidebarScrollRef.current?.scrollChildIntoView(fileRowId(selectedFile.id));
  }, [selectedFile]);

  /** Scroll the main review pane by line steps, viewport fractions, or whole-content jumps. */
  const scrollDiff = (
    delta: number,
    unit: "step" | "viewport" | "content" | "half" = "viewport",
  ) => {
    if (unit === "half") {
      const scrollBox = diffScrollRef.current;
      if (!scrollBox) return;

      // Calculate half the viewport height
      const viewportHeight = scrollBox.viewport?.height ?? 20;
      const scrollAmount = Math.floor(viewportHeight / 2);

      // Use scrollTo with current position + delta * amount
      const currentScroll = scrollBox.scrollTop;
      scrollBox.scrollTo(currentScroll + delta * scrollAmount);
      return;
    }
    diffScrollRef.current?.scrollBy(delta, unit);
  };

  const maxCodeHorizontalOffset = useMemo(
    () =>
      Math.max(
        0,
        filteredFiles.reduce(
          (maxWidth, file) => Math.max(maxWidth, maxFileCodeLineWidth(file)),
          0,
        ) - codeViewportWidth,
      ),
    [codeViewportWidth, filteredFiles],
  );

  useEffect(() => {
    setCodeHorizontalOffset((current) => clamp(current, 0, maxCodeHorizontalOffset));
  }, [maxCodeHorizontalOffset]);

  /** Shift the visible code columns horizontally without moving gutters or headers. */
  const scrollCodeHorizontally = useCallback(
    (delta: number) => {
      if (wrapLines || delta === 0 || maxCodeHorizontalOffset <= 0) {
        return;
      }

      setCodeHorizontalOffset((current) => clamp(current + delta, 0, maxCodeHorizontalOffset));
    },
    [maxCodeHorizontalOffset, wrapLines],
  );

  /** Preserve the current review position before changing the active diff layout. */
  const selectLayoutMode = useCallback((mode: LayoutMode) => {
    layoutToggleScrollTopRef.current = diffScrollRef.current?.scrollTop ?? 0;
    setLayoutToggleRequestId((current) => current + 1);
    setLayoutMode(mode);
  }, []);

  /** Toggle the global agent note layer on or off. */
  const toggleAgentNotes = () => {
    setShowAgentNotes((current) => !current);
  };

  /** Toggle line-number gutters without changing the diff content itself. */
  const toggleLineNumbers = () => {
    setShowLineNumbers((current) => !current);
  };

  /** Toggle whether mouse selection copies review decorations or only file content. */
  const toggleCopyDecorations = () => {
    setCopyDecorations((current) => !current);
  };

  // Show a short-lived status-bar message. Used to surface clipboard-copy outcomes that would
  // otherwise be invisible to the user (OSC52 unsupported, etc.).
  // Track the timer so we can clear it on unmount and avoid React state updates after unmount.
  const transientTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showTransientNotice = useCallback((text: string, durationMs = 3000) => {
    if (transientTimerRef.current !== null) {
      clearTimeout(transientTimerRef.current);
    }
    setTransientNoticeText(text);
    transientTimerRef.current = setTimeout(() => {
      transientTimerRef.current = null;
      setTransientNoticeText((current) => (current === text ? null : current));
    }, durationMs);
  }, []);

  // Clear any pending transient-notice timer on unmount to avoid state updates after unmount.
  useEffect(() => {
    return () => {
      if (transientTimerRef.current !== null) {
        clearTimeout(transientTimerRef.current);
      }
    };
  }, []);

  /** Toggle whether diff code rows wrap instead of truncating to one terminal row. */
  const toggleLineWrap = () => {
    // Capture the pre-toggle viewport position synchronously so DiffPane can restore the same
    // top-most source row after wrapped row heights change.
    wrapToggleScrollTopRef.current = diffScrollRef.current?.scrollTop ?? 0;
    setCodeHorizontalOffset(0);
    setWrapLines((current) => !current);
  };

  /** Switch the active theme. */
  const selectTheme = useCallback(
    (nextThemeId: string) => {
      const nextTheme = themeOptions.find((theme) => theme.id === nextThemeId);
      setThemeId(nextThemeId);
      showTransientNotice(`Theme: ${nextTheme?.label ?? nextThemeId}`);
    },
    [showTransientNotice, themeOptions],
  );

  /** Open the keyboard-driven theme selector with the current theme highlighted. */
  const openThemeSelector = useCallback(() => {
    const currentIndex = themeSelectorItems.findIndex((item) => item.id === activeTheme.id);
    setThemeSelectorState({
      open: true,
      selectedIndex: Math.max(0, currentIndex),
      previewThemeId: null,
    });
  }, [activeTheme.id, themeSelectorItems]);

  const closeThemeSelector = useCallback(() => {
    // Dropping the preview id reverts all previewed colors in the same state transition.
    setThemeSelectorState((current) => ({ ...current, open: false, previewThemeId: null }));
  }, []);

  const moveThemeSelector = useCallback(
    (delta: number) => {
      setThemeSelectorState((current) => {
        if (themeSelectorItems.length === 0) {
          return { ...current, selectedIndex: 0, previewThemeId: null };
        }

        const nextIndex =
          (current.selectedIndex + delta + themeSelectorItems.length) % themeSelectorItems.length;
        const item = themeSelectorItems[nextIndex]!;
        return { ...current, selectedIndex: nextIndex, previewThemeId: item.id };
      });
    },
    [themeSelectorItems],
  );

  const pickThemeSelectorItem = useCallback(
    (index: number) => {
      const item = themeSelectorItems[index];
      if (!item) {
        return;
      }

      setThemeSelectorState((current) => ({
        ...current,
        selectedIndex: index,
        previewThemeId: item.id,
      }));
    },
    [themeSelectorItems],
  );

  const acceptThemeSelector = useCallback(() => {
    const item = themeSelectorItems[themeSelectorState.selectedIndex];
    if (!item) {
      return;
    }

    selectTheme(item.id);
    // Close without a preview id; the committed theme id now supplies the same effective theme.
    setThemeSelectorState((current) => ({ ...current, open: false, previewThemeId: null }));
  }, [selectTheme, themeSelectorState.selectedIndex, themeSelectorItems]);

  /** Toggle the sidebar, forcing it open on narrower layouts when the app can still fit both panes. */
  const toggleSidebar = () => {
    if (sidebarVisible && (responsiveLayout.showSidebar || forceSidebarOpen)) {
      setSidebarVisible(false);
      setForceSidebarOpen(false);
      return;
    }

    if (sidebarVisible && !responsiveLayout.showSidebar) {
      if (canForceShowSidebar) {
        setForceSidebarOpen(true);
      }
      return;
    }

    setSidebarVisible(true);
    setForceSidebarOpen(!responsiveLayout.showSidebar && canForceShowSidebar);
  };

  /** Toggle visibility of hunk metadata rows without changing the actual diff lines. */
  const toggleHunkHeaders = () => {
    setShowHunkHeaders((current) => !current);
  };

  /** Toggle the top menu bar while keeping F10 menu navigation available. */
  const toggleMenuBar = () => {
    setShowMenuBar((current) => !current);
  };

  const canRefreshCurrentInput = canReloadInput(bootstrap.input);
  const watchEnabled = Boolean(bootstrap.input.options.watch && canRefreshCurrentInput);

  /** Rebuild the current diff source while preserving the active app view options. */
  const refreshCurrentInput = useCallback(async () => {
    if (!canRefreshCurrentInput) {
      return;
    }

    const nextInput = withCurrentViewOptions(bootstrap.input, {
      layoutMode,
      themeId,
      showAgentNotes,
      showHunkHeaders,
      showLineNumbers,
      showMenuBar,
      wrapLines,
    });

    await onReloadSession(nextInput, {
      resetApp: false,
      sourcePath:
        bootstrap.input.kind === "vcs" ||
        bootstrap.input.kind === "show" ||
        bootstrap.input.kind === "stash-show"
          ? bootstrap.changeset.sourceLabel
          : undefined,
    });
  }, [
    bootstrap.changeset.sourceLabel,
    bootstrap.input,
    canRefreshCurrentInput,
    layoutMode,
    onReloadSession,
    showAgentNotes,
    showHunkHeaders,
    showLineNumbers,
    showMenuBar,
    themeId,
    wrapLines,
  ]);

  const triggerRefreshCurrentInput = useCallback(() => {
    void refreshCurrentInput().catch((error) => {
      console.error("Failed to reload the current diff.", error);
    });
  }, [refreshCurrentInput]);

  const triggerEditSelectedFile = useCallback(() => {
    const basePath =
      bootstrap.input.kind === "vcs" ||
      bootstrap.input.kind === "show" ||
      bootstrap.input.kind === "stash-show"
        ? bootstrap.changeset.sourceLabel
        : undefined;
    const message = openSelectedFileInEditor({
      basePath,
      file: selectedFile,
      renderer,
      selectedHunk: review.selectedHunk,
    });

    if (message) {
      showSessionNotice(message);
      return;
    }

    if (canRefreshCurrentInput) {
      triggerRefreshCurrentInput();
    }
  }, [
    bootstrap.changeset.sourceLabel,
    bootstrap.input.kind,
    canRefreshCurrentInput,
    renderer,
    review.selectedHunk,
    selectedFile,
    showSessionNotice,
    triggerRefreshCurrentInput,
  ]);

  useEffect(() => {
    if (!watchEnabled) {
      return;
    }

    let cancelled = false;
    let polling = false;
    let refreshing = false;
    let lastSignature: string;

    try {
      lastSignature = computeWatchSignature(bootstrap.input);
    } catch (error) {
      console.error("Failed to initialize watch mode.", error);
      return;
    }

    const pollForChanges = () => {
      if (cancelled || polling || refreshing) {
        return;
      }

      polling = true;

      try {
        const nextSignature = computeWatchSignature(bootstrap.input);
        if (nextSignature !== lastSignature) {
          lastSignature = nextSignature;
          refreshing = true;
          void refreshCurrentInput()
            .catch((error) => {
              console.error("Failed to auto-reload the current diff.", error);
            })
            .finally(() => {
              refreshing = false;
            });
        }
      } catch (error) {
        console.error("Failed to poll watch mode input.", error);
      } finally {
        polling = false;
      }
    };

    const interval = setInterval(pollForChanges, 250);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [bootstrap.input, refreshCurrentInput, watchEnabled]);

  /** Leave the app through the shared shutdown path. */
  const requestQuit = useCallback(() => {
    onQuit();
  }, [onQuit]);

  /** Close the modal keyboard help overlay. */
  const closeHelp = useCallback(() => {
    setShowHelp(false);
  }, []);

  /** Close the agent skill setup overlay. */
  const closeAgentSkill = useCallback(() => {
    setShowAgentSkill(false);
  }, []);

  /** Open the agent skill setup overlay. */
  const openAgentSkill = useCallback(() => {
    setShowAgentSkill(true);
  }, []);

  /** Copy the agent skill prompt through the terminal clipboard integration. */
  const copyAgentSkillPrompt = useCallback(async () => {
    const { AGENT_SKILL_PROMPT } = await import("./components/chrome/AgentSkillDialog");
    if (renderer.isOsc52Supported?.() && typeof renderer.copyToClipboardOSC52 === "function") {
      renderer.copyToClipboardOSC52(AGENT_SKILL_PROMPT);
      showTransientNotice("Copied agent skill prompt to clipboard");
      return;
    }

    showTransientNotice("Clipboard copy unsupported in this terminal (enable OSC 52)");
  }, [renderer, showTransientNotice]);

  /** Toggle the modal keyboard help overlay. */
  const toggleHelp = useCallback(() => {
    setShowHelp((current) => !current);
  }, []);

  /** Focus the file list/sidebar navigation area. */
  const focusFiles = useCallback(() => {
    setFocusArea("files");
  }, []);

  /** Focus the file filter input in the status bar. */
  const focusFilter = useCallback(() => {
    setFocusArea("filter");
  }, []);

  /** Toggle keyboard focus between the file list and the file filter. */
  const toggleFocusArea = useCallback(() => {
    setFocusArea((current) => (current === "files" ? "filter" : "files"));
  }, []);

  /** Start a user-authored inline note and move keyboard focus into it. */
  const startUserNote = useCallback(
    (fileId?: string, hunkIndex?: number, target?: UserNoteLineTarget) => {
      const hoverTarget = fileId === undefined ? activeAddNoteTarget : null;
      const draft = review.startUserNote(
        fileId ?? hoverTarget?.fileId,
        hunkIndex ?? hoverTarget?.hunkIndex,
        target ?? hoverTarget?.target,
      );
      if (draft) {
        setActiveAddNoteTarget(null);
        setFocusArea("note");
      }
    },
    [activeAddNoteTarget, review.startUserNote],
  );

  /** Mark the inline draft note textarea as the active keyboard input. */
  const focusDraftNote = useCallback(() => {
    setFocusArea("note");
  }, []);

  /** Return keyboard focus to review navigation when the draft textarea loses focus. */
  const blurDraftNote = useCallback(() => {
    setFocusArea((current) => (current === "note" ? "files" : current));
  }, []);

  /** Save the active draft note and return focus to review navigation. */
  const saveDraftNote = useCallback(() => {
    review.saveDraftNote();
    setFocusArea("files");
  }, [review.saveDraftNote]);

  /** Cancel the active draft note and return focus to review navigation. */
  const cancelDraftNote = useCallback(() => {
    review.cancelDraftNote();
    setFocusArea("files");
  }, [review.cancelDraftNote]);

  const menus = useMemo(
    () =>
      buildAppMenus({
        canRefreshCurrentInput,
        focusFilter,
        layoutMode,
        moveToAnnotatedFile,
        moveToAnnotatedHunk,
        moveToHunk: review.moveToHunk,
        refreshCurrentInput: triggerRefreshCurrentInput,
        requestQuit,
        selectLayoutMode,
        openThemeSelector,
        copyDecorations,
        showAgentNotes,
        showHelp,
        showHunkHeaders,
        showLineNumbers,
        showMenuBar,
        renderSidebar,
        reviewMode,
        toggleCopyDecorations,
        toggleAgentNotes,
        toggleFocusArea,
        toggleReviewMode,
        toggleSelectedFileCollapsed,
        toggleSelectedFileReviewed,
        toggleSelectedHunkReviewed,
        openAgentSkill,
        toggleHelp,
        toggleHunkHeaders,
        toggleLineNumbers,
        toggleMenuBar,
        toggleLineWrap,
        toggleSidebar,
        triggerEditSelectedFile,
        wrapLines,
      }),
    [
      canRefreshCurrentInput,
      copyDecorations,
      focusFilter,
      layoutMode,
      moveToAnnotatedFile,
      moveToAnnotatedHunk,
      requestQuit,
      review.moveToHunk,
      openAgentSkill,
      selectLayoutMode,
      openThemeSelector,
      triggerRefreshCurrentInput,
      toggleCopyDecorations,
      showAgentNotes,
      showHelp,
      showHunkHeaders,
      showLineNumbers,
      showMenuBar,
      renderSidebar,
      reviewMode,
      toggleAgentNotes,
      toggleFocusArea,
      toggleReviewMode,
      toggleSelectedFileCollapsed,
      toggleSelectedFileReviewed,
      toggleSelectedHunkReviewed,
      toggleHelp,
      toggleHunkHeaders,
      toggleLineNumbers,
      toggleMenuBar,
      toggleLineWrap,
      toggleSidebar,
      triggerEditSelectedFile,
      wrapLines,
    ],
  );

  const {
    activeMenuEntries,
    activeMenuId,
    activeMenuItemIndex,
    activeMenuSpec,
    activeMenuWidth,
    activateCurrentMenuItem,
    closeMenu,
    menuSpecs,
    moveMenuItem,
    openMenu,
    setActiveMenuItemIndex,
    switchMenu,
    toggleMenu,
  } = useMenuController(menus);

  useAppKeyboardShortcuts({
    activeMenuId,
    activateCurrentMenuItem,
    canRefreshCurrentInput,
    closeAgentSkill,
    closeHelp,
    closeMenu,
    acceptThemeSelector,
    cancelDraftNote,
    closeThemeSelector,
    focusArea,
    focusFilter,
    moveToAnnotatedHunk,
    moveToFile,
    moveToHunk: review.moveToHunk,
    moveMenuItem,
    moveThemeSelector,
    openMenu,
    openThemeSelector,
    pagerMode,
    requestQuit,
    scrollCodeHorizontally,
    saveDraftNote,
    scrollDiff,
    selectLayoutMode,
    showAgentSkill,
    showHelp,
    startUserNote: () => startUserNote(),
    switchMenu,
    themeSelectorOpen: themeSelectorState.open,
    toggleAgentNotes,
    toggleFocusArea,
    toggleGapForSelectedHunk: review.toggleSelectedHunkGap,
    toggleHelp,
    toggleHunkHeaders,
    toggleLineNumbers,
    toggleMenuBar,
    toggleLineWrap,
    toggleReviewMode,
    toggleSelectedFileCollapsed,
    toggleSelectedFileReviewed,
    toggleSelectedHunkReviewed,
    toggleSidebar,
    triggerEditSelectedFile,
    triggerRefreshCurrentInput,
  });

  /** Start a mouse drag resize for the optional sidebar. */
  const beginSidebarResize = (event: TuiMouseEvent) => {
    if (event.button !== MouseButton.LEFT) {
      return;
    }

    closeMenu();
    setResizeDragOriginX(event.x);
    setResizeStartWidth(clampedSidebarWidth);
    event.preventDefault();
    event.stopPropagation();
  };

  /** Update the sidebar width while a drag resize is active. */
  const updateSidebarResize = (event: TuiMouseEvent) => {
    if (!isResizingSidebar || resizeDragOriginX === null || resizeStartWidth === null) {
      return;
    }

    setSidebarWidth(
      resizeSidebarWidth(
        resizeStartWidth,
        resizeDragOriginX,
        event.x,
        SIDEBAR_MIN_WIDTH,
        maxSidebarWidth,
      ),
    );
    event.preventDefault();
    event.stopPropagation();
  };

  /** End the current sidebar resize interaction. */
  const endSidebarResize = (event?: TuiMouseEvent) => {
    if (!isResizingSidebar) {
      return;
    }

    setResizeDragOriginX(null);
    setResizeStartWidth(null);
    event?.preventDefault();
    event?.stopPropagation();
  };

  const totalAdditions = bootstrap.changeset.files.reduce(
    (sum, file) => sum + file.stats.additions,
    0,
  );
  const totalDeletions = bootstrap.changeset.files.reduce(
    (sum, file) => sum + file.stats.deletions,
    0,
  );
  const topTitle = `${bootstrap.changeset.title}  +${totalAdditions}  -${totalDeletions}`;
  const sidebarTextWidth = Math.max(8, clampedSidebarWidth - 2);
  const diffHeaderStatsWidth = Math.min(24, Math.max(16, Math.floor(diffContentWidth / 3)));
  const diffHeaderLabelWidth = Math.max(8, diffContentWidth - diffHeaderStatsWidth - 1);
  const diffSeparatorWidth = Math.max(4, diffContentWidth - 2);
  // Mirror the App layout: bodyPadding/2 left-padding, then sidebar + divider when visible. Keep
  // this in lockstep with the body container's paddingLeft and the sidebar render branch below.
  const diffPaneScreenLeft =
    bodyPadding / 2 + (renderSidebar ? clampedSidebarWidth + DIVIDER_WIDTH : 0);
  const diffPaneScreenTop = pagerMode || !showMenuBar ? 0 : 1;

  return (
    <box
      style={{
        width: "100%",
        height: "100%",
        flexDirection: "column",
        backgroundColor: activeTheme.background,
      }}
    >
      {!pagerMode && showMenuBar ? (
        <MenuBar
          activeMenuId={activeMenuId}
          menuSpecs={menuSpecs}
          terminalWidth={terminal.width}
          theme={activeTheme}
          topTitle={topTitle}
          onHoverMenu={(menuId) => {
            if (activeMenuId) {
              openMenu(menuId);
            }
          }}
          onToggleMenu={toggleMenu}
        />
      ) : null}

      <box
        style={{
          flexGrow: 1,
          flexDirection: "row",
          gap: 0,
          paddingLeft: bodyPadding / 2,
          paddingRight: bodyPadding / 2,
          paddingTop: 0,
          paddingBottom: 0,
          position: "relative",
        }}
        onMouseDrag={updateSidebarResize}
        onMouseDragEnd={(event) => {
          endSidebarResize(event);
          cancelCopySelectionRef.current?.();
        }}
        onMouseUp={(event) => {
          endSidebarResize(event);
          closeMenu();
          cancelCopySelectionRef.current?.();
        }}
      >
        {renderSidebar ? (
          <>
            <SidebarPane
              entries={sidebarEntries}
              reviewedHunks={effectiveReviewedHunks}
              reviewProgressByFileId={effectiveReviewProgressByFileId}
              scrollRef={sidebarScrollRef}
              selectedFileId={selectedFile?.id}
              selectedHunkIndex={selectedHunkIndex}
              showTopChrome={showMenuBar}
              textWidth={sidebarTextWidth}
              theme={activeTheme}
              width={clampedSidebarWidth}
              estimatedViewportRows={terminal.height}
              onSelectFile={(fileId) => {
                focusFiles();
                jumpToFile(fileId, 0, { alignFileHeaderTop: true });
              }}
              onSelectHunk={(fileId, hunkIndex) => {
                focusFiles();
                // Clicking a dot in the sidebar strip is an explicit "show me this hunk"
                // intent. The auto-uncollapse useLayoutEffect only fires when the file id
                // actually changes, so clicking a dot on the *currently selected* collapsed
                // file would bump the reveal request and then bail — leaving the placeholder
                // up and the user wondering why nothing happened. Uncollapse the target
                // directly so the click always lands on visible content.
                if (collapsedFilesRef.current.has(fileId)) {
                  const next = new Set(collapsedFilesRef.current);
                  next.delete(fileId);
                  collapsedFilesRef.current = next;
                  setCollapsedFiles(next);
                }
                review.selectHunk(fileId, hunkIndex);
              }}
            />

            <PaneDivider
              dividerHitLeft={dividerHitLeft}
              dividerHitWidth={DIVIDER_HIT_WIDTH}
              isResizing={isResizingSidebar}
              theme={activeTheme}
              onMouseDown={beginSidebarResize}
              onMouseDrag={updateSidebarResize}
              onMouseDragEnd={endSidebarResize}
              onMouseUp={endSidebarResize}
            />
          </>
        ) : null}

        <DiffPane
          cancelCopySelectionRef={cancelCopySelectionRef}
          codeHorizontalOffset={codeHorizontalOffset}
          collapsedFileIds={effectiveCollapsedFiles}
          copyDecorations={copyDecorations}
          diffContentWidth={diffContentWidth}
          expandedGapsByFileId={review.expandedGapsByFileId}
          files={filteredFiles}
          reviewedHunks={effectiveReviewedHunks}
          reviewProgressByFileId={effectiveReviewProgressByFileId}
          pagerMode={pagerMode}
          screenLeft={diffPaneScreenLeft}
          screenTop={diffPaneScreenTop}
          showTopChrome={showMenuBar && !pagerMode}
          headerLabelWidth={diffHeaderLabelWidth}
          headerStatsWidth={diffHeaderStatsWidth}
          layout={resolvedLayout}
          scrollRef={diffScrollRef}
          selectedFileId={selectedFile?.id}
          selectedHunkIndex={selectedHunkIndex}
          scrollToNote={review.scrollToNote}
          draftNote={review.draftNote}
          draftNoteFocused={focusArea === "note"}
          separatorWidth={diffSeparatorWidth}
          showAgentNotes={showAgentNotes}
          showLineNumbers={showLineNumbers}
          showHunkHeaders={showHunkHeaders}
          sourceStatusByFileId={review.sourceStatusByFileId}
          wrapLines={wrapLines}
          wrapToggleScrollTop={wrapToggleScrollTopRef.current}
          layoutToggleScrollTop={layoutToggleScrollTopRef.current}
          layoutToggleRequestId={layoutToggleRequestId}
          selectedFileTopAlignRequestId={review.selectedFileTopAlignRequestId}
          selectedHunkRevealRequestId={review.selectedHunkRevealRequestId}
          theme={activeTheme}
          width={diffPaneWidth}
          onActiveAddNoteAffordanceChange={setActiveAddNoteTarget}
          onRemoveUserNote={review.removeUserNote}
          onSaveDraftNote={saveDraftNote}
          onStartUserNoteAtHunk={startUserNote}
          onUpdateDraftNote={review.updateDraftNote}
          onBlurDraftNote={blurDraftNote}
          onCancelDraftNote={cancelDraftNote}
          onFocusDraftNote={focusDraftNote}
          onScrollCodeHorizontally={(delta) => {
            scrollCodeHorizontally(delta * FAST_CODE_HORIZONTAL_SCROLL_COLUMNS);
          }}
          onCopyFeedback={showTransientNotice}
          onSelectFile={jumpToFile}
          onToggleGap={review.toggleGap}
          onViewportCenteredHunkChange={(fileId, hunkIndex) =>
            review.selectHunk(fileId, hunkIndex, { preserveViewport: true })
          }
        />
      </box>

      {!pagerMode &&
      (focusArea === "filter" ||
        Boolean(review.filter) ||
        Boolean(sessionNoticeText ?? transientNoticeText ?? noticeText)) ? (
        <StatusBar
          filter={review.filter}
          filterFocused={focusArea === "filter"}
          noticeText={sessionNoticeText ?? transientNoticeText ?? noticeText ?? undefined}
          terminalWidth={terminal.width}
          theme={activeTheme}
          onCloseMenu={closeMenu}
          onFilterInput={review.setFilter}
          onFilterSubmit={focusFiles}
        />
      ) : null}

      {!pagerMode && activeMenuId && activeMenuSpec ? (
        <Suspense fallback={null}>
          <LazyMenuDropdown
            activeMenuId={activeMenuId}
            activeMenuEntries={activeMenuEntries}
            activeMenuItemIndex={activeMenuItemIndex}
            activeMenuSpec={activeMenuSpec}
            activeMenuWidth={activeMenuWidth}
            top={showMenuBar ? 1 : 0}
            terminalWidth={terminal.width}
            theme={baseTheme}
            onHoverItem={setActiveMenuItemIndex}
            onSelectItem={(entry) => {
              entry.action();
              closeMenu();
            }}
          />
        </Suspense>
      ) : null}

      {!pagerMode && showAgentSkill ? (
        <Suspense fallback={null}>
          <LazyAgentSkillDialog
            copySupported={renderer.isOsc52Supported?.() ?? false}
            terminalHeight={terminal.height}
            terminalWidth={terminal.width}
            theme={baseTheme}
            onClose={closeAgentSkill}
            onCopyPrompt={copyAgentSkillPrompt}
          />
        </Suspense>
      ) : null}

      {!pagerMode && showHelp ? (
        <Suspense fallback={null}>
          <LazyHelpDialog
            canRefresh={canRefreshCurrentInput}
            terminalHeight={terminal.height}
            terminalWidth={terminal.width}
            theme={baseTheme}
            onClose={closeHelp}
          />
        </Suspense>
      ) : null}

      {!pagerMode && themeSelectorState.open ? (
        <Suspense fallback={null}>
          <LazyThemeSelectorDialog
            items={themeSelectorItems}
            selectedIndex={themeSelectorState.selectedIndex}
            terminalHeight={terminal.height}
            terminalWidth={terminal.width}
            theme={baseTheme}
            onClose={closeThemeSelector}
            onPickItem={pickThemeSelectorItem}
            onScroll={moveThemeSelector}
          />
        </Suspense>
      ) : null}
    </box>
  );
}
