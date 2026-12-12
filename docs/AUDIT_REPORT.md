# Riffle Audit Report — Vision vs. Reality, Competitive Landscape, and Recommendations

**Date:** 2026-12-11 · **Updated:** 2026-12-12 (implementation sync, task t_816cf2a2) · **Task:** t_42f60553 · **Author:** riffle-ops
**Codebase audited at:** commit `98b5e26` (live instance + full test run + browser walk). This report authored at worktree HEAD `fa4795a`, which differs from the audited commit by one docs-only commit ("cleaned up docs") — no code changed, findings remain current.
**Scope:** This document is a synthesis only. It was written read-only; no code, config, or content was changed, and **no recommendation here had been implemented at creation** — current implementation status is recorded in the status updates below and the Status notes in §5.

> **Status update (2026-12-11, verification pass):** the §1 "Things to Fix" items were extracted into a numbered checklist (`docs/AUDIT-CHECKLIST.md`, N = 12) and each item was subsequently verified against the code at `main` @ `9e77585` — statuses were checked, not assumed. The authoritative per-item results, verdict counts, and outstanding fixes are in **`docs/AUDIT-RESULTS.md`** (4 FIXED · 3 PARTIAL · 5 NOT FIXED after the item-7 addendum at `49e7ead`; 3 · 4 · 5 at the original verification pass). This report's findings reflect the audited commit `98b5e26` and were not rewritten; where the code has moved on since, the results doc records the correction.

> **Owner decisions (2026-12-11):** the five de-scope items — `docs/AUDIT-CHECKLIST.md` items 8–12, corresponding to §5.3 DC1–DC5 below — now have recorded owner decisions: **item 8 / DC1: REPAIR** the Python pipeline (restore it and get the loop running; not retire); **item 9 / DC2: MIGRATE** the Firestore blocklist to Postgres, then remove the dead Firebase Auth layer; **item 10 / DC3: KEEP** the PNG share payload (conscious keep; rationale to be documented at closure); **item 11 / DC4: DELETE** the production-orphaned `CardOverflowMenu` and update its two test references; **item 12 / DC5: TRIM & PRUNE** the operator surface to what is in use. Implementation is **not started** — the owner triggers each manually; this record is not an instruction to auto-implement. Current per-item verification status: `docs/AUDIT-RESULTS.md` (superseded addendum: item 7 upgraded to FIXED at `49e7ead`).

> **Status update (2026-12-12, implementation sync — task t_816cf2a2):** the owner-approved subset of §5 has since been implemented and independently verified. Landed on `main` since the audit: the five verified audit fixes (`9e77585` — internal GETs behind `ADMIN_API_KEY`, `METRICS_VERSION = 2` + funnel-anomaly reconciliation, device handshake ordered before the bookmark save mirror, minimal render coverage for the hook + summary surfaces; suite green at 874 run / 870 pass / 0 fail / 4 skip per `docs/AUDIT-RESULTS.md` item 3), the media gap-fill repairs (`5ff33df` bounded retries + dead adapters disabled, `78381c3` trace tagging, `7a7ab09` `videoLicense=creativeCommon` on cc-only searches, `e462a3f` lexical topic-category gate removed), the media-failure noise verdict record (`49e7ead` — "NOISE NOT CONFIRMED"), and one post-audit bug fix: `// story:` metadata comments rendered as visible text on Key Takeaways cards — fixed in `c1e8afa`, pinned by two render tests in `25de4b8` (re-run locally 2026-12-12: 4/4 pass in `tests/feedDeckSurfaceRender.test.ts`). Verified per-item verdicts now stand at **4 FIXED · 3 PARTIAL · 5 NOT FIXED** (`docs/AUDIT-RESULTS.md`); the 5 NOT FIXED are exactly the de-scope rows DC1–DC5, whose owner decisions are recorded above (implementation not started — the owner triggers each manually). §2–§3 remain the point-in-time snapshot at `98b5e26` by design; current per-item state is in the Status notes of §5 and in `docs/AUDIT-RESULTS.md`.

### Input deliverables (completeness note)

All five upstream deliverables were present and substantive; nothing had to be invented to fill a gap:

| Input | Source | Status |
|---|---|---|
| Vision brief | Kanban comment on t_f9db2f95 (12:42 run) | Complete; every claim cited file:line at 98b5e26 |
| Codebase/UX audit | Attached artifact on t_6510ede4 (`riffle-audit-inventory-t_6510ede4.md`, sha256 5f6f7559…b355) | Complete; 14 findings (12 confirmed, 2 suspected root causes) |
| Competitor A — WikiScroll | Attached artifact on t_d97019b2 (sha256 21dadfb8…188a) | Complete; 10 sourced reviews, 8 wedges |
| Competitor B — WikTok (wiktok.io) | Attached artifact on t_a98f225d (sha256 eaf1b610…6091) | Complete; **thin by nature**: zero direct user sentiment exists (documented negative result, not an omission) |
| Competitor C — WanderWiki | Kanban comment 47 on t_f527dbad (file copy sha256 7e02a5d9…fc1a1c; board attachment upload failed — see correction comment) | Complete; sentiment pool thin (~3 ratings) — documented honestly by the benchmark |

