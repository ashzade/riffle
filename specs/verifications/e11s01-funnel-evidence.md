# e11s01 Funnel Evidence — Hard Video Duration Cap

Story: `e11-media-video-policy/e11s01-duration-cap` (R1–R4, R11 of
`specs/tech-architecture/media-video-policy.md`).

## Baseline: `npm run media:funnel -- --limit 5000` (pre-fix logs)

Run against the historical `LOG_DIR/media_resolution.jsonl` (5,000 most
recent resolve runs, last real sourcing traffic):

- 33,000+ candidates evaluated across 14 sources; 640 rejections logged —
  **all of them `not_gated`. Zero `duration` rejections.**
- Interpretation: the pre-fix code had **no duration gate at all** on the
  shared choke point. Videos over 10 minutes could only be lost by
  downstream scoring, and curated entries lost even that because
  `youtubeCurated.ts` defaulted `durationSec` to `0`. This is the funnel
  signature of the audited gap ("videos exceeding ~10 minutes slip through"),
  not a regression.

## Post-fix: deterministic gate evidence

The resolver's per-run trace only accumulates on live sourcing traffic, so
post-fix enforcement is proven at the choke point itself
(`passHardGates`, `server/mediaScoring.ts`, cap default 600 s):

| Fixture | Result |
|---|---|
| video 900 s (over cap) | `REJECT:duration` |
| video 601 s (over cap) | `REJECT:duration` |
| video 600 s (at cap) | PASS |
| video 45 s | PASS |
| video, `durationSec` undefined (strict R1) | `REJECT:duration` |
| image, no `durationSec` (fails open) | PASS |

Reproduce:

```bash
node --import tsx -e "
import { passHardGates } from './server/mediaScoring.ts';
const base = { source:'commons', tier:1, url:'https://upload.wikimedia.org/x.ogv',
  title:'t', categories:[], keys:['k'], license:'Public Domain', attribution:'x',
  features:{relevance:0.9,quality:0.9,visual:0.8}, provenance:{query:'q',rung:0,rank:0} };
for (const c of [
  {...base, kind:'video', durationSec:900, width:1280, height:720},
  {...base, kind:'video', width:1280, height:720},
  {...base, kind:'image', width:1280, height:720},
]) console.log(passHardGates(c));
"
```

## Regression tests standing in for the funnel delta

`tests/mediaDurationCap.test.ts` (22 tests) pins the over-cap **and**
undefined-duration fixtures rejected with reason `duration` from every
adapter path (gate, Commons Length parsing, archive metadata, curated JSON,
asset-index read path), per R4's regression requirement. The next live
`npm run media:funnel` run after the first sourcing cycle will show
`duration` in the top-rejection column; that is the durable before/after
signal for this story.

## Preflight

Full `npm run typecheck && npm run lint && npm test` green at the head commit
of this story branch (see `specs/state.yaml` handoff and the story's task
ledger).