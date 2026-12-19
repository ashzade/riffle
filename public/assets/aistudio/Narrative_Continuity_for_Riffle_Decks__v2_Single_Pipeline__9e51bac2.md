# Narrative Continuity for Riffle Decks (v2: Single Pipeline)

Revises implementation\_plan.md. Same goal, simpler architecture.

## 1. Summary

Readers hit jarring jumps inside decks. In Fountain of Youth, the hook is followed by a card reading “Utnapishtim can only tell him…” with no setup, then by an unexplained Alexander/Qur’an card. v1 fixed this across two pipelines with stronger regex checks. This revision changes three things:

- **One pipeline.** The Python pipeline becomes the only deck builder. The TypeScript app renders decks and no longer builds them.
- **AI selects, code extracts.** An LLM plans the narrative arc and picks sentence ranges by ID. Code slices the exact source text and verifies it. Cards stay strictly verbatim.
- **Regexes are guards, not the judge.** Reference problems (dangling pronouns, cold starts) are judged by an LLM reader-test. Deterministic checks stay narrow and high-precision so they don’t shrink decks.

There are no active users, so there is no migration, audit mode, or saved-card concern. We regenerate every deck from source once the pipeline passes its eval gate.

## 2. Constraints (unchanged from v1)

- Every card is a verbatim Wikipedia quote: 1–3 contiguous sentences from one paragraph.
- No AI-written bridge sentences, paraphrase, or synthesized prose.
- Existing palette, typography (Outfit, DM Sans, JetBrains Mono), 44px touch targets, and 200% zoom behavior stay as they are.

## 3. Should AI extract the text?

Yes, as a selector, not as a writer. The distinction decides whether the verbatim guarantee survives.

| Approach | Continuity | Verbatim guarantee | Verdict |
| :-- | :-- | :-- | :-- |
| A. AI writes or extracts the card text directly | Good | Broken. Models silently trim, merge, and smooth wording. | Rejected |
| B. AI picks sentence IDs and ranges; code slices the text | Good | Kept. Output is source text by construction, and code asserts it. | **Chosen** |
| C. Regex and heuristics only | Weak. Brittle on pronouns, blind to arc. | Kept | Rejected as the primary gate |

Option B gives the model the job it is good at (understanding the arc, spotting that a sentence needs its setup) while code keeps the job it is good at (exactness). It also replaces the fragile pronoun regex with a judgment that understands “him” in context.

## 4. The Single Pipeline

Python. Each deck is built from one pinned Wikipedia revision.

**Stage 0. Ingest.** Parse the article into sections, then paragraphs, then numbered sentences. Every sentence gets a stable ID (`s12`) and knows its `paragraphId` and `sectionTitle`. Skip lists, tables, and non-prose sections.

**Stage 1. Plan (LLM).** The model sees the whole numbered article and returns an ordered arc:

- The hook sentence(s).
- A list of beats. Each beat is `{ sentenceIds: [s12, s13], role: setup | turn | payoff, chapter: n }`.
- Hard rules in the prompt: a beat is 1–3 contiguous sentences from one paragraph. A beat that opens a new chapter must start at the sentence that first names its subject (usually the paragraph’s first sentence). Chapters group beats into one sub-story.

**Stage 2. Extract (code).** Slice the source sentences by ID. Assert the card text equals the concatenated source sentences exactly. Nothing the model writes ever reaches a card.

**Stage 3. Deterministic guards.** Narrow and high-precision only:

- IDs valid, contiguous, same paragraph, no overlaps, no duplicate of the hook.
- Word budget: soft 60 words, up to 85 when the card includes a repair sentence.
- Opening connectives (However, Thus, Subsequently…) must be adjacent: `previous.end + 1 == card.start`. Otherwise fail as `non_adjacent_connective`.
- Cheap pronoun flag: a card whose first sentence contains he/she/him/her/they/them with no capitalized antecedent earlier in the card is marked suspect and sent to the judge. It is not hard-failed. `this`, `that`, `its`, `his`, and `their` are not regex-checked because they are too often determiners or conjunctions.

**Stage 4. Judge (LLM reader-test).** A separate call simulates a reader with zero background. It sees the hook, then each card in order, and sees only what a reader would have seen so far. For each card it returns pass or fail with a reason code: `unresolved_reference`, `cold_start`, `non_adjacent_connective`, `subject_jump`, or `redundant`. It also gives a deck-level verdict on whether the order reads as a coherent arc. Use a different model or prompt from the planner, and a strict rubric, so the judge doesn’t rubber-stamp the planner’s choices.

