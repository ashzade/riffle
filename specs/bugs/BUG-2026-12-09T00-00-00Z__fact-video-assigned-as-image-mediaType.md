# BUG-2026-12-09 — Fact-card video assigned as mediaType:'image'

**Status:** open · **Found by:** architect-critic pass on e11s01 (finding 11) · **Logged, not fixed** per the fix-or-log ladder (discovered defect, not caused by current work).

## Symptom

`server/contentPool.ts` (~lines 2632-2641, `backfillFactMedia`) picks an item from
the article gallery and assigns it to a fact as `mediaType: 'image'` even when the
picked `ArticleMediaItem` is `type === 'video'`. The card then renders a video URL
through the image path — broken visual, and the video escapes any video gating.

## Context

Surfaced while planning e11s01 (hard duration cap): the R1 work makes video-in-
gallery a first-class concern (`ArticleMediaItem.durationSec`,
`galleryFromArticleMedia` filtering), which makes this mismatch more visible.

## Suggested fix (for a later quick-fix or fix-bug cycle)

Set `mediaType` from `item.type === 'video' ? 'video' : 'image'`, or exclude
video items from the `backfillFactMedia` pick entirely. Failing test first:
backfill a fact whose gallery's top item is a video; assert the fact's mediaType
is not `'image'`.
