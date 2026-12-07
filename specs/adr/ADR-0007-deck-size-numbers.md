# ADR-0007 — Deck-size numbers: which cap governs which layer

Status: Accepted | Date: 2026-12-07 | Story: audit finding C5 (`docs/hermes/04-documentation-analysis.md`); owner ruling recorded directly (no epic) | Supersedes: — (corrects the deck-bounds line in `PRODUCT.md`; the phase 2 plan's 5–8 target is noted as superseded-by-history, not amended)

## Context — what was true in the repo when this decision was recorded

Audit finding C5: five deck-size numbers across the docs, and the canonical one
(`PRODUCT.md`: "deck capped at 19 fact cards + hook + summary") matched no
constant, test, or data state anywhere in the repo.

The numbers measure different layers, verified at the commit this ADR lands on:

- **App-chunked decks (the only real cap):** vision §5.2 — fact cards "at least
  5 per topic, usually 5–10" (`docs/v2/riffle-new-vision.md:66`). Enforced:
  `MIN_FACTS = 5` floor at every build/publish/serve gate and `MAX_FACTS = 10`
  hard cap (`server/textUtils.ts:16-23`), trim in `standardizeFacts`
  (`server/textUtils.ts:139`); pinned by `tests/deckPipeline.test.ts` —
  "pool cleanup keeps a curated deck whole; it used to trim it to the app cap"
  asserts an unmarked card trims to ≤ `MAX_FACTS`.
- **Pipeline decks (a target, pipeline-side):** 12–30 cards
  (`docs/v2/riffle-deck-pipeline.md:53`, `docs/v2/riffle-spec-concise.md:36`,
  `riffle-pipeline/src/riffle/prompts/quality.v1.md:10`); config
  `cards.target_min_cards: 12` / `target_max_cards: 30`
  (`riffle-pipeline/config/default.yaml:86-87`), publishing floors 8 / 5
  (`default.yaml:132,135`; `riffle-pipeline/src/riffle/deck/validate.py:448-455`,
  `riffle-pipeline/src/riffle/deck/repair.py:430`).
- **Imported decks (whole, exempt):** a pipeline-published document rides into
  the app untrimmed via the provenance marker — a 28-card document rendered 13
  slides without the marker and 29 with it
  (`docs/v2/riffle-deck-app-bridge.md:49-80`). The app cap above never applies
  to it.
- **The phase 2 plan's 5–8**
  (`docs/v2/phases/phase_2_content_ingestion_narrative_ordering_strict_safety.md:4,28-31`)
  is a planning-stage target that the 5–10 standardization overtook; it never
  became a constant.

**The "19" is an inherited figure that cannot be reproduced.** First appearance:
`fc4104f` (2026-11-12, "updated prd.md to match app, added recommendations from
claude") — but at that commit no fact-count cap existed in code, and the
pool's largest deck held 10 facts (verified against `data/contentPool.json` at
`fc4104f`). The 5–10 standard (`MIN_FACTS`/`MAX_FACTS`) landed the same evening
(`1f0f0de`). `PRODUCT.md` (created 2026-11-24, `81a2117`) carried "19"
forward; `docs/hermes/README.md` and the test matrix inherited it from there.
Per this directory's rule, the figure is not repeated as policy below. The test
matrix was the live hazard: it required "deck cap 19 … (20th fact rejected)",
which fails against `MAX_FACTS = 10` — the 11th fact is rejected.

Owner ruling, 2026-12-07: PRODUCT.md is the wrong side; correct the docs to
state the layers. No code change.

## Decision

Deck size is governed per layer, and no single "deck cap" exists: app-chunked
decks carry **5–10 fact cards** (5 floor, 10 hard cap, enforced and
test-pinned); pipeline-published decks carry **12–30 target cards** and ride
into the app **whole**, exempt from the app cap via the provenance marker.
`PRODUCT.md`'s deck-bounds line is corrected to say so, and the two derived
docs are corrected with it.

**In scope:**

- The deck-bounds line in `PRODUCT.md` §Capabilities and Constraints (corrected with this ADR).
- `docs/hermes/README.md` and `docs/hermes/02-test-edge-case-matrix.md` — the two docs that inherited the "19".
- `docs/hermes/04-documentation-analysis.md` — C5 marked resolved.
- This ADR, recording the ruling so the phantom cap cannot be re-litigated from the stale docs.

**Out of scope:**

- `MIN_FACTS`/`MAX_FACTS` and their gates/trim (`server/textUtils.ts`) — confirmed as shipped, not modified.
- Pipeline card-count config (12/30 target, 8/5 floors) — confirmed as shipped.
- The provenance-marker exemption and its tests — confirmed as shipped.
- The phase 2 plan's 5–8 — a historical execution plan; left as written.

## Consequences

**What must now be true:**

- The canonical docs describe caps per layer: 5–10 for app-chunked decks,
  12–30 whole-ride for pipeline decks. No doc states a single "deck cap" number
  again.

**What is no longer true:**

- The "deck capped at 19 fact cards + hook + summary" claim in `PRODUCT.md` is
  removed. The test matrix's "20th fact rejected" requirement is replaced by
  the real cap (11th fact rejected). Any future work reading "19" as policy
  should follow this ADR instead.

**What is not yet true:**

- Nothing — this records behavior that already ships and is already pinned by
  tests. It is a conformance record, not pending work.

## Alternatives considered

- **Treat "19" as the intended cap; raise `MAX_FACTS` to 19.** Rejected: it
  contradicts the vision's "usually 5–10", would reshape every app-chunked
  deck, and would not govern pipeline decks anyway (they ride whole regardless).
  The figure has no supporting constant, test, or data state at any commit.
- **Annotate without ruling.** Rejected: leaves a wrong cap in the canonical
  doc and a failing-test trap in the test matrix.
