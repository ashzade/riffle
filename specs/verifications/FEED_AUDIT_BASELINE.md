# Feed audit baseline — impeccable P1 gate

Measured, not remembered. These are the findings the live gate produces today, with the source line
behind each. Rows 1-4 and 6 are owned by e01s02 and e01s03 (see `specs/epics/e01-feed-design-completion/`);
row 5 is owned by the bug record named in its Owner column. Rows 1-4 and 6 are findings the live gate reports today; row 5 is a finding the
detector still produces and the project waives, scoped and reasoned, so it does not reach the count.

| Field | Value |
|-------|-------|
| Command | `npm run feed:audit` (`bash scripts/feed-audit.sh`) |
| Detector | impeccable **4.11.1, pinned**. The gate runs a cached CLI only when that cache's own `package.json` reports 4.11.1, and otherwise resolves `npx --yes impeccable@4.11.1`; the pin is declared once as `FEED_AUDIT_IMPECCABLE_VERSION`. A floating `npx impeccable` would let the verdict mean whatever the registry served that day, and an unchecked cache could run a build nobody measured. |
| Target | `http://localhost:3000/feed` at 390x844 (the mobile viewport the product ships on). `detect --cdp` attaches to exactly one page and accepts no `--viewport` flag, so the size comes from the `--window-size` of the Chrome the gate launches. Passing a viewport flag made it exit 1 with "takes no file or URL targets"; opening two tabs made it exit 1 with "2 pages on 127.0.0.1:9333 match localhost". Both were harness failures that looked like verdicts, so the gate audits one surface. |
| Tally | 6 rows counted below, of which 1 (`cream-palette`) is waived rather than fixed; 2 advisory notes |
| Commit under test | `993410d` (main tip after e03). The branch adds no audited source: `git diff --name-only 993410d..HEAD -- src/ index.html` is empty, so the numbers below still describe the feed the gate scans |
| Date | 2026-11-27 |
| Gate exit code | 2 — findings present |

## Counted findings

**4–6 anti-patterns, depending on the deck.** Three consecutive runs of the same commit counted 5, 6
and 4. Two rules move with the served feed: `undersized-ui-text`, because the number of on-screen
dispute chips changes, and `tiny-text`, which reports 11px body copy only when a deck renders its
body at the label size. Treat the *rule set* as the baseline and the count as a symptom of it.

| # | Rule | Offending string | Source | e01 story |
|---|------|------------------|--------|-----------|
| 1 | `undersized-ui-text` | 10.5px chip "No AI Summaries" (and its sibling "Creative Commons Media") | `src/components/cards/IntroCard.tsx:355` and `src/components/cards/IntroCard.tsx:358` | e01s02 |
| 2 | `undersized-ui-text` | 10px dispute chip — "Disputed", "Legend", "Myth" | `src/components/cards/NarrativeHookCard.tsx:354` (the SummaryCard twin is 11px at `src/components/cards/SummaryCard.tsx:288` and is not reported) | e01s02 |
| 3 | `text-occlusion` | 9.5px label "AncientEngine" sits 57% under an opaque fan card | label `src/components/cards/IntroCard.tsx:239`; covering card `src/components/cards/IntroCard.tsx:248` | e01s03 |
| 4 | `text-occlusion` | 9.5px label "HistoryEnigma" sits 57% under an opaque fan card | label `src/components/cards/IntroCard.tsx:251`; covering card `src/components/cards/IntroCard.tsx:260` | e01s03 |
| 5 | `cream-palette` | page background `rgb(247, 245, 238)` | token `src/index.css:20` and `src/index.css:35`; applied `src/App.tsx:1353` | **waived, not fixed** — owned by `specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`; see Resolutions |
| 6 | `tiny-text` | 11px body text; intermittent, not pinned to a line yet | reproduces on a deck whose body block renders at the label size | e01s02 |

## Resolutions

A rule may only leave the counted list by being fixed (e01s02–e01s03) or by an explicit detector
ignore carrying a written reason. e01 registers three stories only — e01s01, e01s02, e01s03 — so no
row may name another.

**`cream-palette` — waived, scoped to the audited origin, with the reason in the config itself.**
`DESIGN.md` §The page ground records the cream canvas as *contested, not defended*: it is the
incumbent surface, and no story is scheduled to replace it. The owner is
`specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`.

Documenting the palette cannot clear the finding. Measured on one fixed page state: with the waiver
removed entirely, `detect --cdp` reports `cream-palette` **once with the design-system context on and
once with it off** (`--no-design-system`), identically — so the premise that the finding existed
*because* DESIGN.md was missing is false. What the detector reacts to is the computed `body`
background, not the prose.

The waiver is deliberately narrow, and its narrowness is measured rather than asserted:

```json
{ "rule": "cream-palette", "value": "*", "reason": "…names BUG-2026-11-27T22-20-00Z…",
  "files": ["http://localhost:3000/*", "http://127.0.0.1:3000/*"] }
```

- Live feed at the dev origin → finding reported **0** times.
- Same config, glob repointed at `http://elsewhere.invalid/*` → reported **1** time. The waiver bites
  because of its scope, not because the rule is dead.
- The dirty fixture served off the audit port (`127.0.0.1:58201`) → still reported. Anything outside
  the audited dev origin keeps being criticised, including a deployed surface.

Two claims an earlier version of this file made were wrong and are retracted: that the tool offers no
narrower form than `ignoreRules` (it does — `ignore-value <id> "*" --file <glob>`, documented at
`reference/hooks.md:42`), and that a rule-level ignore carries no reason field (`--reason` exists,
`reference/hooks.md:64`). `reference/hooks.md:67` also states that `ignore-rule` "silence[s] too much
to add on your own judgment; ask the user first" — the previous project-wide entry skipped that, so
the suppression now sits in the self-serve tier the tool actually sanctions.

