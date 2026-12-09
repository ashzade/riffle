# BUG-2026-12-09T01-30-00Z: the a11y audit step fails on some runner runs and passes on others, for no commit-visible reason

- **Status:** open — needs runner-evidence investigation
- **Severity:** medium (flaky gate; blocks landing only when it happens to fire)
- **Split from:** `BUG-2026-12-08T19-56-16Z` (causes A and B fixed on `fix-ci-a11y-harness`; this is cause C)

## Observation

The "Accessibility audit" step of `.github/workflows/ci.yml` fails on 3 of ~15 recent runs, each time
differently, and passes on the runs between them:

- The headline shape: the `mobile-summary` surface measured **3.69:1** on ground `#cdd2cf` — the ground
  behind the hint was not the white card the baseline assumes, i.e. the audit measured a moment where the
  feed had moved or a backdrop was mid-paint.
- The flagship hint dilution this measured was **already fixed in the product** (the hint no longer renders
  diluted; see the e10 fix history), so the runner's number describes a transient, not current markup.
- **Same-tree split:** run `48149220499` passed the audit and run `48149326789` failed it on commits minutes
  apart with the same tree contents. A commit-dependent failure cannot do that.

## What is already ruled out

- Not the 11px coverage issue (cause B): the audit grades 15–18px live-feed text, and in the very same
  failing runs that text measured declared ink **exactly** (`#10231a`, `#5b6b61`).
- Not the zoom-test defect (cause A): those fail in `npm test`, not in the audit step.
- Not deterministic in the fixtures: `tests/a11ySurface.test.ts` (same oracle, same fixtures) is green on
  every local run.

## Hypotheses to investigate (in order)

1. **Settle race on the live feed** — the deck auto-advances; the audit's two-shot capture can bracket a
   card transition so the "ground" shot lands on the incoming slide's backdrop (`#cdd2cf` is not the card
   white). The family history `BUG-2026-12-05T07-21-23Z` (shot settle bracket) and
   `BUG-2026-12-07T21-05-47Z` (compositor commit) are the prior art; this looks like a third variant whose
   mutation happens *between* the ink and ground shots, not before either.
2. **Font-loading race** — if the audit runs before webfonts settle, metrics differ per run and a box can
   clip differently. (Check `document.fonts.ready` ordering in the audit drive.)
3. **Dev-server / data-seed drift on the runner** — the audit grades a live app whose deck pool content is
   seeded from `data/`; run-to-run seeding differences could put a different card behind the hint.

## Evidence to collect (investigate-bug entry point)

- `gh run view <id> --log` for the three failing audit runs vs two adjacent passing runs; diff the
  `ink … on ground …` report lines for the same selector.
- Reproduce locally with `GITHUB_ACTIONS=true` and `scripts/a11y-audit.sh` in a loop (N≥20) against
  `npm run dev`; count flake rate and capture the ground hex on failures.
- Check whether failures correlate with deck-advance timing (the audit wall-clock vs the carousel interval).

## Fix sketch (to be confirmed by investigation)

Whatever the mutation source, the audit's own guard should reject a pair whose ground disagrees with the
surface it names: `mobile-summary` is defined on a white card; a ground sample that is not card-white means
the pair bracketed a transition and must be re-captured (bounded retries), not graded. That guard belongs
with cause B's blend-centred classification — the same "the pair must isolate this text" contract.
