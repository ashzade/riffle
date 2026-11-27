# Verification — e01s01: Make the P1 gate runnable and record its baseline

- **Date:** 2026-11-27
- **Branch:** `feat/e01s01-runnable-p1-gate` (from `main@993410d`)
- **Story:** `specs/epics/e01-feed-design-completion/e01s01-runnable-p1-gate.md`
- **Ledger:** `specs/epics/e01-feed-design-completion/e01s01-tasks.yaml`

## What shipped

| Change | File |
|--------|------|
| The gate is a named script: `npm run feed:audit` | `package.json` |
| Preflight before scanning: target answers, and the page it loads is the feed | `scripts/feed-audit.sh` |
| The detector's verdict survives teardown instead of being replaced by cleanup's | `scripts/feed-audit.sh` |
| Browser resolution: `IMPECCABLE_BROWSER`, Playwright cache, then `PATH` | `scripts/feed-audit.sh` |
| Nine contract tests, three of them against a fixed HTML fixture | `tests/feedAuditGate.test.ts` |
| The measured baseline, rule + offending string + `file:line` per finding | `specs/verifications/FEED_AUDIT_BASELINE.md` |
| The visual system read out of the code, including what it gets wrong | `DESIGN.md` |
| A justified, reviewable suppression of one counted rule | `.impeccable/config.json` |
| `.impeccable/config.json` un-ignored so the suppression is committable | `.gitignore` |

## Evidence

### Acceptance 1 — a browser is found, or the gate says so

```
$ env PATH=/usr/bin:/bin npm run feed:audit
[feed-audit] no Chrome, Chromium, Edge or Brave found. Export IMPECCABLE_BROWSER,
             install one, or put one on PATH.
exit=1
```

The other half — finding a browser on a machine with none in `PATH` — is covered by
`IMPECCABLE_BROWSER`, asserted in `tests/feedAuditGate.test.ts` (the gate names the variable in
its failure text) and exercised for real on every local run, which resolves Playwright's cached
Chromium at `~/Library/Caches/ms-playwright/chromium-1234/.../MacOS/Google Chrome for Testing`.

### Acceptance 2 — the gate reports findings, and they are written down

```
$ npm run feed:audit
  [undersized-ui-text] 10.5px functional text "No AI Summaries" (below 11px floor)
  [undersized-ui-text] 10px functional text "Disputed" (below 11px floor)
  [text-occlusion] 9.5px label "AncientEngine" … 57% under an opaque fan card
  [text-occlusion] 9.5px label "HistoryEnigma" … 57% under an opaque fan card
4 anti-patterns found.
exit=2
```

The baseline records each with its rule, offending string, source line and the story that closes
it. `tiny-text` (11px body copy) appears on some decks and not others; the baseline says so rather
than pretending to a fixed number.

### Acceptance 3 — a missing dev server fails loudly

```
$ env FEED_AUDIT_URL=http://127.0.0.1:58099/ FEED_AUDIT_CDP_PORT=9412 npm run feed:audit
[feed-audit] no server answering at http://127.0.0.1:58099/. Start it (npm run dev) first;
             the gate refuses to call an empty page clean.
exit=1
```

Before this story the same run printed `clean — no findings` and exited **0**. A page with no
anti-patterns on it is not a page with no problems, and the old script tested only that *something*
answered — a `python3 -m http.server` directory listing passed the preflight and was scanned as if
it were the feed. Both are now asserted: `preflight` requires a 2xx *and* a matching document title,
against a fixture server rather than the live feed, so the tests do not depend on which decks are in
rotation.

### Acceptance 4 — cream is justified, not ignored wholesale

`DESIGN.md` documents the palette from the code and calls the cream canvas **contested, not
defended** (`§The page ground, and the honest note on it`). That documentation did not move the
detector: `detect --cdp` with and without `--no-design-system` reported `cream-palette` identically
on one fixed page state, so the story's premise that the finding existed *because* DESIGN.md was
missing is false. The rule therefore moved to `.impeccable/config.json` →
`detector.ignoreRules: ["cream-palette"]`, written with `impeccable hooks ignore-rule`.

The suppression is not silent: it names e01s04 as the story that must delete it, and the test fails
if DESIGN.md stops calling the canvas contested or the baseline drops the removal condition.

### The exit-code contract, which the old script broke in both directions

`npm run feed:audit` on a findings run previously exited **1** — the detector said 2, then the EXIT
trap raced Chrome and `set -e` turned a successful cleanup into a harness failure. `0`/`2`/`1` are
now asserted together against the fixed fixture (`the gate mirrors the detector exit code, not its
own cleanup result`), so the contract is a test rather than a comment in the header.

## Gate health

```
npm run typecheck    → clean
npm run lint         → clean
npm test             → 476 tests, 472 pass, 0 fail, 4 skipped
```

## Premise corrections (the plan was wrong in six places)

1. **"7 primary findings."** Measured: 4–6. The count moves with the served deck; the rule set does
   not. The baseline records rules and lines.
2. **"DESIGN.md does not exist, so the detector has nothing to justify rgb(247,245,238) against."**
   Authoring it changed nothing — A/B measured.
3. **`specs/product/DESIGN_LANGUAGE_V1.md`** — named as the design-system spec this story updates —
   has never existed in this repository.
4. **Task 2's verify path** (`.impeccable/critique/`) is inside a directory whose own `.gitignore`
   is `*`, so the "committed baseline" the acceptance asks for could never have lived there.
5. **The story calls the script `feed:audit`;** e01s02 calls it the same way, and package.json now
   agrees. My first pass named it `audit:feed`.
6. **`.impeccable/` was ignored wholesale,** which would have committed a counted-finding
   suppression that no other machine or reviewer could ever see.

## What the baseline hands to the next stories

- e01s02: the two `undersized-ui-text` rows (10.5px and 10px) and the intermittent `tiny-text`.
- e01s03: the two `text-occlusion` rows (9.5px fan labels at 57% coverage).
- e01s04: `cream-palette` — it must *delete* the ignore, not lean on it.
