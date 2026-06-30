/** Build the stable DOM-like id used for sidebar file rows. */
export function fileRowId(fileId: string) {
  return `file-row:${fileId}`;
}

/** Build the stable id for a file section in the main review stream. */
export function diffSectionId(fileId: string) {
  return `diff-section:${fileId}`;
}

/** Build the stable id for a hunk anchor in the main review stream. */
export function diffHunkId(fileId: string, hunkIndex: number) {
  return `diff-hunk:${fileId}:${hunkIndex}`;
}

/**
 * Reverse of {@link diffHunkId}: extract the file id from a `diff-hunk:` key, or `null` when the
 * input doesn't match the expected shape. Co-located with `diffHunkId` so the encoding and
 * decoding cannot drift if the format ever changes. Callers that need to assume an id is a
 * diff-hunk id should treat `null` as "not a diff-hunk id" and route accordingly.
 */
export function fileIdFromHunkId(hunkId: string): string | null {
  const prefix = "diff-hunk:";
  if (!hunkId.startsWith(prefix)) {
    return null;
  }
  const withoutPrefix = hunkId.slice(prefix.length);
  const lastColon = withoutPrefix.lastIndexOf(":");
  // No trailing `:hunkIndex` segment → malformed; refuse to guess so callers can't silently route
  // around a future format change.
  if (lastColon < 0) {
    return null;
  }
  return withoutPrefix.slice(0, lastColon);
}

/** Build the stable id for one presentational review row in the main diff stream. */
export function reviewRowId(rowKey: string) {
  return `review-row:${rowKey}`;
}
