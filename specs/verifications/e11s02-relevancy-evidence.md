# e11s02 Funnel Evidence — Stricter Commons Relevancy

Story: `e11-media-video-policy/e11s02-commons-relevancy` (R5–R7 of
`specs/tech-architecture/media-video-policy.md`).

## Baseline: `npm run media:funnel -- --limit 5000` (pre-fix logs, 2026-12-09)

- Commons: **5,080 runs / 29,440 candidates / 1,293 empty outcomes**; top
  rejection column is `-` — the funnel records **no reject reasons at all**
  for Commons.
- Interpretation: this is the instrumentation gap the architect critic
  flagged (finding 5). `pageToCandidate` rejects by returning `null`
  (`server/mediaSources/commons.ts`), so the R5–R7 tightening will never
  appear as a funnel rejection reason. The only observable funnel effect is
  Commons `empty` outcomes rising on category-bearing / disambiguated topics,
  visible only after live sourcing traffic.

## Post-fix: deterministic adapter-gate evidence

`tests/commonsRelevancy.test.ts` (20 tests) pins every R5–R7 behavior through
the adapter's public interface (`commonsAdapter.search`, `lookupEntityMedia`,
`nameCoverage`) with a stubbed Commons API — the durable before/after signal
for this story:

| Fixture | Result |
|---|---|
| video, name coverage 4/10 = 0.4 | `REJECT` (R5a gate 0.5) |
| video, coverage 5/10 = 0.5 (boundary) | PASS |
| image, coverage 0.4 | PASS (gate is video-only) |
| trusted entity video, coverage 0 | PASS (R5 exemption) |
| video "conspiracy theory…" for topic "…(myth)", 0 disambig matches | `REJECT` (R5b) |
| video matching a disambig token | PASS (R5b) |
| trusted P10, 0 disambig matches | PASS (R5b exemption) |
| stopword-only disambiguator (tokenizes to `[]`) | PASS — rejects nothing (critic BLOCKER 2) |
| empty clean tokens (coverage 1) | PASS — gate no-op, pinned |
| P10 video, unknown dimensions | `REJECT` (R6) |
| P10 video, 640×359 | `REJECT` (R6 floor) |
| P10 video, 1280×720 | PASS (R6) |
| P10 video relevance | computed, not forced (R6c); P18 image stays forced |
| P10 video, no `Length` / 900 s | `REJECT:duration` at `passHardGates` (R1 pin) |
| topic with `commonsCategory` | first video query carries `incategory:` (R7) |
| scoped query empty | plain ladder fallback runs (R7) |
| no category | no scoped query (R7) |
| `rungsLeft: 1` (image-fallback call) | NO scoped query — rung preserved (critic BLOCKER 1) |

Reproduce:

```bash
DATA_DIR=/tmp/riffle-e11s02 node --import tsx --test tests/commonsRelevancy.test.ts
```

## Durable live signal

The next `npm run media:funnel` runs after the first sourcing cycle will show
Commons `empty` rate as the trend line; a rise concentrated on
disambiguated/category-bearing topics is the expected R5/R7 effect, and the
P10-dims reject is visible in `logs/media_resolution.jsonl` candidate counts
(adapter rejects stay silent by design — see e11s01 out-of-scope note and the
"Indexed-P10 residue" follow-up in the story spec).