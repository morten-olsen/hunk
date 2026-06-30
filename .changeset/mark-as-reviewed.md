---
"hunkdiff": minor
---

Add opt-in review mode for tracking which hunks have been reviewed. Press `Shift-R` to toggle review mode (also under Navigate → Review mode); the default diff view stays clean. With review mode on: `v` marks the current hunk reviewed, `V` marks the whole file (auto-collapses it), and `Shift-C` collapses or expands a file independently. Each file header gets a per-hunk dot strip (`●●○●○○○`) with the current hunk in `[ ]` brackets and a `n/N reviewed` chip; the sidebar mirrors the strip below each multi-hunk file and dims fully-reviewed entries. Fully-reviewed files collapse to a single `▸ reviewed — Shift-C to expand` placeholder. Agents can drive the same state via `hunk session mark-reviewed --file <path> [--hunk <n>]` and `hunk session unmark-reviewed`; see `skills/hunk-review/SKILL.md` for the workflow. Reviewed state is session-only and is preserved across review-mode toggles.
