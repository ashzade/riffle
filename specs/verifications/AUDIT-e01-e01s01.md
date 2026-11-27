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
| Ten contract tests, three of them against a fixed HTML fixture | `tests/feedAuditGate.test.ts` |
| A ratchet freezing the files that carry the suppressed cream value | `tests/feedAuditGate.test.ts` |
| The measured baseline, rule + offending string + `file:line` per finding | `specs/verifications/FEED_AUDIT_BASELINE.md` |
| The visual system read out of the code, including what it gets wrong | `DESIGN.md` |
| A justified, reviewable suppression of one counted rule | `.impeccable/config.json` |
| `.impeccable/config.json` un-ignored so the suppression is committable | `.gitignore` |

## Evidence

### Acceptance 1 — a browser is found, or the gate says so

A machine with no browser anywhere, measured by emptying both lookup paths:

```
$ env -u IMPECCABLE_BROWSER HOME=/tmp/emptyhome PATH=/usr/bin:/bin bash scripts/feed-audit.sh
feed-audit: no Chromium-based browser found.
feed-audit: install Chrome or export IMPECCABLE_BROWSER=/path/to/browser.
exit=1
```

The other half — finding a browser on a machine with none in `PATH` — is how every local run of this
story actually worked: the resolution walks `IMPECCABLE_BROWSER`, then the Playwright cache, then
`PATH`, and on this machine it lands on
`~/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`
with nothing on `PATH` but a bare `chromium`-less system.

### Acceptance 2 — the gate reports findings, and they are written down

```
$ npm run feed:audit
  [undersized-ui-text] 10.5px functional text "No AI Summaries" (below 11px floor)
  [undersized-ui-text] 10px functional text "Disputed" (below 11px floor)
  [text-occlusion] span.block.font-mono.font-medium.text-[9.5px].…uppercase.text-[#10231A]/85 "AncientEngine" is 57% covered by an opaque element (div.absolute.left-[46px].…bg-[#CFE8D5]…)
  [text-occlusion] span.block.font-mono.font-medium.text-[9.5px].…uppercase.text-[#10231A]/85 "HistoryEnigma" is 57% covered by an opaque element (div.absolute.left-[74px].…bg-[#C6F04A]…)
4 anti-patterns found.
  [straggler] "you." alone on the last of 2 lines (8% of the measure)
  [straggler] "top." alone on the last of 2 lines (8% of the measure)
2 advisory notes. Suppress with --no-advisory.
exit=2
```

Verbatim except that the two `text-occlusion` selector chains are elided in the middle; the covering
elements are `src/components/cards/IntroCard.tsx:248` and `:260`, the labels are `:239` and `:251`.

### Acceptance 3 — a missing dev server fails loudly

```
$ env FEED_AUDIT_URL=http://127.0.0.1:58099/ bash scripts/feed-audit.sh
feed-audit: no server answering at http://127.0.0.1:58099/.
feed-audit: start it with `npm run dev`, or point FEED_AUDIT_URL at the running app.
exit=1
```

Before this story the same run printed `clean — no findings` and exited **0**. A page with no
anti-patterns on it is not a page with no problems, and the old script tested only that *something*
answered — a `python3 -m http.server` directory listing passed the preflight and was scanned as if
it were the feed. That second hole is measured too:

```
$ env FEED_AUDIT_URL=http://127.0.0.1:58101/ FEED_AUDIT_CDP_PORT=9423 bash scripts/feed-audit.sh
feed-audit: http://127.0.0.1:58101/ did not render the Riffle feed; refusing to scan it.
feed-audit: page reported "title": "Directory listing for /"
exit=1
```

Both are asserted in `tests/feedAuditGate.test.ts` against a fixture server rather than the live
feed, so the tests do not depend on which decks are in rotation.

### Acceptance 4 — cream is justified, not ignored wholesale

`DESIGN.md` documents the palette from the code and calls the cream canvas **contested, not
defended** (`§The page ground, and the honest note on it`). That documentation did not move the
detector: `detect --cdp` with and without `--no-design-system` reported `cream-palette` identically
on one fixed page state, so the story's premise that the finding existed *because* DESIGN.md was
missing is false. The rule therefore moved to `.impeccable/config.json` →
`detector.ignoreRules: ["cream-palette"]`, written with `impeccable hooks ignore-rule`.

