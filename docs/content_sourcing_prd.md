# PRD: Content Sourcing for SmartScroll/Riffle Card Feed

## 1. Summary

Build an ingestion pipeline that fills the card feed with **verbatim, unedited text** from free, openly licensed sources. The pipeline selects, filters, and attributes content. It never rewrites, trims, paraphrases, or summarizes it. Trust comes from showing the source's own words.

## 2. Goals and non-goals

**Goals**
- Supply a steady stream of cards on history, science, culture, discoveries, and oddities.
- Every card is 40-70 words, shown exactly as published by the source.
- Every card is safe for teens and adults.
- Every card carries correct license attribution.
- Use only free sources with open API access.

**Non-goals**
- No AI rewriting, summarizing, or "improving" of source text.
- No scraping of sources without an open API or explicit reuse license.
- No user-generated content.
- No paid APIs.

## 3. Content requirements

A card is eligible only if all of the following are true:

1. **Length:** the complete source passage is 40-70 words (whitespace-separated). Passages outside this range are skipped, never trimmed to fit.
2. **Verbatim:** the displayed text is byte-for-byte the source text. The only permitted transformation is selecting a whole paragraph or field. No truncation, no sentence removal, no editing of brackets or pronunciation notes.
3. **Narrative shape:** the passage should read as more than a definition, ideally a hook, a mechanism or tension, and a hint of significance. Since this can't be verified automatically, use a heuristic (see section 6) and a human review step (see section 8).
4. **Safe:** passes the teen-safety filters in section 7.
5. **Licensed:** the source and item license permit reuse, and attribution data is captured.

## 4. Sources

### Tier 1 (launch with these)

| Source | Access | License | Text used |
|---|---|---|---|
| English Wikipedia | Free Wikimedia API, no key | CC BY-SA 4.0 | First paragraph of the article lead |
| Simple English Wikipedia | Same API, different domain | CC BY-SA 4.0 | First paragraph of the article lead (shorter, plainer, good for teens) |
| Cleveland Museum of Art Open Access | Free API, no key | CC0 | "Did you know", "fun fact", and description fields |

### Tier 2 (evaluate after launch)

- **Art Institute of Chicago API:** CC0 descriptions, spotty coverage.
- **Smithsonian Open Access:** CC0 metadata, free API key, quality varies widely.
- **NASA APIs:** public domain mostly, but check each item for third-party copyright (APOD especially). Free key.

### Not to be used for verbatim text

Copyrighted magazines, news sites, blogs, podcasts, and Reddit. These may only inspire editorial topic ideas, never supply card text.

## 5. Ingestion pipeline (conceptual flow)

1. **Fetch candidates** in batches from each enabled source.
2. **Cheap filters first:** length, text blocklist, boring-opener rejection, narrative heuristic. Discard failures immediately.
3. **Expensive filters second:** for survivors only, make additional requests (for example, fetching Wikipedia categories) and apply category-based exclusions.
4. **Deduplicate** against everything previously ingested, keyed by source plus item ID.
5. **Attach metadata** (title, URL, license, license URL, attribution string, source, word count, fetch date).
6. **Queue for review** or publish, depending on the mode chosen in section 8.
7. **Log** every rejection with its reason, so filters can be tuned.

Expect a **low yield**. Because text is never trimmed, many candidates fail the length rule. The pipeline must tolerate dozens of fetched items per accepted card and keep running until a target count is reached or a maximum number of rounds is hit.

## 6. Selection rules

**Wikipedia and Simple Wikipedia**
- Take the first paragraph of the introduction only.
- Skip disambiguation pages and pages with empty extracts.
- Reject openers that are generic encyclopedic filler (for example, "X may refer to...", "X is a village/town in...", or a one-line profile of a minor sports figure, politician, or entertainer).
- Prefer topic-targeted sampling over pure random. Random pages skew toward obscure places and people. Add the ability to sample from category lists (inventions, discoveries, natural phenomena, ancient history, expeditions, scientific instruments, folklore, architecture) and from Featured and Good article lists.

**Cleveland Museum of Art**
- Only items whose license status is CC0.
- Check the "did you know", "fun fact", and description fields in that order, and take at most one card per artwork.
- Sample from varied offsets so results aren't clustered.
- Verify the API's filter and field parameter names against its current documentation before relying on them. Also filter on license status client-side as a safeguard.

**Narrative heuristic**
- Require at least one cue word signaling contrast, cause, surprise, or discovery (examples: because, however, despite, until, first, only, discovered, invented, unusual, led to).
- This is a coarse proxy. Treat it as configurable, and tune it using the rejection logs and review outcomes.

## 7. Teen-safety filtering

Apply filters at **selection time**, since the text itself can't be edited.

- **Text blocklist:** terms related to murder, killing, suicide, massacre, genocide, torture, sexual content, abuse, terrorism, executions, graphic death, overdose, self-harm, and nudity. Match on word boundaries, case-insensitive, with stems.
- **Wikipedia category blocklist:** living people (avoids privacy and biography risks), deaths by violence or specific causes, murder, suicide, massacres, war crimes, terrorism, abuse, epidemics and outbreaks, executions, torture, slavery, Holocaust, criminals and prisoners, disasters, pornography and erotica, list pages, and stubs.
- **Do not block** generic year-of-death categories, so historical figures remain eligible.
- **Museum extras:** additional blocklist for graphic religious or violent imagery described in text (martyrdom, crucifixion, nudity, flaying, and similar).
- Blocklists live in configuration, not code, so they can be updated without a release.
- Filters are a first line of defense, not a guarantee. See human review below.

## 8. Acceptance criteria

- No card in the feed has text that differs from its source text.
- 100% of cards are 40-70 words.
- A rejected or retired card is never shown again and never re-ingested.

## 9. Risks and open questions

- **Low yield from the length constraint.** If yield is too low, options include adding more sources, widening topic-targeted sampling, or (as a product decision) allowing whole-sentence selection from longer paragraphs, which would no longer be a full-paragraph quote but remains verbatim.
- **Weak narrative arcs.** Encyclopedic leads lean toward definitions. The heuristic and review queue mitigate but don't eliminate this. Consider whether Tier 2 sources or curated category lists produce better arcs.
- **Safety filter gaps.** Keyword filters miss context. Human review is the real safeguard at launch.
- **Unverified API details.** Confirm Cleveland API parameters and the terms of all Tier 1 sources against current documentation before building.

## 10. Suggested phasing

1. **Phase 1:** Simple English Wikipedia and Cleveland, with human review, to validate yield and quality.
2. **Phase 2:** Add English Wikipedia with category-targeted sampling.
3. **Phase 3:** Evaluate Tier 2 sources, and decide on auto-publish per source.
