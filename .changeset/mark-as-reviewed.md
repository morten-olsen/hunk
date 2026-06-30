---
"hunkdiff": minor
---

Track review progress while reading a diff. Press `v` to mark the current hunk reviewed, `V` to mark the whole file (auto-collapses it), and `Shift-C` to collapse or expand a file independently. The sidebar shows per-file progress (`3/7` or `✓`) and dims fully-reviewed entries; collapsed files render as a single `▸ reviewed — Shift-C to expand` placeholder until you navigate back into them. All three actions are also reachable from the Navigate menu. Agents can drive the same state via `hunk session mark-reviewed --file <path> [--hunk <n>]` and `hunk session unmark-reviewed`; see the updated `skills/hunk-review/SKILL.md` for the workflow. Reviewed state is session-only.
