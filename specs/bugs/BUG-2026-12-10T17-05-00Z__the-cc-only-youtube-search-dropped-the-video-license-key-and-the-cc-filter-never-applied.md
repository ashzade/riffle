# BUG-2026-12-10T17-05-00Z — the cc_only YouTube search dropped the `videoLicense` key, so the CC filter never applied

**Date:** 2026-12-10
**Severity:** high
**Priority:** P2
**Scope:** `server/mediaSources/youtube.ts` (search.list URL construction in `runSearch`); CC license labelling of YouTube candidates
**Status:** fixed — 2026-12-10, branch fix/yt-cc-search-video-license-param (lands after BUG-2026-12-10T16-35-00Z)
**Story:** fix

## Symptom

Every `cc_only` YouTube search returned **unfiltered** results labelled
`CC (Creative Commons)`. The Creative Commons filter the adapter claims to
apply (`license: 'CC (Creative Commons)'`, attribution `CC`) has never
actually filtered anything.

Surfaced by the credential/quota audit (task t_e111d5e0, 2026-12-10), which
flagged the malformed search-URL param as `cc_param_defect`. The audit's own
suggested fix (`videoCaption=creativeCommon`) turned out to be wrong — see
below.

Blast radius: `YOUTUBE_LICENSE_MODE` is unset in `render.yaml` and `.env`, so
production runs the code default — `cc_only` (`youtube.ts:401`). Since
**2026-11-15** (commit 2b36577) every YouTube candidate the resolver could
attach was labelled CC regardless of its real license. Searches still
returned HTTP 200 and plausible results, which is why the defect was invisible
to monitoring: the failure mode was *wrong labels*, not errors.

This is distinct from the concurrent "YouTube attachments stopped" regression
(BUG-2026-12-10T16-35-00Z, the lexical category gate): that bug killed
candidate *flow*; this one corrupted candidate *licensing*. Both live in
`youtube.ts` but are independent defects.

## Root cause

One sentence: **the search.list URL carried a bare `creativeCommon&` token
instead of the key=value pair `videoLicense=creativeCommon`, and YouTube
silently ignores unknown query parameters (HTTP 200), so the license filter
never applied.**

Mechanism (`server/mediaSources/youtube.ts`, `runSearch`):

```ts
const licenseParam = licenseMode === 'cc_only' ? 'creativeCommon&' : '';
const searchUrl =
  `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&${licenseParam}videoEmbeddable=true&…`;
```

For `cc_only` the URL contained `…&type=video&creativeCommon&videoEmbeddable=true…` —
a bare token with no parameter name. The correct form is
`videoLicense=creativeCommon` (search.list license filter; requires
`type=video`, which the URL already carries).

**When it broke:** commit 2b36577 ("media refinement", 2026-11-15) migrated
the YouTube search out of `server/mediaResolver.ts` into
`server/mediaSources/youtube.ts`. The removed resolver code had the correct
URL:

```ts
// mediaResolver.ts, pre-2b36577 (deleted by the migration commit)
`…search?part=snippet&type=video&videoLicense=creativeCommon&videoEmbeddable=true&maxResults=…`
```

The migration kept the `creativeCommon` value but **dropped the
`videoLicense=` key** — the bare token has been in `youtube.ts` since the
adapter was born. Tellingly, the same commit's own documentation table still
describes the correct URL: Tier 3 YouTube =
"`videoLicense=creativeCommon&videoEmbeddable=true` embeds, ≤ 10 min".

## Why the task card's literal fix was wrong (and what was verified instead)

The credential/quota audit (task t_e111d5e0) and the follow-up card both
proposed `videoCaption=creativeCommon`. **That is invalid and was rejected by
the live API** — `videoCaption` filters *captions*, not license, and
`creativeCommon` is not one of its values. Verified live against the real
YouTube Data API on 2026-12-10 (query "apollo 11", app's exact URL shape):

| URL parameter shape | HTTP | Result |
| --- | --- | --- |
| bare `creativeCommon` (the defect) | 200 | silently ignored — unfiltered results (the bug) |
| `videoCaption=creativeCommon` (card's literal spec) | **400** | `Invalid value at 'video_caption' … "creativeCommon"` — would have killed every cc_only search outright |
| `videoLicense=creativeCommon` (the fix) | 200 | filter applies — see below |

Efficacy of `videoLicense=creativeCommon` (same query, `maxResults=10`,
1.2 s spacing):

- Two identical CC-filtered searches: **9/10 video ids in common** — the
  filter is deterministic and applied (ranking jitter accounts for one slot).
- CC-filtered vs unfiltered top-10: **0 ids in common** — the license filter
  genuinely constrains the pool (the unfiltered apollo-11 top-10 contains no
  CC videos).
- CC set ≠ unfiltered set — the "silently ignored" signature is gone.

The API's own strictness corroborates: it 400s on an invalid value for a
*known* parameter (`videoCaption`), so a *known* parameter with a *valid*
value (`videoLicense=creativeCommon`, documented enum
`any | youtube | creativeCommon`,
<https://developers.google.com/youtube/data/reference/rest/v3/search/list>)
is applied, not ignored.

## Fix

One line, `server/mediaSources/youtube.ts:470`:

```ts
- const licenseParam = licenseMode === 'cc_only' ? 'creativeCommon&' : '';
+ const licenseParam = licenseMode === 'cc_only' ? 'videoLicense=creativeCommon&' : '';
```

Plus `tests/youtubeLicenseParam.test.ts` pinning the assembled URL shape per
license mode (RED→GREEN): the cc_only round must carry
`videoLicense=creativeCommon`, must not carry the bare token, and must **not**
carry `videoCaption=` (the 400 shape is pinned out as a regression guard);
the embeddable round (both the cc_only fallback and embeddable mode) must
carry neither param.

Behavioural note: this makes `cc_only` genuinely stricter — non-CC results
stop flowing. That is the point, but it compounds candidate loss if landed
together with the category-gate fix, hence the ordering constraint below.

## Verification

- `tests/youtubeLicenseParam.test.ts`: 2/2 green (RED confirmed against the
  pre-fix code — captured the bare-token URL).
- `tests/youtubeQuality.test.ts` + `tests/mediaDurationCap.test.ts` (the other
  suites importing `mediaSources/youtube`): 52/52 total green.
- Live differential check (table above) with the real key from `.env`, read at
  runtime; no credential in any artifact.
- Full preflight (`typecheck` + `lint` + `npm test`) before land.

## Ordering constraint

Land **after** BUG-2026-12-10T16-35-00Z (branch `fix/yt-topic-category-gate`,
task t_7b83bbcb). That fix restores candidate flow; this one makes cc_only
stricter. Landing both at once compounds candidate loss and muddies
attribution of any further drop.

## Related observations (logged, not fixed here)

- `youtube.ts` header comment (:5-7) says the license-mode default is
  `embeddable`, but the code default is `cc_only` (:401). One of them is
  wrong; production follows the code. Comment-vs-code drift on a
  behaviour-bearing default — worth a decision, out of scope for a one-line
  param fix.
- The audit's suggestion to use `videoCaption=creativeCommon` (t_e111d5e0
  report, "cc_param_defect") should be read as superseded by this doc: the
  verified-correct parameter is `videoLicense=creativeCommon`.