The suppression is not silent: it names e01s04 as the story that must delete it, and the test fails
if DESIGN.md stops calling the canvas contested or the baseline drops the removal condition.

A rule-level ignore is project-wide — `hooks ignore-value cream-palette "#F7F5EE"` is refused because
the rule has no extractable value — so with the rule off, the detector would accept this background in
a file nobody reviewed. `the cream-palette ignore does not widen` freezes the 20 files that carry the
value today; a 21st fails the suite until the story that intends it says so. That test is itself
proven to bite: injecting `rgb(247, 245, 238)` into an unlisted component turned it red, and the first
draft of it — which matched only the hex spelling and so missed the injected value — was caught by the
same injection.

### The exit-code contract, which the old script broke in both directions

`npm run feed:audit` on a findings run previously exited **1** — the detector said 2, then the EXIT
trap raced Chrome and `set -e` turned a successful cleanup into a harness failure. `0`/`2`/`1` are
now asserted together against the fixed fixture (`the gate mirrors the detector exit code, not its
own cleanup result`), so the contract is a test rather than a comment in the header.

## Gate health

```
npm run typecheck    → clean
npm run lint         → clean (0 errors, 49 warnings; same set as main)
npm test             → 477 tests, 473 pass, 0 fail, 4 skipped
npm run feed:audit   → exit 2, 5 anti-patterns on a deck that served 10px chips twice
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

## Pre-review audit (`audit-code`)

Run against `993410d..HEAD` (main → branch) after the commits, not before them.

| Section | Verdict | Evidence |
|---|---|---|
| Supply chain | pass | no dependency added; `impeccable` was already the project's UI skill. Secret patterns (`sk-`, `ghp_`, `AKIA`, private-key headers) in the diff: 0 hits |
| Provenance | pass | baseline and verification cite real `file:line` (each one re-grepped against the source) |
| CONVENTIONS.md | pass | planning output stayed in `specs/`; no `gh issue create`, no REST calls; lint 0 errors, typecheck clean |
| Scope | **fail, then fixed** | the story commit rewrote `package.json` from its single minified line into 109 pretty-printed ones — 108 lines of unrelated churn inside a gate fix. Repaired in f27e63a and verified semantically identical to main apart from the added `feed:audit` key |
| Boy Scout | pass | `.gitignore` narrowed from a blanket `.impeccable/` to `.impeccable/critique/` + `stages/`, so the file holding the rule can be tracked while runtime state stays ignored |
| Types & safety | pass | no `any`, no `@ts-ignore`, no `eslint-disable`, no `as unknown as` anywhere in the diff |
| Test coverage | pass | 10 tests in `tests/feedAuditGate.test.ts`; suite 477/473/0 with 4 pre-existing skips |
| File size | pass | `scripts/feed-audit.sh` 133 lines, test 230, fixture 27, baseline 95 |

Fowler smells named: **Duplicated Code** — the four load-bearing tests each re-derive "is this a real
finding?" inline instead of sharing a helper. Left alone deliberately: a helper would hide which
condition each test pins, and the four assert different failure modes.

Rationalizations caught while writing this:

- I first quoted the no-browser failure as `env PATH=/usr/bin:/bin npm run feed:audit`. That command
  cannot run — `npm` is not on that PATH, so the wrapper dies before the gate's browser check. The doc
  now carries the repro that actually produced the message, with its real output.
- I first wrote the Chromium build as `chromium-1234`. It is `chromium-1255` (Playwright 1.61.2). The
  number was plausible and wrong, which is the failure mode this story exists to stop.
- The cream ratchet's first draft matched only the hex spelling. Injecting `rgb(247, 245, 238)` into an
  unlisted component stayed green; the negative test caught that, so the control is recorded with its
  proof rather than its intent.
- "476/472" was written before the ratchet existed. The numbers above were re-measured after it.
