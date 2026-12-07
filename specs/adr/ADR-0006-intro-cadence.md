# ADR-0006 — Intro cadence: first-visit only, no 14-day re-show

Status: Accepted | Date: 2026-12-07 | Story: audit finding C4; owner ruling recorded directly (no epic) | Supersedes: — (corrects the onboarding line in `PRODUCT.md`; the phase 4 plan already authorized the shipped behavior and needs no amendment)

## Context — what was true in the repo when this decision was recorded

Audit finding C4: canonical docs and shipped behavior disagreed on the intro card's cadence.

- `PRODUCT.md:44` (as written) promised a "14-day return cadence" for the full-screen intro card.
- Shipped behavior is first-visit-only: the cadence is evaluated once at startup (`src/App.tsx:143-149`), and `src/services/visitMeta.ts:51-56` states the rule — "The Row 0 Intro card is FIRST-VISIT-ONLY … There is no return timer (the old 14-day re-show was removed: onboarding must never nag again)." Deep links (`?t=`) always bypass the intro row.
- The behavior was authorized by the phase 4 plan (`docs/v2/phases/phase_4_reader_experience_chapter_keep_reading_retired_landing.md:19-20`): show Row 0 only when `introSeenAt === null`, and "**remove** the 14-day return timer that re-showed onboarding." The code implements that plan faithfully.
- Timeline: the removal landed 2026-11-17 (`b0b86e6`); `PRODUCT.md` was created 2026-11-24 (`81a2117`) — a week later — carrying over stale V1 wording. Same drift mode as ADR-0003 (a phase plan contradicting canonical docs with no catch until audit); here the canonical doc is the stale side.
- The behavior is pinned by tests: `tests/feedImprovements.test.ts:415-448` ("V1: no 14-day re-show") asserts no re-show at day 13, day 14, and day 90, plus deep-link bypass on a cold visit. The phase 6 QA plan agrees (`docs/v2/phases/phase_6_...md:42`: "Row 0 Intro renders on first visit only").
- Owner ruling, 2026-12-07: first-visit-only is the product intent; correct `PRODUCT.md`.

## Decision

The Row 0 intro card is **first-visit only** — shown once when `introSeenAt` is null, never re-shown; `?t=` deep links always bypass it. `PRODUCT.md:44` is corrected to match. No code or test change: the shipped behavior and its tests are confirmed, not modified.

**In scope:**

- The onboarding line in `PRODUCT.md` §Capabilities and Constraints (corrected with this ADR).
- This ADR, recording the ruling so the contradiction cannot be re-litigated from the stale doc.

**Out of scope:**

- `src/services/visitMeta.ts` and `src/App.tsx` intro logic — confirmed as shipped.
- The pinned tests (`tests/feedImprovements.test.ts:415-448`) — already assert the ruling; no re-pinning needed.
- The phase 4 plan — already the authorizing source for the shipped behavior; no amendment needed.
- Swipe-right gesture help, contextual tips, and the "read today" loading slide — cadences unchanged.

## Consequences

**What must now be true:**

- The canonical docs describe the cadence actually shipped: intro shows once, ever; onboarding never nags a returning reader.

**What is no longer true:**

- The "14-day return cadence" claim in `PRODUCT.md:44` is removed. Any future work that reads it as policy should follow this ADR instead.

**What is not yet true:**

- Nothing — this decision records behavior that already ships and is already pinned by tests. It is a conformance record, not pending work.

## Alternatives considered

- **Restore the 14-day re-show.** Rejected: it would reverse an explicit anti-nag stance ("onboarding must never nag again", `src/services/visitMeta.ts:54-55`) and require rewriting tests that deliberately pin no-re-show at day 14 and day 90.
- **Leave `PRODUCT.md` stale.** Rejected: canonical docs must match shipped behavior; an uncorrected contradiction invites a future agent or session to "fix" the code back to a 14-day timer.