**Stage 5. Repair (max 2 rounds).** For each failing beat, ask the planner for alternatives constrained to the same paragraph: extend back up to 2 sentences (3 total), or choose a different beat for that story. If no in-paragraph fix exists, drop the beat. If the deck falls below the minimum size (default 6 cards), re-plan with the dropped beats excluded.

**Stage 6. Chapter labels.** Labels must never be invented prose:

1. If the first card of a chapter sits under a new Wikipedia section heading, use that heading (cleaned).
2. Otherwise, if the planner proposes a short label, accept it only if it appears as a substring of the beat’s source text or heading, case-insensitively (for example “Epic of Gilgamesh”). This handles several sub-stories under one heading.
3. Otherwise there is no label.
4. Suppress generic headings (`Detail N`, `Legacy`, `In popular culture`, `Overview`) and any label identical to the article title.

This fixes v1’s composed-label problem. “Alexander Romance & Qur’an” would be rejected unless that phrase exists in the source.

## 5. Data Contract

Additive fields on each card:

- `id`, `text`, `sentenceIds[]`, `sourceStart`, `sourceEnd`
- `paragraphId`, `sectionTitle?`
- `chapterIndex`, `chapterTitle?`, `isChapterStart`
- `role` (`setup`, `turn`, or `payoff`)
- `passed`, `failReasons[]`, `repairs[]`

Store the planner output and judge verdicts with each deck so any deck can be reproduced and debugged.

## 6. App Changes (TypeScript, render-only)

- Remove the app-side deck builder and its reader-test. The feed transform maps pipeline cards to statement cards and carries `chapterTitle` and `isChapterStart` through.
- Reader header shows `CATEGORY · Chapter Title` only when `isChapterStart` is true and a clean title exists. Unboxed text, 11–13px JetBrains Mono, solid Moss `#5B6B61` (about 5.6:1 on white, passes AA). No pills, icons, or accent borders.
- Consecutive cards in the same chapter show no label. The deep-link metadata variant from v1 is dropped to keep the rule simple.
- Cards of 2–3 sentences use the existing generous line-height. Verify no clipping at 390px, 1440px, and 200% zoom.
- Save, More, and the Wikipedia revision link are untouched.

## 7. Verification

- **Golden fixture.** Encode the Fountain of Youth failure as a fixture with recorded planner and judge responses so CI is deterministic. Assert that the bare Utnapishtim card fails the judge, that repair pulls in same-paragraph setup when it exists, that it is dropped or replaced when it doesn’t, and that chapter labels follow the Stage 6 rules.
- **Unit tests.** Slice-and-assert verbatim, paragraph walls, 3-sentence cap, word budget, adjacency rule, label substring rule, generic-label suppression.
- **Live eval set.** About 20 varied articles (legends, biographies, events, science). Track judge pass rate after repair, median deck size versus the current baseline, repair and drop rates, and cost per deck. Spot-read about 10 decks by hand.
- **Ship gate.** Before regenerating everything: at least 95% of cards pass the judge, median deck size not more than 15% below baseline, and zero verbatim-assert failures.

## 8. Rollout

1. Ingest with sections, paragraphs, and sentence IDs, plus the verbatim extractor and its tests.
2. Planner, guards, judge, and repair loop, with the Fountain fixture.
3. Chapter-label resolution and the data contract.
4. App: transform, kicker UI, removal of the TS builder.
5. Run the eval set, tune prompts, pass the ship gate, then regenerate all decks.

## 9. Risks and Open Questions

- **Cost and latency.** Whole-article context plus judge and repair calls per deck. Mitigation: cache by revision ID, use a cheaper model for the judge pass if the eval allows.
- **Climax-only picking.** Planners favor vivid sentences. The new-chapter rule and judge feedback are the counterweight. Watch the drop rate.
- **Setup in the previous paragraph.** Repair is paragraph-bounded by design, so these beats get dropped or swapped. If the eval shows too many drops, consider allowing a 2-sentence beat that spans one paragraph break, flagged for the judge.
- **Section headings are coarse.** Sub-story labels depend on the substring rule, so some chapters will legitimately have no label.
- **Open question: does the app ever need to build decks on demand?** If yes, call the Python pipeline as a service or port the pipeline to TypeScript, but still keep one implementation.
