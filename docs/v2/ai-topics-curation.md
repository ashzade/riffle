# AI topic curation, and what happens when the model is down

One call site in the app talks to Gemini, and only ever to the two flash models:

- `server/aiCurator.ts` — selects and rewrites a card's facts while an article is harvested.

(`server/mediaJudge.ts` once judged image relevance; it never gained a caller and was removed as
dead code — media relevance is decided lexically in `server/mediaQuery.ts`.)

`server/aiModels.ts` is what makes that true: it resolves a name, refuses anything that is not one
of the two, and is asserted against `.env.example` by `tests/aiModels.test.ts` so a config edit
that names a different model fails CI rather than the first reader.

## A model failure costs curation quality, never topic supply

`fetchWikipediaCard` calls the curator only after its own deterministic pipeline has shortlisted
enough facts. What the curator can and cannot do:

| model outcome | what `curateArticleWithAi` returns | what lands in the pool |
| --- | --- | --- |
| curated facts that pass grounding | `usedLlm: true`, `facts` | the curated card |
| no API key, curation switched off, HTTP error (503, 429, 400), a reply that is not the JSON it asked for, or facts all rejected by grounding | `usedLlm: false` with a `fallbackReason` — and it **does not throw** | the mechanically chunked card: same topic, same deck, same images, not curated |
| the model answers `{"skip": true}` | `skippedByLlm: true`, `skipReason` | nothing — the article is declined |

The third row is the only one where a topic disappears, and it requires a working model making a
judgement about the article. An outage cannot produce it: every failure path returns a value
instead of throwing, so the caller's fallback at `if (finalFacts.length < MIN_FACTS)` publishes the
deterministic card.

When a topic that used to be curated stops being curated, the line to grep for in the server log is
`[AiCurator]`, which carries the `fallbackReason` rather than swallowing it.

`tests/aiCuratorFallback.test.ts` pins each row above, including that a 503 whose body is the text
`unavailable` — not JSON — is reported as a retryable HTTP error rather than a parse failure.

## What this file is not about

Deck-level curation — the written, chaptered, sourced decks — is the pipeline's job and runs
outside the app. See `riffle-deck-app-bridge.md` for how a published deck becomes a card, and
`riffle-deck-pipeline.md` for how it is made. Nothing in the app calls a model while serving a
request: the feed is served from the pool, and an outage on either side changes what gets written
into the pool later, not what a reader loads now.
