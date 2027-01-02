# First-load baseline — e14s01-t1

Measured 2027-01-02 on current `main` build (isolated server, temp `DATA_DIR` seeded from repo JSON,
`DECK_AUTOREIMPORT=0`, headless Chromium 390×844, DPR 3, touch emulation, fresh profile, no
interaction after the feed rendered). Harness: `scripts/first-load-baseline.mjs`.
Idle clock starts when the feed scroller first renders; samples at 0s/10s/30s.

## Summary

| Metric | Value |
|---|---|
| Navigation → feed scroller | 30932 ms |
| Requests before first interaction (30 s idle) | 115 |
| Bytes transferred, encoded (30 s) | 4,015,334 (3.83 MiB) |
| Bytes transferred, decoded (30 s) | 0 (0.00 MiB) |
| Requests by type | Document: 1, Script: 92, Stylesheet: 1, Font: 5, Image: 6, Fetch: 9, Other: 1 |
| Image requests | 6 (1,507,711 encoded bytes) |
| API requests | 15 |
| Failed responses (≥400) | 0 |

## Idle scrollHeight growth

| t | scrollHeight (px) | clientHeight | children | scrollTop |
|---|---|---|---|---|
| 0 s | 3,376 | 844 | 4 | 0 |
| 10 s | 8,440 | 844 | 10 | 844 |
| 30 s | 8,440 | 844 | 10 | 844 |

Growth 0→30 s: 5,064 px (2.50×, ≈6.0 viewport heights).

## Images: natural (served) width vs display width

| Served width (px) | Display width (px CSS) | Device px at DPR 3 | Ratio served/display | src |
|---|---|---|---|---|
| 758 | 390 | 1170 | 1.94× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fupload.wikimedia.org%2Fwikipedia%2Fcommons%2F7%2F74%2F%25D0%259A%25D0%25BE%25D0%25BB%25D1%258C%25D1%2581` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2F2%2F23%2F%25D0%259A%25D0%25BE%25D0%25BB%25D1%258C%25` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fd%2Fd1%2FHypatia_%2528Charles_Mitchell%2529.jpg%2F96` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fa%2Faf%2FEuclid_Vat_ms_no_190_I_prop_47.jpg%2F960px-` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2F2%2F2f%2FAdele-Spitzeder-1832-1895-Zeichnung-von-187` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fe%2Fea%2FAdele_Spitzeder_Karikatur_Volksk%25C3%25BCc` |

## Verdict vs finding 2 (pre-e13: 111 req / ~3.9 MB / 6× 960 px / 1688→13504 px)

Recorded from the run above; re-scope before tuning if the pattern no longer reproduces.

## Verdict (t6, 2027-01-02)

- **Idle growth: MET.** Dev tuned: 3,376 -> 8,440 px (exactly the 6-row boot batch, flat
  10->30 s; baseline grew 8,440 px / ~10 rows). Prod tuned: 3,376 -> 7,596 px, flat
  10->30 s (baseline prod: -> 10,972 px).
- **Requests: MET in prod** (124 -> 33), but the prod baseline was contaminated by
  Wikipedia 403 throttling driving discovery fallback calls, so treat the delta as indicative.
- **Bytes >= 30% reduction: NOT demonstrated.** Dev 3.99 -> 4.02 MB; prod 3.33 -> 3.43 MB
  (both within run noise). Remaining weight is first-paint 960 px images (~1.5 MB in dev,
  ~3.0 MB across 10 image requests in prod) plus JS bundles — image downsize was blocked
  upstream (thumbor 400s for non-pre-cached widths) and proxy-side resizing needs a new
  dependency, both out of this story's levers. Follow-up story recommended for image weight.
- **Failures: 0** in both tuned runs (7 proxy 400s in the first tuned run, before the
  sizing revert, are the evidence for the no-change decision).
- **Preflight:** typecheck clean, lint 0 errors (6 pre-existing warnings),
  npm test 1801 pass / 0 fail / 3 skipped.
