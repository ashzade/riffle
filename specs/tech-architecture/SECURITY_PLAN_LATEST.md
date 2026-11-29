# Security Plan

Review record for Riffle. Not a placeholder: this file states what was checked, against which commit, and
what remains open. Written by story `e04s02` (2026-11-29, `main` @ `81c139e`).

## Scope and method

Surfaces reviewed: `GET /api/proxy-image`, `GET /api/proxy-video`, the Wikimedia media proxy,
`POST /api/auth/device-handshake`, and `requireAdminAuth`. Method: source reading with `file:line` citations,
plus a live boot on an ephemeral port to confirm the proxy still answers after the fix. The narrative model is
in `specs/security/epics/e04/THREAT_MODEL.md`; this file is the disposition table.

Out of scope, deliberately: dependency CVE scanning (different tool; fold into `wire-ci` if the beta wants it)
and penetration testing against a deployed host (no `DEPLOY_URL` wired when this ran).

## Findings

| ID | Severity | Finding | Disposition |
|---|---|---|---|
| SEC-01 | high | No redirect policy anywhere; `fetch` followed redirects from allowlisted hosts without re-validation | **fixed** — `fetchGuardedChain` validates every hop (`server/ssrfGuard.ts`); wired at all three proxy call sites |
| SEC-02 | medium | Guard validated a parsed `URL`; routes fetched and cache-keyed the raw `decodedUrl` | **fixed** — the fetched URL is now the validated URL at each hop |
| SEC-03 | medium | Wikimedia route allowlisted by name, never resolved the hostname, and followed redirects | **fixed** — same chain, with that route's own allowlist as the per-hop validator |
| SEC-04 | low | Time-of-check/time-of-use: guard's `dnsLookup` and `fetch` resolve separately (rebinding window) | **logged** — `specs/bugs/BUG-2026-11-29T04-00-00Z__ssrf-guard-resolves-separately-from-fetch.md` |
| SEC-05 | low | DNS failure returns `ok: true` (`ssrfGuard.ts:79-81`); allowlist still binds, so this is defence-in-depth erosion | **logged in the same record** as SEC-04, with the fail-closed trade-off spelled out |
| SEC-07 | medium | `isPrivateIpv4` was the IPv6 fallthrough, so every global unicast address classified private and AAAA-capable allowlisted CDNs were refused | **fixed** — routable v6 is public; reserved forms still blocked, asserted in `tests/ssrfGuard.test.ts` |
| SEC-06 | info | Device JWT lives 30 days (`server/auth.ts:32`), not the 365 the capsule claimed; no revocation path exists | **accepted** — anonymous continuity is the product requirement; admin routes use a separate secret, which is the containment |

## Regression evidence

`grep -rln ssrf tests/` returned **no files** at plan time. It now returns `tests/ssrfGuard.test.ts`: allowlist
refusal, scheme refusal, a 302 to `169.254.169.254` that must never reach `fetch`, a same-allowlist hop that must
still work, the hop limit, and a source-shape assertion that the routes use the chain rather than a bare fetch of
the caller's string. No socket is opened — `fetchOnce` is injected, so the test grades the policy, not the network.

## Standing rules for future work

- A media fetch goes through `fetchGuardedChain`. A new proxy route that calls `fetch` on a caller-supplied URL
  is a finding even if it validates first, because validation of hop 1 says nothing about hop 2.
- `JWT_SECRET` values, tokens and cookie strings never land in these documents (repo rule: validate env at boot,
  never log secrets).
- `specs/security_spec.md` remains authoritative for `reported_media` Firestore rules and nothing else. It does
  not cover the proxy or the device token, which is why this file exists.
