/** Strips the stored "Content note: " prefix from a contentNote value, leaving the short sentence-case label. Unprefixed values are returned trimmed, as-is. */
export function stripContentNotePrefix(contentNote: string): string {
  return contentNote.replace(/^Content note:\s*/i, '').trim();
}
