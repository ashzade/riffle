# Story e04.2 — Security review of the media proxy and the device-auth route

**type:** feature
**risk:** P1
**context:** security
**bcps:** 2
**spec:** `e04s02-security-review-proxy-auth.md`
**tasks:** `e04s02-tasks.yaml`
**epic:** e04 · **delta:** ADDED · **depends_on:** none

## 1. Business narrative

`SCOPE_LATEST.yaml` names two attack surfaces for the beta and neither has been reviewed.
`specs/tech-architecture/SECURITY_PLAN_LATEST.md` contains the literal string `Pending.`
under a `# Security Plan` heading. The repository's only other security document,
`specs/security_spec.md`, is titled *"Security Specification: Firestore Rules for Riffle"*
and covers `reported_media` Firestore rules and nothing else — and it is not describing
dead code: `server/reportedMediaStore.ts`, `src/firebase.ts` and
`src/services/mediaSuppression.ts` all still reference Firebase.

The surfaces themselves:

| Surface | Anchor | Notes |
|---|---|---|
| `GET /api/proxy-image` | `server.ts:614` | caller-supplied URL fetched server-side, behind `proxyLimiter` (`server.ts:529`) |
| `GET /api/proxy-video` | `server.ts:880` | same shape, same guard call at `:891` |
| `POST /api/auth/device-handshake` | `server.ts:1259` | behind `writeLimiter`; mints the anonymous device JWT |
| `requireAdminAuth` | `server.ts:118`, used at `:756`, `:771` | gate for the admin routes |

One premise in the capsule's `why` needs correcting before anyone builds on it. It says the
handshake mints a **365-day** anonymous JWT. `server/auth.ts:32` says otherwise:
`expiresIn: '30d'`, issuer `riffle`, audience `riffle-device`, and a boot-time guard that
throws when `JWT_SECRET` is unset in production. Thirty days is still a long-lived bearer
credential for an anonymous device; it is not a year, and a threat model that starts from
the wrong number argues about the wrong risk.

What *does* exist is a real SSRF guard, and PRODUCT.md's claim is substantiated:
`server/ssrfGuard.ts` keeps a host allowlist (`MEDIA_PROXY_ALLOWED_HOSTS`, `:6`, enforced
`:70`) and resolves the hostname to block private addresses (`:75-78`), with the proxy
answering `403 Blocked: <reason>` (`server.ts:630`, `:893`). That is the code the review
must cite rather than assume.

## 5. Solution and main flow

Write the model, run the review over it, then apply the fix-or-log ladder.

1. `specs/security/epics/e04/THREAT_MODEL.md` — `specs/security/` does not exist yet. For
   each surface: trust boundary, caller-controlled input, what the guard proves, what it
   does not, and the mitigation's anchor in code.
2. Run the `security-review` skill over the diff surface it names. Its output goes into
   `specs/tech-architecture/SECURITY_PLAN_LATEST.md`, replacing `Pending.` — one plan
   document that says what was checked, when, and what remains open.
3. Every finding above medium severity takes the ladder: `quick-fix` if trivial, `fix-bug`
   if it needs a test, otherwise `specs/bugs/BUG-*.md` plus a row in
   `specs/bugs/registry.yaml`. The epic's exit criterion is that none are silently dropped,
   so `scripts/validate-specs-yaml.sh` must still pass afterwards.

## 6. Constraints and alternative flows

- **Cite code or say it is absent.** Every claim in the threat model points at a file and
  line. "Allowlisted" is not a finding; `ssrfGuard.ts:70` is.
- Findings are *recorded* here; remediation beyond the ladder's logging is a separate story
  or bug, so the review does not silently turn into a refactor.
- Secrets never land in the documents. `JWT_SECRET` values, tokens and full cookie strings
  are excluded — the repo rule is to validate env at boot and never log secrets.
- Three specific questions are named up front because source reading raised them, and the
  review must confirm or refute each with evidence rather than leave them as rumour:
  1. **Validated string vs fetched string.** The guard returns a normalized `URL`
     (`parsedUrl`, `server.ts:633`) but the request and the cache key both use the raw
     `decodedUrl` (`getCachedMedia(decodedUrl)` `:638`, `fetchWithRetry(decodedUrl, …)`
     `:652`). Any parse divergence between `new URL()` and undici's input handling is a
     bypass surface.
  2. **Redirects are followed without re-validation.** `fetchWithRetry` passes only
     `signal` (`server.ts:563-575`); `fetch` defaults to `redirect: 'follow'`, so an
     allowlisted host that answers 302 to a private address or a link-local metadata
     endpoint is fetched without the guard running again.
  3. **Resolution happens twice.** The guard's `dnsLookup` (`ssrfGuard.ts:75`) and the
     eventual `fetch` are separate resolutions, which is the classic time-of-check /
     time-of-use window.
- Alternative considered: a one-off scan with a third-party SAST tool. Rejected as the
  deliverable — it produces noise without a trust-boundary narrative, and the epic asks for
  a decided posture, not a report to triage forever.

## Requirements

#### ADDED: A threat model for the named surfaces
`specs/security/epics/e04/THREAT_MODEL.md` covers `/api/proxy-image`, `/api/proxy-video`,
`/api/auth/device-handshake` and `requireAdminAuth`, enumerating trust boundaries,
caller-controlled inputs, and the existing SSRF guard with code citations.

#### MODIFIED: The security plan is a record, not a placeholder
**Before:** `SECURITY_PLAN_LATEST.md` is the string `Pending.`
**After:** it states what was reviewed, against which commits, findings by severity, and the
disposition of each.

