import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * No-undo feedback (W1.4) — source-level guard.
 *
 * The behavioral contract: a thumbs-down is a personal mute with no undo
 * toast or undo button — the card is muted server-side and evicted from the
 * session feed cache. (Re-tapping the active thumb clears the vote, which
 * releases the mute; that is the existing clear behavior, not an undo
 * affordance.) This test pins the contract at the source level.
 */
describe('FeedbackButtons — no-undo contract (W1.4)', () => {
  // Strip comments so doc prose ("no undo") cannot satisfy the assertion.
  const source = fs
    .readFileSync(path.resolve(__dirname, '../components/FeedbackButtons.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  it('offers no undo affordance', () => {
    expect(source).not.toMatch(/undo/i);
  });

  it('shows no toast on voting', () => {
    expect(source).not.toMatch(/toast/i);
  });

  it('thumbs-down evicts the topic from the session feed cache (flag-gated)', () => {
    expect(source).toMatch(/evictFeedTopics/);
    expect(source).toMatch(/getFeatureFlags\(\)\.thumbsDown/);
  });

  it('records the vote to telemetry', () => {
    expect(source).toMatch(/recordFeedback/);
  });
});
