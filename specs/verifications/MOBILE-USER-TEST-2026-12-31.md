# Mobile user test — 2026-12-31

Headless Chromium (CDP), 390×844 @ DPR 3, touch emulation, against
`npm run dev` on :3100 with isolated `DATA_DIR`/`LOG_DIR` and
`DECK_AUTOREIMPORT=0`. Four drive sessions (harness: `/tmp/riffle-mobile-test/drive*.mjs`,
screenshots `01–34-*.png`). Server boot: content pool 9.6 s, 590 topics serving.

## What works

- Hero → picker → feed in ~1.1–1.5 s; `DOMContentLoaded` 246 ms, `load` 422 ms (localhost).
- **Zero** JS exceptions, console errors/warnings, failed requests, or HTTP ≥400 across all sessions.
- Vertical snap-scroll and horizontal deck swipe both advance correctly (verified via
  `Input.synthesizeScrollGesture` with `xDistance`/`yDistance`, speed 1200 — the repo's
  own `scripts/dcr-inflation-measure.mjs` pattern).
- Next/Prev, Skip, bookmark toggle (`Save this topic` → `Remove from saved topics`),
  More-options menu (Share / Show less like this / Why am I seeing this?), Licensing
  details sheet all respond.
- No horizontal overflow, CLS 0, one 89 ms longtask, JS heap 32 MB.

## Performance log (first ~30 s, before real interaction)

| Metric | Measured |
|---|---|
| Requests | 111 |
| Bytes transferred | ~3.9 MB |
| Slowest: `auth/device-handshake` | 1,718 ms (and a second handshake 986 ms in session 1 — duplicated) |
| Slowest: `POST /api/feed` | 1,570 ms (second feed call 725 ms) |
| `/api/bookmarks` | 744 ms and 656 ms (fetched twice) |
| Images | 6 loaded eagerly, 960 px Wikimedia thumbs, ~170–365 KB each; 0 broken |
| Feed `scrollHeight` while idle | Grew 1,688 → 13,504 px (background prefetch) |

## Recommendations (priority order)

1. **Onboarding friction.** All five categories are pre-selected although the copy says
   "Pick a few topics." Either default to none and require a pick, or drop the "pick a few"
   wording. After **Continue**, scroll resets to the hero (top 0), forcing the user to
   re-swipe through hero + loading panel to reach the first card.
2. **First-load payload.** 111 requests / 3.9 MB before interaction is heavy for real 4G.
   Defer non-visible deck images (`loading=lazy` + smaller thumb widths), and stop the
   idle prefetch from growing the feed 8× behind the user's back.
3. **Duplicate slow calls.** `device-handshake` ran twice (both slow), `/api/bookmarks`
   twice, `/api/feed` twice. Dedupe/guard these — each costs 0.6–1.7 s.
4. **"Start scrolling" lands on a spinner.** It scrolls to the "Loading fresh stories…"
   panel (top 844) rather than the first topic; if the feed isn't ready, the user stares
   at a loader instead of content.
5. **Topic-boundary affordance.** Next on the last slide jumped to a different topic
   (Fire Emblem → "Today's topic: Cottingley Fairies") with no visible progress cue;
   Skip returned to the previous topic. Confirm this is intended and surface deck
   position / "next topic" state at boundaries.
6. **Discoverability.** "Saved topics" and "How Riffle works" are easy to miss (footer /
   intro only); tapping them in the harness matched a duplicate button from another
   mounted slide. Audit which instance is actionable from a card.
7. **Menu overlap.** The More-options sheet on the hero slide covers the
   "Start scrolling" button and the trust badges (see `15-menu.png`); anchor sheets
   above the primary CTA.
8. **Untested surfaces.** No `<video>` appeared in any session, so video playback,
   play/pause, and report flows were not exercised. Re-run when a video card is in the
   first dozen topics.

## Not app defects (harness notes)

- `Input.dispatchTouchEvent` drags do not scroll the snap container reliably in
  headless Chrome; `synthesizeScrollGesture` with `xDistance`/`yDistance` does.
  `scripts/dcr-inflation-measure.mjs` already documents this.
- Dev-only: Vite HMR port 24678 already in use on this machine; server still ran fine.