#### ADDED: Findings above medium cannot be dropped
**Before:** no mechanism exists to carry a security finding forward.
**After:** each is fixed via `quick-fix`/`fix-bug` or logged as `specs/bugs/BUG-*.md` with a
registry row, and `scripts/validate-specs-yaml.sh` still passes.

## 17. Acceptance Criteria

```gherkin
Scenario: The proxy surfaces have a written threat model  [FAILS — specs/security/ does not exist]
  Given /api/proxy-image and /api/proxy-video fetch caller-supplied URLs
  When specs/security/epics/e04/THREAT_MODEL.md is read
  Then each route's trust boundary and caller-controlled inputs are enumerated
  And the SSRF guard's coverage is stated with the code that proves it

Scenario: The anonymous token's lifetime is stated correctly
  Given server/auth.ts:32 sets expiresIn to '30d'
  When the threat model describes /api/auth/device-handshake
  Then it records a 30-day credential, not a 365-day one
  And it states what a stolen device token can and cannot do

Scenario: No above-medium finding is silently dropped
  Given a review finding of high or critical severity
  When e04s02 lands
  Then a fix exists, or specs/bugs/BUG-<date>__<slug>.md and a registry.yaml row exist
  And bash scripts/validate-specs-yaml.sh exits 0

Scenario: Redirect behaviour is answered with evidence
  Given fetchWithRetry does not set a redirect policy
  When the review examines the proxy
  Then the model states whether a redirect from an allowlisted host reaches a blocked address
  And the answer cites the code path, not assumption
```

## Implementation Steps

1. **Task 1 — write the threat model.** `specs/security/epics/e04/THREAT_MODEL.md`:
   boundaries, inputs, existing guard, gaps, with `file:line` citations. Verify:
   `test -f specs/security/epics/e04/THREAT_MODEL.md`
2. **Task 2 — run the review and replace the placeholder.** Findings into
   `specs/tech-architecture/SECURITY_PLAN_LATEST.md`. Verify:
   `! grep -qx 'Pending.' specs/tech-architecture/SECURITY_PLAN_LATEST.md`
3. **Task 3 — fix-or-log every finding above medium.** Registry row per logged finding, then
   validate the YAML corpus. Verify:
   `grep -q 'e04s02' specs/bugs/registry.yaml && bash scripts/validate-specs-yaml.sh`

## Verification Script

```bash
test -f specs/security/epics/e04/THREAT_MODEL.md
! grep -qx 'Pending.' specs/tech-architecture/SECURITY_PLAN_LATEST.md
bash scripts/validate-specs-yaml.sh
npm test 2>&1 | grep -E '^# (tests|pass|fail)'
```

Story-level gate: `test -f specs/security/epics/e04/THREAT_MODEL.md && ! grep -qx 'Pending.' specs/tech-architecture/SECURITY_PLAN_LATEST.md`

## Measurements

Filled during implementation, from the review's own output:

```
findings by severity  critical <n> / high <n> / medium <n> / low <n>
fixed in story <n>
logged as BUG-*.md <n>
```

Plan-time reference: `grep -rln "ssrf" tests/` returns **no files** — the guard that exists
today has no test in `tests/`, so whatever the review concludes should leave a regression
test behind as well as a document.

## Out of scope

- Implementing fixes beyond what the ladder demands (a logged bug is a complete outcome for
  this story).
- Firestore rule changes; `specs/security_spec.md` stays as written, and this story states
  whether it is still authoritative for `reported_media`.
- Dependency CVE scanning. Different tool, different report; fold into `wire-ci` work if the
  beta wants it.
- Penetration testing against a deployed host — there is no `DEPLOY_URL` wired yet (e04s01).

## Risks

- **The review produces prose nobody acts on.** Mitigation: task 3's `verify` requires a
  registry row, so an above-medium finding has an artifact with an owner.
- **The two unverified guard hypotheses above harden into project folklore if recorded as
  findings without proof.** Mitigation: the constraint section requires a code citation for
  every claim, and acceptance names the redirect question explicitly.
- **Scope creep into a security rewrite.** Mitigation: fix-or-log ladder, nothing else.

## Outcome (2026-11-29)

Reviewed `81c139e`. Findings: **0 critical / 1 high / 2 medium / 2 low / 1 accepted-info.**
Fixed in story: SEC-01 (redirect re-validation), SEC-02 (validated URL is the fetched URL), SEC-03
(Wikimedia route now resolves). Logged: SEC-04 + SEC-05 in
`specs/bugs/BUG-2026-11-29T04-00-00Z__ssrf-guard-resolves-separately-from-fetch.md` with a registry row.

**The capsule's premise about the token lifetime was wrong and the code was right**: `server/auth.ts:32`
is `expiresIn: '30d'`, not 365 days. Recorded rather than argued.

**The review's most useful output is a test that did not exist.** `grep -rln ssrf tests/` returned nothing at
plan time, so a guard nobody executed had been trusted by reading. `tests/ssrfGuard.test.ts` injects `fetchOnce`,
which grades the redirect policy without a socket — the 302-to-metadata case cannot be tested against the real
network honestly, and an injected hop is a real assertion rather than a mock-shaped lie.

**One finding was fixed for three routes, not one.** The capsule named `proxy-image` and `proxy-video`; the same
absent redirect policy also applied to the Wikimedia proxy at `server.ts:1051`, which additionally allowlisted by
name without ever resolving. Searching for every fetch of a caller-supplied URL rather than auditing only the
named routes is what found it.
