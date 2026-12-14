# 03 — Competitor, Feature & UX Research Plan (v2, 2026-12-14)

Supersedes `docs/hermes/03-competitor-feature-ux-research-plan.md` (2026-12-06)
as the operative plan. Rule carried forward from the Dec-6 pack and PRODUCT.md:
**questions and sources only — no invented claims.** No external lookups were
run for this pack; every web-check below is proposed, not performed. Owner
approval needed before any external search (see §5).

## 0. What is already done — do NOT redo

The 2026-12-11 audit (`docs/AUDIT_REPORT.md` §2–§4) completed a sourced
competitor benchmark and a live telemetry probe. Carried facts (all cited
there, re-verified as of `b54655e`):

- **Benchmark set:** WikiScroll, WikTok (wiktock.io), WanderWiki — each with
  official page + recent-review evidence per the Dec-6 verification protocol.
- **Wedge lines found:** narrative curation is uncontested; *sourcing
  transparency is the loudest user complaint* across the set; depth leaks out
  of the feed (competitors and Riffle both lose readers to external links);
  offline is unclaimed; monetization friction is a review-killer; "calm vs
  gamified" is a real positioning axis.
- **Live telemetry (2026-12-11 probe):** 652 devices / 665 sessions / 11,470
  impressions; hookViewed3s **3.2%**; first-visit deck-open rate **5.8%**
  (vs. the vision's stated ≥40% hypothesis — `riffle-new-vision.md` §7);
  TTFC p50 ≈ 1.0 s; deeperRelatedTopic **0**; deeperShared **0**;
  deeperActionRate 1.28%.
- **Supply state:** 632 active topics after the first growth batch (target
  1,000 committed); batch yield 7/144; projection 2027-01-28 → 2027-02-06
  (`docs/v2/growth-plan-1000-topics.md`); thin-well finding open
  (`t_c6b8f749`); harvest utilization ~23% of the 36/day allowance.

Anything in §1–§3 below must add to this base, not restate it.

## 1. Competitor angles (verify before use; each ladders to a named risk)

| # | Angle | Exact questions | Sources to check | Serves |
|---|---|---|---|---|
| 1 | Sourcing-transparency UX (the loudest complaint) | How do WikiScroll/WikTok/WanderWiki (and any new entrant) show *where a fact came from*? Badge vs. sheet vs. per-card link? Do users thank or ignore it (review mining)? | Their help pages + recent store reviews (queries: "source", "citation", "wrong", "fake"); official sites | Risk: accuracy of surprising material; PRODUCT principle 3 |
| 2 | Narrative-curation moat | Is anyone shipping *curated* Wikipedia narrative (not random/featured)? What does their curation promise look like in marketing copy? | Store descriptions; Product Hunt; GitHub ("Wikipedia cards/deck/curated") | Risk: differentiation (vision §8) |
| 3 | Depth-leak mechanics | What keeps a reader *inside* after a good card — related-topic rails, collections, streaks? Where do their users bounce to external links? | Teardown videos; app-store screenshots; help-center "how it works" | North star DCR; observed deeperRelatedTopic=0 |
| 4 | Offline / commute | Who ships offline decks or download-per-topic? Sync story without accounts? | Store feature lists; "offline" keyword search in App Store/Play; reviews | SD4 (not started); commute scene |
| 5 | Return loop without accounts | Day-1/day-7 return mechanics: widgets, daily topic, email-light, notifications? | Product tours; changelogs; help centers | SD5/A15 tension (§4) |
| 6 | Calm vs. gamified | Which positioning do reviews reward ("no ads/no streaks" praise vs. "boring/no gamification" complaints)? | Recent reviews sorted by newest, mining "streak", "ads", "quiet", "calm" | Brand commitment 4; WanderWiki axis |
| 7 | Monetization friction | What do users complain about when competitors add paywalls/subscriptions? Price sensitivity language? | Reviews mining "subscription", "paywall", "price", "free" | A15 (monetization V1 non-goal) |

**Verification protocol (unchanged from Dec-6):** per candidate — (1) official
product page, (2) one verifiable fact with URL + date, (3) one recent user
complaint with URL + date, (4) mark anything unverifiable "unverified — do
not use". No fact enters a doc without (1)–(3).

**Open question A14 (owner):** the competitor set is still an auditor-constructed
fallback. *Which competitors does the owner consider real?* Names beat search.

## 2. High-leverage feature gaps (hypotheses to test, tied to repo facts)

1. **Hook quality is the front door and it is measurably weak.** hookViewed3s
   3.2% + deck-open 5.8% vs. 40% hypothesis. Question: what do competitors
   A/B about first-card imagery/copy, and what signals do they watch?
   Sources: engineering blogs, design case studies. *This is the highest-
   leverage question in the pack — the funnel says the door, not the room, is
   the problem.*
2. **Sourcing wedge as a product surface (QW4/SD3, not started).** The audit's
   loudest-complaint finding suggests "verified sourcing" could be a visible
   trust feature (badge/sheet), not fine print. Question: who has shipped
   this, and did it move reviews/retention? Sources: §1.1 protocol.
3. **Search/collections at catalog scale.** Pool is 632 → 1,000 committed.
   Question: at what catalog size do feed users start demanding search, and
   what do competitors ship when the pool grows (V1 non-goal — timing
   question)? Sources: store reviews asking for "search"; competitor help pages.
4. **Audio/narration.** `preNarrated.ts` + DYK/APOD sources exist. Question:
   what listening-mode UX exists in this category (per-card TTS vs. background
   play)? Sources: store listings, accessibility docs, WikiAloud-type apps.
5. **Offline decks (SD4, not started).** No service-worker code exists.
   Question: who ships offline reading, and what is the no-account sync story?
   Sources: §1.4 protocol.
6. **Share-loop reality.** deeperShared=0 observed. Question: what makes
   share loops work in calm/knowledge products without gamification? Sources:
   changelogs, product tours, review mining "share".
7. **Content-note UX (ADR-0004).** Sensitive topics ride a content note.
   Question: do competitors ship content notes, what triggers them, and how do
   reviews react? Sources: help centers, store content-rating docs.

## 3. UX friction points (repo-grounded; investigate, don't assume)

1. **Report affordance clarity — two OPEN registry bugs:** the confirmation
   promises a global hide the client never confirmed (`2026-11-27T17-02-00Z`)
   and the disclosure lives only in a tooltip in a touch-first product
   (`2026-11-27T17-03-00Z`). Question: do users understand what "Report"
   does now? Source: private-demo conversations only (none recorded — A9).
2. **Hook→deck discoverability.** Vision §7: "if few readers swipe sideways,
   the depth is invisible." Question: what affordances signal horizontal depth
   (peek, parallax, arrow, haptic)? Sources: UX teardowns, design-system docs.
3. **Accessibility obligations.** ADR-0001 lists obligations the feed misses
   (WCAG 2.2 AA committed, conformance not claimed). Check per-item status in
   `specs/` + the a11y gate waivers before claiming anything; zoom-pin bug
   `BUG-2026-12-01T01-02-42Z` — verify current viewport-meta state.
4. **One-handed use in motion.** PRODUCT.md known need (commute, glance
   distance). Investigate: control placement vs. thumb zone; text size at
   glance distance; headless screenshots at 390×844 (the repo's measurement
   viewport — user's review bar).
5. **Media-failure UX.** What does the all-rungs-failed gradient plate read
   as — intentional or broken? Headless screenshot pass; no user evidence
   exists.
6. **Share-preview polish.** Vision §5.4 "checked before launch": OG rendering
   per platform (iMessage, WhatsApp, X, Slack) with real shared links —
   unverified either way; check before beta.
7. **Coverage-claim honesty.** Extraction is lossy by construction
   (end-note history). Question: do users perceive coverage correctly? Source:
   demo feedback.
8. **Operator-surface honesty (internal UX).** ~17 consumed-but-undocumented
   env knobs (DC5 follow-on) — a docs/UX debt for whoever operates the
   deploy. Source: `scripts/deploy-check.mjs` + `.env.example` diff.

## 4. Open owner decisions that unblock research (asked, not assumed)

| # | Decision | Why it blocks |
|---|---|---|
| A6 | Numeric beta success criteria (the 40% deck-open hypothesis vs. observed 5.8% — keep, revise, or replace?) | Without a target, DCR work has no finish line (SD1 re-measure is parked) |
| A9 | May private-demo feedback be recorded into `specs/` (with date + source)? | It is the only user research that exists; A9 says none is recorded |
| A14 | Owner's real competitor set | §1 candidates are an auditor fallback |
| A15/SD5 | Notifications: V1 non-goal vs. "calm return loop" (WanderWiki axis) | Determines whether §1.5 research is relevant or out of scope |
| A16 | Android sentiment excluded — confirm | Scope of store-review mining |
| — | Deployment URL for live telemetry queries | Local file mode has no real numbers; the Dec-11 probe had one |
| — | Public-beta timeline | Whether research must land before a cutoff |
| — | Web-search approval for §1–§2 | This pack ran zero external lookups by design |

## 5. Method (how to execute without inventing)

1. **Telemetry first.** Any figure quoted in UI/marketing comes from
   `/api/telemetry/dcr` + `/api/telemetry/metrics` or is labelled sample/demo
   (PRODUCT.md rule). The 2026-12-11 probe numbers are point-in-time —
   re-probe before quoting.
2. **Store-review mining queries:** "source", "citation", "wrong", "fake",
   "repeat", "clickbait", "ads", "login", "slow", "offline", "search",
   "streak", "subscription", "share" — sorted by recent.
3. **UX teardowns:** headless screenshots at 390×844 for Riffle; same viewport
   for competitor web views. Keep the user's pre-merge screenshot bar for
   research artifacts.
4. **Output locations:** findings that become product decisions go through
   the bigpowers flow into `specs/`; research notes stay in this folder.
   Planning output rule: all planning goes in `specs/`.
5. **Never fabricate:** no testimonials, logos, press, traffic/benchmark
   numbers, pricing, or case studies exist in this repo's world (PRODUCT.md
   evidence-absence rule). Creating any of them in a doc is a violation.
6. **Growth-side research (SD2 tail):** before proposing scale strategies,
   read the supply economics already measured — batch yield 7/144, utilization
   ~23%, thin-well finding `t_c6b8f749`, `docs/v2/growth-plan-1000-topics.md`
   projections, and the deck-pipeline ledger (1 published / 7 review / 9
   failed at DC1 time). The deck pipeline is *not* the growth lever; harvest
   allowance is.