Citation shorthand used below: **[Audit F#]** = codebase audit finding; **[A §x]** / **[B §x]** / **[C §x]** = section of the corresponding benchmark report; full paths and URLs in §7. Vision-doc citations are file:line at 98b5e26, per the vision brief.

---

## 1. Executive Summary

- **Biggest gap between vision and reality: the north-star metric itself.** Riffle is defined as "a destination, not a gateway" whose success is Depth Conversion Rate (DCR) (`docs/v2/riffle-new-vision.md:11`, `PRODUCT.md:18`). In live data, depth conversion is ~zero — `deeperRelatedTopic: 0` and `deeperShared: 0` lifetime events, `deeperActionRate` 1.28% across 11,470 impressions — **and the funnel numbers cannot currently be trusted** (`deckCompleted 624 > deckOpened 99`; [Audit F4, F12]).
- **Second gap: content supply.** The vision promises an "endless-feeling" feed of ~1,000 launch-ready topics (`docs/v2/riffle-new-vision.md:102`); the live pool serves **130 cards** (archive: 1,229 topics, 614 active), and the media gap-fill loop filled **0 of 30** attempted slots while its demand queue grew (258→264) during the audit hour ([Audit F2, F12]).
- **Sharpest competitive wedge: narrative curation is uncontested territory.** All three benchmarks (and 12+ surveyed category apps) serve single-article cards; none builds multi-card story arcs (hook → twist → payoff → deep dive). Riffle's deck format is the only one of its kind [A §6.1, B §6.2, C §6.1].
- **The wedge is reinforced by the category's open wound: sourcing.** WikiScroll's most recent substantive review complains of "an AI summary of Wikipedia pages w no sources"; WikTok admits it "shortens and rearranges" Wikipedia text; WanderWiki ships no attribution UI. Riffle's verbatim sourcing + per-asset attribution + myth/disputed labeling converts a documented user complaint into a trust feature [A §5, §6.2; B §2, §6.1; C §6.2–6.3].
- **Category demand is real and unserved.** The viral WikiTok launch drew 1,459 HN points; a Wikipedia-feed Show HN drew 441 points; the single most recurring complaint across all threads is that **depth leaves the feed** — exactly the conversion Riffle's deck→dive-deeper chain is built to own [B §5b(3,4); A §6.8].
- **Riffle's zero-friction anonymous access is a structural advantage.** Paywall friction is the category's biggest review-killer: WikiScroll's launch-day instant paywall produced 1★ reviews, the Ahmadi Tech WikiTok app drew "scam"/double-billing reviews, and WanderWiki's pricing backlash forced a freemium pivot. Riffle already ships no accounts, no paywall, no tutorial [A §3, §5; B §4; C §4–5].
- **Top move 1 — make the numbers trustworthy before building more.** Fix the funnel telemetry definitions and the red test gates (`npm test` is 27/814 RED; no frontend component test infra). The repo's own rule forbids proceeding on red [Audit F1, F4, F11].
- **Top move 2 — fix the two supply leaks.** Diagnose and repair media gap-fill (0/30) and grow servable topics toward the promise, so the depth bet has content to convert on [Audit F2, F5; vision brief open Q5].
- **Top move 3 — ship the wedge.** Make visible sourcing/attribution a product surface, invest in deck narrative quality, and position honestly ("the feed that doesn't rewrite the encyclopedia") while keeping zero-friction access and a calm, non-gamified tone [A §6.1–6.2; B §6.1, §6.4; C §6.1–6.3].
- **De-scope the complexity that serves no vision goal:** the idle second content pipeline, the dead Firebase Auth layer, the heavy PNG share payload, and an operator surface far larger than a private demo needs [Audit F5, F6, F9, bloat notes].

> **2026-12-12:** several items above — including the red test gates, the unauthenticated internal GETs, and the media gap-fill diagnosis — have since been implemented or partially implemented. This §1 remains the audit-time snapshot at `98b5e26`; current per-item state is in the status update at the top of this report, the Status notes in §5, and `docs/AUDIT-RESULTS.md`.

---

## 2. Vision vs. Reality

Intended flows and persona per the vision brief (canonical set: `PRODUCT.md` + `specs/product/VISION_LATEST.yaml` + `docs/v2/riffle-new-vision.md` + ADRs 0003/0006/0007 — no VISION.md exists). Reality per the live audit at 98b5e26.

| # | Intended (source) | What actually works (evidence) | Status |
|---|---|---|---|
| 1 | Land and scroll instantly; "nothing may stand between landing and content" (`PRODUCT.md:69`) | Intro card renders immediately with feed prefetched behind it; first topic deck loads ~1s (TTFC p50) | ✅ WORKING |
| 2 | Anonymous, device-scoped identity; no accounts (`PRODUCT.md:31`) | Device handshake mints 365-day JWT; no login wall anywhere in the UI walk; bookmarks persist per device | ✅ WORKING |
| 3 | Swipe sideways into a deck: ≤~45-word hook, 5–10 fact cards, per-card media (`riffle-new-vision.md:65-68`; ADR-0007) | 12-slide and 9-slide decks render; dot nav, Next, SKIP, back navigation all present | ✅ WORKING |
| 4 | **Destination, not gateway** — aha = one deliberate deeper action; whole story without leaving (`riffle-new-vision.md:11`; `PRODUCT.md:13,18`) | Affordances exist (dive deeper, related topics, save, share) but live funnel shows `deeperRelatedTopic: 0`, `deeperShared: 0` lifetime events; `deeperActionRate` 1.28%; current-window DCR 0% [Audit F12] | ❌ BROKEN IN PRODUCTION DATA |
| 5 | "The feed feels endless"; ≥~1,000 launch-ready topics (`riffle-new-vision.md:102`) | Live pool: 130 cards; archive 1,229 topics (614 active = 61.4% of target); terminal "Shuffling new stories / Next card is ready" wait-states observed when pool is cold for a device [Audit §c.9, F12] | ❌ GAP |
| 6 | License-verified media; "every card credits where it came from" (`VISION_LATEST.yaml:8-10`; `riffle-new-vision.md:11`) | Media attribution + licensing UI confirmed present on image/video cards; BUT gap-fill filled 0/30 attempted slots, 30 empty, demand queue grew 258→264; 2 silent media-failure reports fired during ordinary browsing [Audit F2, F10, surface 4] | ⚠️ PARTIAL — 2026-12-12: repairs landed (`5ff33df`, `7a7ab09`, `e462a3f`); fills > 0 still undemonstrated (AUDIT-RESULTS item 5) |
| 7 | Discovery hypothesis: ≥40% of first-time visitors open a deck on first topic (`riffle-new-vision.md:145`) | Observed `firstVisitDeckOpenRate` 5.8%; `hookViewed3s` 3.2% [Audit F12] | ❌ HYPOTHESIS UNMET (7× short) |
| 8 | DCR north star, server-measured, 6 defined converting events (`PRODUCT.md:18-20`) | Funnel internally inconsistent: `deckCompleted 624 > deckOpened 99` (6.3×); `shareLandingDeepRate 0.98` vs overall 1.3%; no metric versioning (`PRODUCT.md:22` admits) [Audit F4] | ❌ UNMEASURABLE AS-IS — 2026-12-12: `METRICS_VERSION = 2` + anomaly reconciliation landed; semantics alignment deferred (AUDIT-RESULTS item 1) |
| 9 | WCAG 2.2 AA on the reader surface — "a decision, not a claim of conformance" (`PRODUCT.md:48-50`) | The a11y/browser gate suite fails wholesale: 27/814 tests RED ("axe global absent after navigation"); no component test infra exists, so UI regressions are unguarded [Audit F1, F11] | ❌ RED / UNVERIFIABLE — 2026-12-12: FIXED, suite green at `9e77585` (874/870/0/4); hook + summary surfaces covered, twist outstanding (AUDIT-RESULTS items 3–4) |
| 10 | V1 non-goals honored: no accounts, no paywall, no notifications, no monetization, English-only (`riffle-new-vision.md:36-43`) | No paywall, no signup, no notification prompts observed in the walk; settings/account/admin UI deliberately absent | ✅ ALIGNED |
| 11 | Persona: 10-minute-break scroller, one-handed on a phone in motion-friendly contexts (commute) (`PRODUCT.md:13,79-80`) | Mobile emulation (390×844): no genuine layout breakage — only intentional snap-scroll containers overflow [Audit F13]. Share OS-sheet and thumbs-down UI consequence not confirmable headless (verification-limited, not a defect) [Audit surfaces 6, F10] | ✅ MOSTLY WORKING |

**Bottom line:** the interaction shell the vision describes is genuinely built and works. What does not work is (a) the *conversion* the product exists for — nobody goes deep, and the instrumentation can't currently explain why — and (b) the *supply* that would make depth and "endless" plausible. Both are visible in the product's own live telemetry.

---

## 3. Current-State Findings

Confirmed findings from the codebase/running-app audit at 98b5e26 (live API probes + headless-browser UI walk + full test run). Full detail in the audit artifact (§7). Severity per the audit; status CONFIRMED unless noted.

| ID | Finding | Evidence | Severity |
|----|---------|----------|----------|
| F1 | `npm test` RED at this commit: 814 run / 783 pass / **27 fail** / 4 skip, exit 1. All failures in the browser/a11y harness suite ("axe global absent after navigation; the page was never graded"); suite takes >13 min. Repo rule: never proceed on red. | `/tmp/riffle-test-audit.log` tally line; `tests/a11yGate.test.ts` et al. | High |
| F2 | Media gap-fill loop yields nothing: **0 of 30** attempted slots filled, 30 empty; demand queue grew 258→264 during the audit hour. Every unserved media request accumulates. | `GET /api/feed/health` + `GET /api/media/gaps` (live, 2026-12-11 17:32Z) | High |
| F3 | Six internal/ops GET endpoints unauthenticated: `/api/sourcing/review-queue` (**545KB** candidate content), `/api/reported-media` (42KB internal URLs), `/api/telemetry/metrics`, `/api/media/coverage`, `/api/media/gaps`, `/api/feed/review-queue`. POST counterparts require `ADMIN_API_KEY`; the GETs do not. | `server.ts:791, 818, 832, 1384, 1562, 1579`; live curl probes | Medium |
| F4 | Telemetry integrity: `deckCompleted=624` vs `deckOpened=99` (rate 6.3×); `shareLandingDeepRate=0.98` vs overall `deeperActionRate=0.013`. Funnel definitions/instrumentation inconsistent; no metric versioning. | Live `GET /api/telemetry/metrics`; `PRODUCT.md` "Operating Context" | Medium (numbers CONFIRMED; root cause SUSPECTED) |
| F5 | Two parallel content pipelines (TS `server/sourcing/*` + Python `riffle-pipeline/`, 11 modules). Python pipeline's publish dir is **empty** and no loop process runs despite `RIFFLE_LOOP` defaulting ON in dev; docs note the child is never restarted after it exits. | `ls riffle-pipeline/out/riffle` (empty); `ps aux`; `server.ts:362-387` | Medium (state CONFIRMED; cause SUSPECTED) |
| F6 | Three persistence backends + dead auth layer: Postgres (Drizzle), Firestore blocklist (leftover AI-Studio Firebase project `smartscroll-513413`), JSON file mode; `src/firebase.ts` exports `getAuth` that **nothing uses**. | grep `getAuth\|signIn` outside `firebase.ts` = 0 hits; `src/services/mediaSuppression.ts:371` | Medium |
| F7 | God files: `server.ts` 1,789 ln; `App.tsx` 1,468; `RiffleMediaViewer.tsx` 1,424; `FeedContainer.tsx` 1,048; `TopicRow.tsx` 759; `NarrativeHookCard.tsx` 676. | `wc -l` | Medium |
| F8 | Lint: 0 errors / 51 warnings (matches documented baseline); typecheck clean. | `npm run lint`, `npm run typecheck` | Low |
| F9 | Duplicated menu components: `CardMoreMenu.tsx` (164 ln) and `CardOverflowMenu.tsx` (288 ln) both live and both imported. | grep imports | Low |
| F10 | Save click fires `POST /api/bookmarks` **before** `device-handshake` (works, but wastes a round-trip and depends on retry). Separately, 2 `/api/media/failure` events fired during ordinary browsing with no visible impact — failure reporting may be noisy. | `performance.getEntriesByType('resource')` in audit browser session | Low (behavior CONFIRMED; impact SUSPECTED) |
| F11 | No frontend component test infrastructure (no testing-library/vitest/jsdom); all UI verification rides on the browser-gated a11y suite — exactly what fails (F1). UI regressions effectively unguarded. | `package.json` devDependencies; `tests/` inventory | Medium |
| F12 | Live product funnel (context, not a defect): 652 devices, 665 sessions, 11,470 impressions, `hookViewed3s` 3.2%, `firstVisitDeckOpenRate` 5.8%, TTFC p50 ≈1.0s; depth conversion near-zero outside share landings. | Live `GET /api/telemetry/metrics` | Info |
| F13 | Mobile (390×844 emulation): only horizontally-overflowing elements are the intentional snap-scroll deck containers; no genuine layout breakage. | CDP device-metrics emulation + scrollWidth audit | Info (negative result) |
| F14 | Environment note: main checkout (same commit) carries uncommitted deletions of `docs/v2/*` and an AGENTS.md modification; the audited worktree is clean. | `git status` in both trees | Info |

**Status update (2026-12-12, per finding — detail in `docs/AUDIT-RESULTS.md`):** F1 FIXED (suite green at `9e77585`: 874 run / 870 pass / 0 fail / 4 skip, tally-guarded); F2 PARTIAL (root causes ticketed; repairs `5ff33df`, `78381c3`, `7a7ab09`, `e462a3f` landed; fills > 0 still undemonstrated post-deploy; two investigation tickets OPEN; first post-repair supply datapoint — the 2026-12-12 prod backfill attached 12 of 25 victim-cohort topics, DB-verified, board t_8005c6a8); F3 FIXED (five of six GETs gated — `server.ts:794, 821, 1392, 1570, 1587`; `/api/reported-media` a deliberate, code-documented exception, pinned by `tests/adminGetGate.test.ts`); F4 PARTIAL (`METRICS_VERSION = 2` + anomaly reconciliation landed at `server/analyticsStore.ts:28, 915-916`; deckCompleted/deckOpened semantics alignment deferred pending an owner decision); F9 sub-claim stale (CardOverflowMenu is now production-orphaned — zero importers outside tests); F10 FIXED (handshake ordered before the save mirror, `src/services/bookmarkService.ts`); F11 PARTIAL (render coverage for hook + summary surfaces in `tests/feedDeckSurfaceRender.test.ts`; StatementTwistCard outstanding). F5–F8 and F12–F14 unchanged at this sync.

**Feature-bloat observations (relative to the two PRODUCT.md personas):** ~20 operator env knobs (7 `FF_*` flags, per-source media kill switches, 6 `RIFFLE_LOOP_*` vars; `.env.example` 150+ lines); archive machinery chasing a 1,000-topic target (5,973 archive slides) while the live pool serves 130 cards and depth conversion is ~0; an admin API with no consumer and no UI (review queues are raw JSON, one 545KB); heavy share payload (html2canvas PNG + qrcode) for a Web-Share-first flow; duplication (two menus, two pipelines, three persistence backends, dead Firebase Auth).

---

## 4. Competitive Landscape

**How the set was chosen:** the repo names no competitors (`docs/hermes/03-competitor-feature-ux-research-plan.md` lists research angles only; its "which competitors does the owner consider real?" question was never answered). Each benchmark fell back to a ranked category survey; benchmarks B and C independently produced the same ordering (#1 WikiScroll, #2 WikTok, #3 WanderWiki), so the A/B/C set is coherent. If the owner has different real competitors in mind, this set should be revisited (see §6, A14).

### 4.1 Competitor A — WikiScroll (wikiscroll.app; iOS + Android, indie dev Burak Köse)

- **Positioning:** "The Wikipedia app that feels like TikTok" — doomscroll redirection, anti-algorithm ("No algorithm learning how to keep you angry") [A §1; https://wikiscroll.app/].
- **Features:** random + For You feeds, related-article chaining, in-app linked words, On This Day timeline, 20+ reading languages, Home Screen widgets, save/share; search only arrived Nov 2026 (v1.3.0) after 9 months without it [A §2].
- **Pricing:** free tier with an **unpublished daily cap** (user-reported); IAPs Weekly $4.99 / Yearly $24.99 / Lifetime $39.99 ($24.99 discounted) — expensive for the category [A §4; App Store listing].
- **Sentiment:** 20 US ratings, 3.75 avg; praise for "stopped doomscrolling" and design; the review-killers are an **instant non-dismissible paywall** at launch (1★ "steel wall… fire extinguisher on the wall") and **"An AI summary of Wikipedia pages w no sources"** (3★, 2026-10-17 — the most Riffle-relevant complaint in the category) [A §5].
- **Admitted gaps:** no offline reading ("WikiScroll has no answer to it" — their own comparison page), no iPad [A §2].
- **Notable pattern:** review-driven shipping — a critical 4★ reviewer's requests shipped in v1.3.0 and the review was edited to 5★ [A §3].

### 4.2 Competitor B — WikTok (wiktok.io; web/PWA, solo UK dev; free)

*Name-collision warning: wiktok.io is distinct from ≥4 other "WikiTok/WikTok-for-Wikipedia" projects, including the viral Isaac Gemal WikiTok (HN 1,459 pts); the benchmark includes a disambiguation table [B §0].*

- **Positioning:** "All of Wikipedia, rebuilt around you" — personalized swipe feed with swipe-left/right preference learning; anonymous session-ID learning without accounts [B §1, §3].
- **Features:** News/Popular/For You tabs, AI summary mode (Gemini), full reading view, Listen mode (TTS, chapters, sleep timer), **Journeys** (step-by-step curated paths), **Infinity** (3D map of 6M+ articles), account-gated friends/chat/reading-list/XP/streaks [B §2].
- **Content model:** "WikTok shortens and rearranges" Wikipedia text under CC BY-SA; AI summaries replace article openings; honest AI disclaimer on the product page; **no verbatim guarantee, no per-asset attribution UI on cards** [B §2, §6.1, §6.3].
- **Pricing:** free, no tiers, no ads; solo operator; monetization unverifiable — do not guess [B §4].
- **Sentiment:** **zero direct user-review footprint** (HN/Reddit/Wayback/PH all negative results — documented, not invented); substitute evidence is category-level quotes from namesakes, whose top recurring complaint is **depth leaving the feed** ("TikTok works because you don't need to leave the feed" — HN, 1,459-pt thread), plus a real minority distrust of AI-processed Wikipedia ("AI voice", "enshitifying Wiki knowledge") [B §5].
- **Trust smells:** "[YOUR FULL NAME]" placeholders in live terms/privacy; account deletion only by email; gamification (streaks/XP) that contradicts the calm tone Riffle targets [B §3].

### 4.3 Competitor C — WanderWiki (lagerland.app/apps/wanderwiki; iOS, one-person Finnish studio)

- **Positioning:** "Explore Wikipedia, one idea at a time" — calm, finite, anti-feed; "for people who read Wikipedia for fun"; explicitly anti-engagement ("Session length is the one number where I want WanderWiki to come in below the competition") [C §1, §6.5].
- **Features:** random + 16 topic-deck browse, For You via explicit on-device interest tags, Today in History (premium), 3 "Where next" related chips, full-article reader, Listen, saved-article offline download, 5 widgets, Control Center/Siri loops, streaks + gentle daily notification; 32 editions; "Data Not Collected" privacy label [C §2].
- **Pricing:** freemium — free 20 articles/day; Premium $1.99/mo, $8.99/yr, $24.99 lifetime; pivoted from a ~$3/mo subscription-only after a Mar-2026 Reddit pricing backlash (pivot causation labeled INFERRED) [C §4].
- **Sentiment:** thin pool (~3 ratings lifetime; App Store shows no overview); ~8 Reddit data points dominated by **price resistance** ("3 $? Are you nuts?", "PER MONTH!!!", "wikipedia is free") [C §5].
- **Gaps for Riffle:** no narrative curation (raw picture + opening lines), no accuracy/safety labeling, no attribution UI, shallow depth model, 20/day cap meters the core gesture, no sync/Android/web [C §6].
- **Tension flag for the owner:** WanderWiki's account-free habit recipe (streaks, gentle daily notification, widgets, weekly recap) demonstrably exists and is framed as calm — this collides with Riffle V1's no-notifications non-goal and should be revisited rather than silently ignored [C §6.9].

### 4.4 Cross-competitor synthesis

**Table stakes (everyone in the cluster does it; shipping these is entry, not differentiation):**

| Table-stakes capability | Evidence |
|---|---|
| Wikipedia content as an instant swipe feed, no signup required | [A §3; B §3; C §3] — all three market zero-friction anonymous start |
| Save/like + a personal library | [A §2; B §2; C §2] |
| Some depth affordance (related articles / reading view / journeys) | [A §2; B §2; C §2] |
| At least one return-loop mechanic (widget, notification, streak) | [A §2; B §2; C §2] |
| Audio read-aloud (emerging) | [B §2; C §2] |
| Free entry point; paid tier only for "more" | [A §4; B §4; C §4] |

**Where all of them are weak — Riffle's wedge:**

| Shared weakness | Evidence (all three competitors) | Riffle asset that answers it |
|---|---|---|
| **No narrative curation** — single-article cards only; nobody builds multi-card story arcs | [A §6.1; B §6.2; C §6.1] | Deck format (hook → facts → takeaway → related) — vision's core differentiator (`riffle-new-vision.md:163`) |
| **Sourcing/attribution invisible** — AI summaries or rewritten text without visible provenance; the category's loudest complaint | "AI summary… w no sources" [A §5]; "shortens and rearranges" [B §2]; no attribution UI [C §6.3] | Verbatim-sourced, authenticity-gated content + per-asset license-verified media (`VISION_LATEST.yaml:8-10`) |
| **Depth leaves the feed** — the #1 recurring category complaint; depth = leaving to Wikipedia | HN quotes [B §5b(3,4)]; shallow 3-chip model [C §6.4] | Destination-not-gateway design + DCR bet (`PRODUCT.md:18`) |
| **No content-safety labeling** — contested topics served without context | checked across all listings/FAQs [A §6.7; C §6.2] | Content notes + myth/disputed labels + no-graphic-imagery rule (`VISION_LATEST.yaml:15`) |
| **Offline/commute absent** (or only saved articles) | WikiScroll admits none [A §6.4]; WikTok web/PWA none [B §6.6]; WanderWiki saves full text of *saved* articles only [C §2] | Commute is the named primary scene (`PRODUCT.md:36,79-80`); offline-capable decks unclaimed |
| **Monetization friction as review-killer** — paywalls and opaque caps generate the category's worst reviews | [A §3, §5; B §5b; C §5] | Zero-friction anonymous access already built; if monetizing later, sell depth not access, publish limits [A §6.3] |
| **Gamification vs. calm is unresolved** — WikTok ships streaks/XP; WanderWiki caps the core gesture to stay "calm" | [B §6.4; C §6.5, §6.7] | "Rest without regret… learning without homework feel" (`PRODUCT.md:71`) — own the calm-*and*-deep position |

---

## 5. Recommendations

Impact/Effort scale: H/M/L. Every row traces to an audit finding [Audit F#], a cited competitor claim [A/B/C §x], or a vision-doc citation; assumption-dependent rows carry a ⚠ flag to §6. Ranked within each group. **Status (2026-12-12): QW2 FIXED · QW1, QW3, SD2 PARTIAL · QW4, SD1, SD3–SD5 not started · DC1–DC5 owner decisions recorded, implementation not started (the owner triggers each manually). Per-item evidence: `docs/AUDIT-RESULTS.md`. Rows below keep their original approval-time text; dated status notes are appended to each row's Evidence/Source cell.**

### 5.1 Quick Wins (High Impact, Low Effort)

| # | Recommendation | Category | Impact | Effort | Rationale | Evidence/Source |
|---|----------|----------|--------|--------|-----------|------------------|
| QW1 | Fix funnel-telemetry definitions so DCR and the funnel are trustworthy (align `deckCompleted`/`deckOpened` semantics, reconcile the `shareLandingDeepRate` anomaly, add metric versioning) | Measurement integrity | H | S | The north star is currently unmeasurable; every other decision (including SD1) depends on trustworthy numbers. `PRODUCT.md:22` already admits no metric versioning. | [Audit F4, F12]; `PRODUCT.md:18-22` ⚠A1 (root cause suspected, not confirmed) — **Status 2026-12-12: PARTIAL**: `METRICS_VERSION = 2` + anomaly reconciliation landed (`9e77585`; `server/analyticsStore.ts:28, 915-916`); deckCompleted/deckOpened semantics alignment deferred pending an owner decision (AUDIT-RESULTS item 1) |
| QW2 | Require auth on the six unauthenticated internal GET endpoints (mirror the `ADMIN_API_KEY` gate the POST counterparts already use) | Security hygiene | H | S | 545KB of internal sourcing content and internal ops stats are publicly readable today; the fix is the gate that already exists on the write side. | [Audit F3]; `server.ts:791, 818, 832, 1384, 1562, 1579` — **Status 2026-12-12: FIXED**: five of six GETs gated (`server.ts:794, 821, 1392, 1570, 1587`); `/api/reported-media` a deliberate, code-documented exception; pinned by `tests/adminGetGate.test.ts` (AUDIT-RESULTS item 2) |
| QW3 | Repair the browser/a11y test harness so `npm test` returns green, and add minimal component-test coverage for the feed/deck surfaces | Quality gate | H | S | 27/814 tests fail on one harness-level failure mode; the repo rule forbids proceeding on red, and with F11 there is otherwise no UI regression guard. | [Audit F1, F11]; `AGENTS.md` "Never proceed on red Preflight" ⚠A2 (harness cause assumed, not root-caused) — **Status 2026-12-12: PARTIAL**: suite green at `9e77585` (874 run / 870 pass / 0 fail / 4 skip, tally-guarded); render coverage landed for hook + summary surfaces; StatementTwistCard outstanding (AUDIT-RESULTS items 3–4) |
| QW4 | Surface the sourcing story: make the existing per-card attribution/licensing UI more visible and add honest "curated deck" coverage copy (curation framing, not starvation framing) | Positioning / trust | H | S | Media attribution already ships (cheapest possible wedge); the category's loudest complaint is missing sources, and users churn when small pools read as starvation but tolerate them as curation. | [Audit surface 4]; [A §6.2, §6.6]; [B §6.3]; [C §6.3] — **Status 2026-12-12: not started** (no implementation observed at sync) |

### 5.2 Strategic Differentiators (High Impact, High Effort)

| # | Recommendation | Category | Impact | Effort | Rationale | Evidence/Source |
|---|----------|----------|--------|--------|-----------|------------------|
| SD1 | Make depth conversion real and visible: end-of-deck related-topic trail + dive-deeper as the primary post-deck CTA, then re-measure DCR against the 40% discovery hypothesis | Depth / conversion | H | M–H | Two of six credited depth actions have **zero** lifetime events; the category's #1 complaint is depth leaving the feed — Riffle's deck→dive chain is the structural answer, but it has never been proven to convert. | [Audit F12, F4]; [B §5b(3,4), §6.2]; `PRODUCT.md:13,18`; `riffle-new-vision.md:76` ⚠A1 (must follow QW1 to be measurable) — **Status 2026-12-12: not started** |
| SD2 | Fix content supply: diagnose and repair media gap-fill (0/30 filled, queue growing), then grow servable topics toward the ~1,000 promise using one pipeline (see DC1) | Content supply | H | H | "Endless" is not currently true (130-card pool); every unserved media request accumulates; the depth bet cannot convert on a cold pool. | [Audit F2, F12]; `riffle-new-vision.md:102`; `docs/v2/v1-gap-audit-and-plan.md:7-9,69` (107→392 servable) ⚠A3 (gap-fill root cause unknown), ⚠A10 (re-measure servable count) — **Status 2026-12-12: PARTIAL**: root causes ticketed (`specs/bugs/BUG-2026-12-11T04-22-00Z__daily-ingest-volume-collapse-dec-5.md` + `specs/bugs/BUG-2026-12-11T12-56-00Z__textdom-surge-nov21-gap-engine-trace-mix.md`, both still OPEN pending an owner fix-or-accept decision) and repairs landed on main (`5ff33df` bounded retries + dead adapters disabled, `78381c3` trace tagging, `7a7ab09` cc-only license fix, `e462a3f` lexical gate removed); retries bounded (`server/mediaGaps.ts`) and the gap queue is observable (`server.ts`). First post-repair supply datapoint: the 2026-12-12 prod backfill attached 12 of 25 victim-cohort topics (48% hit rate; all 12 writes DB-verified; youtube slide-0 43→50, introVideo 203→211 — board t_8005c6a8) — but a gap-fill fills > 0 pass is still undemonstrated (AUDIT-RESULTS item 5). Growing servable topics toward ~1,000 not started |
| SD3 | Complete the sourcing wedge as a product surface: verbatim-provenance display + myth/disputed/content-note labels on every slide + per-asset attribution badges, consistently across all card types | Trust / sourcing | H | M–H | Uncontested: no competitor in the survey shows per-card source attribution, verbatim guarantees, or authenticity labeling — while the category's most recent substantive complaint is exactly this. Riffle's rules already exist in vision docs; this makes them visible. | `VISION_LATEST.yaml:8-10,15`; `riffle-new-vision.md:11,66-68`; [A §6.2, §6.7]; [B §6.1, §6.3]; [C §6.2–6.3] — **Status 2026-12-12: not started** |
| SD4 | Offline-capable decks for the commute scene (PWA caching of served decks, not just saved articles) | Platform | H | H | Offline/commute is admitted-absent cluster-wide (WikiScroll's own comparison page concedes it; WikTok is web-only; WanderWiki covers saved articles only) while commute is Riffle's named primary scene. Unclaimed differentiator. | `PRODUCT.md:36,79-80`; [A §6.4]; [B §6.6]; [C §2] (partial precedent, cited honestly) — **Status 2026-12-12: not started** |
| SD5 | Account-free return loop: an installable-PWA "deck of the day" / home-screen loop, explicitly without notifications per V1 non-goals — pending the owner decision flagged by WanderWiki's working streak/notification recipe | Retention | H | M | The category's only no-account retention mechanics are widgets; a daily curated drop is an open lane. But a direct competitor ships gentle notifications framed as calm — the V1 non-goal should be a conscious choice, not an accident. | [A §6.5]; [C §2, §6.9]; `riffle-new-vision.md:36-43` (no notifications) ⚠A15 (owner decision needed) — **Status 2026-12-12: not started** (owner decision on the notifications tension still open) |

### 5.3 De-scope / Cut (complexity that does not serve the vision)

| # | Recommendation | Category | Impact | Effort | Rationale | Evidence/Source |
|---|----------|----------|--------|--------|-----------|------------------|
| DC1 | Consolidate to ONE content pipeline: retire (or consciously commit to and repair) the idle Python `riffle-pipeline/`; its publish dir is empty and its loop never runs | Simplicity | M | S–M | Two pipelines means double maintenance and two sources of truth for the supply problem SD2 must solve; the Python side is currently dead weight. | [Audit F5]; `server.ts:362-387`; `riffle-pipeline/out/riffle` (empty) ⚠A4 — **Status 2026-12-12: owner decision REPAIR recorded; implementation not started** — `riffle-pipeline/` still present and the `deck:loop`/`deck:once` scripts still point at a missing `.venv/bin/riffle` (AUDIT-RESULTS item 8) |
| DC2 | Remove the dead Firebase Auth layer (`src/firebase.ts` exports, `firebase-applet-config.json`, `firestore.rules`) and decide the Firestore blocklist's fate (migrate to Postgres or justify keeping a 4th… 3rd backend) | Simplicity | M | S–M | Auth code with zero usage plus an AI-Studio-era Firebase project is leftover complexity; three persistence backends is beyond what a solo-dev private demo needs. | [Audit F6]; grep `getAuth\|signIn` = 0 hits — **Status 2026-12-12: owner decision MIGRATE recorded; implementation not started** — the dead `getAuth` export and Firebase config/rules are still present (AUDIT-RESULTS item 9) |
| DC3 | Cut the heavy share payload (html2canvas PNG share-card generation + qrcode) in favor of Web Share + deep-link only | Simplicity | M | S | The deep-link share flow (`/?t=<cardId>`) already works end-to-end; the PNG pipeline is unverified heavy baggage for a Web-Share-first vision. | [Audit surfaces 6–7, bloat notes]; `riffle-new-vision.md:82-84` — **Status 2026-12-12: owner decision KEEP recorded; not cut** — conscious keep of the PNG share payload; rationale to be documented at closure (owner decisions blockquote above; AUDIT-RESULTS item 10 confirms html2canvas + qrcode still present) |
| DC4 | Merge the duplicated menu components (`CardMoreMenu` + `CardOverflowMenu` → one) | Simplicity | L | S | Two live menu components with identical purpose; pure maintenance tax. | [Audit F9] — **Status 2026-12-12: owner decision DELETE recorded; implementation not started** — `CardOverflowMenu` is now production-orphaned (zero non-test importers), so the fix is a simple delete + two test-reference updates (AUDIT-RESULTS item 11) |
| DC5 | Trim the operator surface until public beta: consolidate ~20 env knobs, and defer the no-consumer admin API (curate/refresh/gap-run/chapter-hydrate) or give it the smallest viable UI before scaling it | Simplicity | L | S | An operator surface this large contradicts "reach the best possible design before a public beta"; admin endpoints have no observed usage and one review queue is a 545KB raw JSON dump. | [Audit bloat notes, F3]; `PRODUCT.md:35`; `SCOPE_LATEST.yaml:119` — **Status 2026-12-12: owner decision TRIM & PRUNE recorded; implementation not started** — `.env.example` still 155 lines and all admin endpoints still present with 0 client callers (AUDIT-RESULTS item 12) |

---

## 6. Assumptions & Open Questions

Everything below is **not** confirmed by code or a source. No item here is presented as fact in §1–§5; rows in the recommendations table that depend on an assumption carry a ⚠ flag to the corresponding item.

**From the codebase audit:**
- **A1** — F4's root cause is SUSPECTED, not confirmed: either completions are double-counted or the two events measure different things. QW1's "S" effort assumes a definitional/instrumentation fix; if it requires re-architecting the telemetry queue, effort rises.
- **A2** — F1's single failure mode ("axe global absent after navigation; the page was never graded") suggests a harness/environment cause, but it was not root-caused. QW3's "S" effort assumes a harness-level fix.
- **A3** — F2's gap-fill failure root cause is unknown (supply exhaustion? upstream API limits? scheduling?). SD2's effort is a placeholder pending diagnosis. *(Update 2026-12-12: diagnosis landed — root causes identified and ticketed 2026-12-11: daily-ingest volume collapse (`specs/bugs/BUG-2026-12-11T04-22-00Z__daily-ingest-volume-collapse-dec-5.md`) and the Nov 21 text_dominant trace-log surge (`specs/bugs/BUG-2026-12-11T12-56-00Z__textdom-surge-nov21-gap-engine-trace-mix.md`); both remain OPEN pending an owner fix-or-accept decision. Bounded-retry and observability repairs merged (`5ff33df`, `78381c3`, `7a7ab09`, `e462a3f`), but item 5 is PARTIAL — fills > 0 undemonstrated post-deploy. See `docs/AUDIT-RESULTS.md` item 5.)*
- **A4** — F5's "child never restarted after it exits" cause comes from repo docs, marked SUSPECTED by the audit.
- **A5** — F10's bookmark-before-handshake impact is SUSPECTED (it works via retry; cost is one wasted round-trip). No recommendation depends on it.

**From the vision brief (open questions that bear on this report):**
- **A6** — No numeric beta-success targets exist anywhere (only the 40% first-visit deck-open *hypothesis*; observed 5.8%). "What number defines beta success?" remains unanswered — SD1's success bar is therefore undefined until the owner sets one.
- **A7** — ADR-0003's 0.05 source-click ranking weight: implementation status in `server/qualityScore.ts` unknown as of the ADR. Unverified here.
- **A8** — Stale glossary: `specs/product/GLOSSARY_LATEST.yaml:22` still says "zero dwell-time weight", contradicting ADR-0003 (dwell = 0.2 calibrated). Doc-hygiene item, not a recommendation.
- **A9** — No user research artifact exists (`PRODUCT.md:63`: user feedback exists only as informal private-demo conversations, none recorded). Every persona claim in §2 is therefore unvalidated by users.
- **A10** — Servable-topic count has drifted across measurements (gap audit: 107→392 servable; this audit: 130-card pool / 614 active). Re-measure before committing to any supply target in SD2. *(Update 2026-12-12: SD2 still carries no numeric supply target and no re-measurement has been recorded since the audit. The only dated supply datapoint since is the 2026-12-12 prod backfill (12 of 25 victim-cohort topics attached, DB-verified; board t_8005c6a8) — a gap-attachment run, not a servable-count measurement. Re-measure (e.g. `GET /api/feed/health`) and record the count with its date before setting any target.)*

**From the competitor benchmarks:**
- **A11** — WikiScroll's exact free-tier daily cap is user-reported only; never published. Do not quote a number.
- **A12** — WikTok (wiktok.io) has **zero** direct user sentiment (documented negative result). Its benchmark value is feature/UX observation plus category-level quotes from *different* products, clearly labeled as such in the source report.
- **A13** — WanderWiki's sentiment pool is ~3 ratings; its subscription→freemium pivot causation is INFERRED (developer never states it); revenue/downloads are private; the AI-summary feature is single-vendor-source.
- **A14** — The competitor set itself is a fallback construct: the repo names no competitors, so A/B/C were chosen by ranked category search (cross-checked between benchmarks B and C). The research plan's owner question "Which competitors does the owner already consider real?" is still open — if the owner names different rivals, §4 and the wedge rows should be re-run against them.
- **A15** — Monetization is a V1 non-goal and the vision is silent beyond V1; no recommendation assumes a business model, and SD5 in particular encodes a tension (no-notifications non-goal vs. a competitor's working calm-notification loop) that needs an explicit owner decision.
- **A16** — Android sentiment was excluded from the benchmarks (JS-rendered store pages, not extractable); category sentiment skews iOS/web.
- **A17** — Riffle has no public traction data beyond private-demo telemetry (652 devices). All competitive statements in §4 are about features/positioning/sentiment, never about market share or user counts.

---

## 7. Sources

### Upstream deliverables (inputs to this synthesis)

| Deliverable | Location | Integrity |
|---|---|---|
| Codebase/running-app audit (t_6510ede4) | `/Users/ashzade/.hermes/kanban/attachments/t_6510ede4/riffle-audit-inventory-t_6510ede4.md` | sha256 5f6f75596730c01696768dfda043a9422d94943a056d3ffdcdf059d94454b355; audited commit 98b5e26 |
| Vision brief (t_f9db2f95) | Kanban comment, 12:42 run, on card t_f9db2f95 | Citations spot-checked verbatim at 98b5e26 by the authoring worker |
| Competitor A — WikiScroll (t_d97019b2) | `/Users/ashzade/.hermes/profiles/riffle-ops/cache/scratch/comp-research/competitor-a-wikiscroll-benchmark.md` | sha256 21dadfb89dbd77cfcc683ad64da5bafae3f3f0f2223a9025b5dd78b9a7b188ba |
| Competitor B — WikTok (t_a98f225d) | `/Users/ashzade/.hermes/profiles/riffle-ops/cache/scratch/competitor-b-wiktok-benchmark.md` | sha256 eaf1b610dbde54d89f524feef827d80359a57aaaab6e6a23f7d0cee8c13d6091 |
| Competitor C — WanderWiki (t_f527dbad) | Kanban comment 47 on card t_f527dbad; file copy `/Users/ashzade/.hermes/profiles/riffle-ops/cache/scratch/competitor-c-wanderwiki-benchmark.md` | sha256 7e02a5d9499b269da02c73b2573b42a09cc644c349462dd1838e633207fc1a1c (verified 2026-12-11); board attachment upload failed — comment 47 is canonical |

### Repo files cited (paths at commit 98b5e26 unless noted)

`PRODUCT.md` · `specs/product/VISION_LATEST.yaml` · `specs/product/SCOPE_LATEST.yaml` · `specs/product/GLOSSARY_LATEST.yaml` · `docs/v2/riffle-new-vision.md` · `docs/v2/v2-feedback.md` · `docs/v2/v1-gap-audit-and-plan.md` · `docs/v2/phases/phase_4_reader_experience_chapter_keep_reading_retired_landing.md` · `docs/v2/phases/phase_5_related_topics_rabbit_hole_device_only_bookmarks.md` · `docs/hermes/03-competitor-feature-ux-research-plan.md` · `specs/adr/ADR-0003-ranking-signal-policy.md` · `specs/adr/ADR-0006-intro-cadence.md` · `specs/adr/ADR-0007-deck-size-numbers.md` · `server.ts` · `server/telemetryQueue.ts` · `server/deckPipeline/buildLoop.ts` · `src/App.tsx` · `src/firebase.ts` · `src/services/mediaSuppression.ts` · `src/components/cards/IntroCard.tsx` · `src/components/RetiredLandingCard.tsx` · `riffle-pipeline/` · `.env.example` · `package.json` · `tests/` · `AGENTS.md` · `specs/state.yaml`

### Competitor URLs (as fetched 2026-12-11)

**WikiScroll (A):** https://wikiscroll.app/ · https://wikiscroll.app/compare/best-wikipedia-scroll-apps-iphone/ · https://wikiscroll.app/compare/wikiscroll-vs-wikipedia-app/ · https://apps.apple.com/us/app/wikiscroll-scroll-learn/id6742419984 · https://burakkose.me/apps/wikiscroll/ · https://play.google.com/store/apps/details?id=com.wikiscroll · iTunes lookup + customerreviews RSS APIs (US/GB/DE/TR storefronts)

**WikTok (B):** https://wiktok.io/ · https://wiktok.io/about · https://wiktok.io/explore · https://wiktok.io/login.html · https://wiktok.io/terms · https://wiktok.io/privacy · https://wiktok.io/contact · https://wiktok.io/infinity · https://news.ycombinator.com/item?id=42936723 (viral WikiTok, 1,459 pts) · https://news.ycombinator.com/item?id=42998171 · https://news.ycombinator.com/item?id=46557029 · https://news.ycombinator.com/item?id=36028940 · https://www.reddit.com/r/wikipedia/comments/13u0qhb/ · https://www.reddit.com/r/technology/comments/1iqsa41/ · https://hn.algolia.com/api/v1/search?query=wiktok&tags=story (zero-hit negative result)

**WanderWiki (C):** https://lagerland.app/apps/wanderwiki/ · https://lagerland.app/ · https://lagerland.app/alternatives/wikipedia-app/ · https://apps.apple.com/us/app/wanderwiki-swipe-to-discover/id6758459119 · https://lagerland-apps.github.io/journal/reading-without-a-feed · https://lagerland-apps.github.io/alternatives/wikiscroll · https://lagerland-apps.github.io/alternatives/wikiwand · https://lagerland-apps.github.io/alternatives/kiwix · Reddit via pullpush archive API: 1s5w2om · 1rqsx5m · 1rmhukz · 1s9psnj (snippet only) · https://hn.algolia.com/api/v1/search?query=WanderWiki (zero-hit negative result)

**Category demand signals:** https://news.ycombinator.com/item?id=46850803 (xikipedia Show HN, 441 pts) · https://daringfireball.net/linked/2025/02/12/wikitok (Gruber critique) · https://arstechnica.com/gadgets/2025/02/new-wikitok-web-app-allows-infinite-tiktok-style-scroll-of-wikipedia/

**Live telemetry (Riffle, private demo):** `GET /api/telemetry/metrics`, `GET /api/feed/health`, `GET /api/media/gaps` on the dev instance at 98b5e26, probed 2026-12-11 (read-only GETs).

---

**PARTIALLY IMPLEMENTED — the owner-approved audit-fix subset landed 2026-12-11/12; the remaining §5 rows await owner approval or the recorded owner triggers (DC1–DC5).**

*This report created 2026-12-11 by riffle-ops (task t_42f60553). Read-only compliance at creation: no file other than this AUDIT_REPORT.md was created or modified; no recommendation herein had been implemented at that time. Updated 2026-12-12 by riffle-ops (task t_816cf2a2) to sync status with the implemented changes — docs-only edit to this file; the §2–§4 audit-time narrative is preserved as the point-in-time snapshot at `98b5e26`.*