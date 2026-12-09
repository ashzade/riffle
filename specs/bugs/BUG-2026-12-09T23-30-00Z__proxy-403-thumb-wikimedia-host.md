# BUG-2026-12-09T23-30-00Z — proxy-image 403s thumb.wikimedia.org and i.ytimg.com

**Date:** 2026-12-09
**Severity:** medium
**Priority:** P2
**Scope:** `server/ssrfGuard.ts` (`MEDIA_PROXY_ALLOWED_HOSTS`), `tests/ssrfGuard.test.ts`
**Status:** fixed on fix/proxy-allowlist-thumb-ytimg — all three hosts allowlisted; RED 225cd51 → GREEN 0bd24d3; lookalike-host negative controls pinned
**Story:** fix

**Found:** 2026-12-09, e11s01 live dog-food (mobile 390x844 against `npm run
dev`). NOT caused by the media-video-policy branch — reproduced from data
that predates it.

## Symptom

`GET /api/proxy-image?url=https://thumb.wikimedia.org/...` returns
`403 Blocked: Host not allow-listed: thumb.wikimedia.org`. In the dog-food
run this was the only console-error class in the feed: 3 of 3 errors were
this URL shape. Affected cards render without their poster.

## Evidence it is pre-existing

- `server/ssrfGuard.ts` `MEDIA_PROXY_ALLOWED_HOSTS` lists
  `upload.wikimedia.org`, `commons.wikimedia.org`, `wikimedia.org` — but not
  `thumb.wikimedia.org` (Wikimedia's newer thumbnail CDN host, which the
  feed data increasingly carries).
- `data/archive-snapshot.json` (Dec 8, before this branch): **727**
  `thumb.wikimedia.org` occurrences; `data/contentPool.json` today: **764**.
- `git log server/ssrfGuard.ts` — last touched by e04s02
  (`88c1b0a`), which predates the media-video-policy work and never saw this
  host.

## Second host, same family (added post-land during e11s01 dog-food)

`GET /api/proxy-image?url=https://i.ytimg.com/vi/<id>/hqdefault.jpg` 403s
identically — `i.ytimg.com` (YouTube card posters) is also absent from
`MEDIA_PROXY_ALLOWED_HOSTS`, and `server/ssrfGuard.ts` /
`src/utils/imageProxy.ts` were not touched by the media-video-policy branch.
Effect: YouTube cards' poster slot fails to load through the proxy, which is
also visible in CI as "media-fallback on screen".

## Third host, found by the post-fix dog-food sweep

`https://api.openverse.org/v1/images/<id>/thumb/` appears as a stored fact-card
`mediaUrl` (`mediaSource: "openverse"`, 3 in pool / 5 in archive snapshot) and
403'd through the proxy in the same live run. Added to the allowlist with the
same negative controls. Deliberately NOT allowlisted: `cdnc.ucr.edu`,
`hdl.handle.net`, `creativecommons.org` etc. — those occur only in
captions/citations, never as proxied media.

## Resolution

Fixed on `fix/proxy-allowlist-thumb-ytimg`: all three hosts added to
`MEDIA_PROXY_ALLOWED_HOSTS`; pinned by `tests/ssrfGuard.test.ts`
(RED `225cd51` → GREEN `0bd24d3`), including negative controls proving
suffix-lookalike hosts (`thumb.wikimedia.org.evil.com`, `ytimg.com`) stay
blocked.

## Impact

Every fact card whose gallery media resolves to a `thumb.wikimedia.org` URL
loses its poster through the proxy (viewer falls back to its failed-image
state). Silent for readers; 403 noise in console; proxy cache never populated
for these URLs.

## Fix sketch (one story, small)

1. Add `thumb.wikimedia.org` and `i.ytimg.com` to `MEDIA_PROXY_ALLOWED_HOSTS`
   (same trust
   class as `upload.wikimedia.org`; the SSRF private-IP + redirect re-checks
   still apply per hop).
2. Pin with an `assertPublicMediaUrl` unit test for the new host (and one
   negative control), following the SEC-07 test pattern.
3. Dog-food the feed again; expect zero proxy 403s for Wikimedia posters.

Alternative considered and rejected: rewriting `thumb.wikimedia.org` →
`upload.wikimedia.org` URLs — the hosts are not interchangeable for all
paths, and the allowlist is the guard's designed extension point.