A live-DOM finding has no source file to scope against (`--json` reports `file` as the page URL and
`line` as 0), so file-scoping alone cannot cover a scan of the rendered feed. The compensating
control for the source side is a ratchet in `tests/feedAuditGate.test.ts`: the 20 files that carry the
value today are frozen in an explicit list and a new one fails the suite. Both spellings are matched,
because the detector reports `rgb(247, 245, 238)` and the source writes hex — the first draft matched
only hex and stayed green when `rgb(247, 245, 238)` was injected into an unlisted component, which is
how the hole was found.

**The waiver is only correct while that bug record is open.** Whoever closes
`BUG-2026-11-27T22-20-00Z` deletes the `ignoreValues` entry, shrinks the ratchet list toward empty,
and shows `cream-palette` absent because the page is no longer cream — not because the rule is off.

**Everything else stays reported.** With the waiver in place the same commit reports the counted five:
2 × `undersized-ui-text`, 2 × `text-occlusion`, 1 × `tiny-text`. Remove the waiver and `cream-palette`
is back on top of them, reported once, at `body`.

## Advisory notes (never counted, never fail the gate)

| Rule | Detail |
|------|--------|
| `straggler` | widows in feed prose — `"you."`, `"top."`, `"particles."` alone on a last line. Deck-dependent: the detector reads the visible copy, so this set changes with the served feed. |

## Correction to the ledger premise

The plan recorded "7 primary findings and 3 warnings" (see `specs/release-plan.yaml` and
`specs/epics/e01-feed-design-completion/e01s01-runnable-p1-gate.md` §Verification). Against the
current feed the gate counts 5–6 anti-patterns and 2–3 advisories. The difference is the deck, not
the detector: the feed is served from a rotating pool, so the number of violation *sites* moves
while the set of violated *rules* does not. A bare count is not a baseline; the rules and lines
above are.

While mapping the findings to source, two more premise corrections surfaced:

- The story points at `specs/product/DESIGN_LANGUAGE_V1.md` as the design-system spec to update.
  That file does not exist, and no commit in this repository's history ever contained it. The
  design language that does exist lives in `src/index.css` (`@theme`) and `src/App.tsx`.
- The story's `why:` claims the detector has "nothing to justify rgb(247,245,238) against" because
  DESIGN.md is missing, and its acceptance expects a DESIGN.md to settle the finding. Half true:
  `impeccable doctor --json` did report `"designPath": null`, but authoring DESIGN.md changed
  nothing — see Resolutions. Writing it was still the right first move, because the honest answer
  had to come from the code rather than from the rule text.

## The gate's own contract, measured here too

- No Chromium discovered → exit 1, message names the browser (`tests/feedAuditGate.test.ts`).
- No server answering at the target → exit 1. It previously printed "clean — no findings" and
  exited 0, because an error page contains no anti-patterns to criticise.
- Page whose title is not the feed → exit 1, refuses to scan.
- Detector verdict is preserved through teardown. It previously exited 1 on a findings run: the
  EXIT trap ran `rm -rf` against a Chrome profile that was still being written, `set -e` promoted
  that to a harness failure, and the real verdict (2) was replaced.

## Controls re-measured after the script was restored

Twenty-one mutations, each applied to the tree, each followed by a full suite run, each reverted from a
snapshot copy (never `git checkout`, which ate a round of fixes once). All of them fail the suite:

| # | Mutation | Failing test |
|---|----------|--------------|
| 1 | detector invoked with `--viewport 390x844` | the CDP-invocation test, plus both fixture scans (exit 1) |
| 2 | `--window-size` removed from the launched browser | the mobile-viewport test |
| 3 | shared resolver import broken | the delegation test, plus both fixture scans |
| 4 | waiver `files` widened to `["*"]` | the waiver-scope test |
| 5 | waiver `value` set to `#F7F5EE` instead of `*` | the waiver-scope test |
| 6 | waiver replaced by `ignoreRules: ["cream-palette"]` | the waiver-scope test |
| 7 | cached detector CLI used without checking its version | the wiring/pin test |
| 8 | preflight deleted | three tests (no-browser, no-server, identity) |
| 9 | preflight made vacuous with `\|\| true` | the no-browser test |
| 10 | Riffle tab-identity check removed | the wrong-server test |
| 11 | floating `npx impeccable` instead of the pin | the wiring/pin test |
| 12 | clean fixture painted cream | the exit-0 test |
| 13 | counted `cream-palette` row deleted from this file | the tally test (row count ≠ stated count) |
| 14 | dead rule id `side-tab` restored to the counted table | the dead-id test |
| 15 | phantom spec path added to `DESIGN.md` | the phantom-path test |
| 16 | cream hex added to a 21st source file | the ratchet test |
| 17 | cream reached by `var(--paper)` indirection in a new file | the ratchet test |
| 18 | `src/index.css:20` moved past end of file | the citation-range test, plus the content test |
| 19 | `src/index.css:20` moved to a blank line (in range, wrong place) | the content test |
| 20 | a component citation moved to line 2 | the content test |
| 21 | a new file painting the surface with `className="bg-paper"` | the ratchet test |

Controls 13 and 18–20 failed to bite the first time they were run, and the reasons are the point of
this table: 13 passed because the assertions scanned the whole document, so a rule named in the
*waived* prose satisfied a check about the *counted* table (the assertions are now section-scoped and
the prose tally is compared against the row count); 18 and 19 passed because every citation regex in
the suite required a `.ts`/`.tsx` extension, which silently excluded the two `index.css` citations
the story is actually about.
