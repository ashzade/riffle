/**
 * Shared Wikimedia API constants (docs/media-improvements.md Phase 2/3/6).
 * One user agent for every Wikimedia-family endpoint so the pool of sources
 * presents a single, honest identity to their rate limiters.
 */
export const WIKIMEDIA_USER_AGENT =
  'Riffle/1.0 (Educational Public Domain Archive Viewer; https://wikipedia.org; mailto:contact@riffle.local)';
