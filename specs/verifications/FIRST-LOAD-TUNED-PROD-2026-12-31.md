# First-load baseline — e14s01-t1

Measured 2027-01-02 on current `main` build (isolated server, temp `DATA_DIR` seeded from repo JSON,
`DECK_AUTOREIMPORT=0`, headless Chromium 390×844, DPR 3, touch emulation, fresh profile, no
interaction after the feed rendered). Harness: `scripts/first-load-baseline.mjs`.
Idle clock starts when the feed scroller first renders; samples at 0s/10s/30s.

## Summary

| Metric | Value |
|---|---|
| Navigation → feed scroller | 30826 ms |
| Requests before first interaction (30 s idle) | 33 |
| Bytes transferred, encoded (30 s) | 3,431,281 (3.27 MiB) |
| Bytes transferred, decoded (30 s) | 0 (0.00 MiB) |
| Requests by type | Document: 1, Stylesheet: 2, Script: 4, Font: 4, Image: 10, Fetch: 11, Other: 1 |
| Image requests | 10 (3,042,334 encoded bytes) |
| API requests | 19 |
| Failed responses (≥400) | 0 |

## Idle scrollHeight growth

| t | scrollHeight (px) | clientHeight | children | scrollTop |
|---|---|---|---|---|
| 0 s | 3,376 | 844 | 4 | 0 |
| 10 s | 7,596 | 844 | 9 | 0 |
| 30 s | 7,596 | 844 | 9 | 0 |

Growth 0→30 s: 4,220 px (2.25×, ≈5.0 viewport heights).

## Images: natural (served) width vs display width

| Served width (px) | Display width (px CSS) | Device px at DPR 3 | Ratio served/display | src |
|---|---|---|---|---|
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2F9%2F93%2FVoynich_Manuscript_%252832%2529.jpg%2F960px` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fe%2Fed%2FMicha%25C5%2582_Wojnicz_w%25C5%259Br%25C3%2` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fd%2Fd1%2FHypatia_%2528Charles_Mitchell%2529.jpg%2F96` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fa%2Faf%2FEuclid_Vat_ms_no_190_I_prop_47.jpg%2F960px-` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2F2%2F2f%2FAdele-Spitzeder-1832-1895-Zeichnung-von-187` |
| 960 | 390 | 1170 | 2.46× | `http://127.0.0.1:4137/api/proxy-image?url=https%3A%2F%2Fthumb.wikimedia.org%2Fwikipedia%2Fcommons%2Fthumb%2Fe%2Fea%2FAdele_Spitzeder_Karikatur_Volksk%25C3%25BCc` |

## Verdict vs finding 2 (pre-e13: 111 req / ~3.9 MB / 6× 960 px / 1688→13504 px)

Recorded from the run above; re-scope before tuning if the pattern no longer reproduces.
