# Feed audit baseline — impeccable P1 gate

Measured, not remembered. This is the work list for e01s02 through e01s05: every row is a finding
the gate reports today against the live feed, with the source line that produces it.

| Field | Value |
|-------|-------|
| Command | `npm run feed:audit` (`bash scripts/feed-audit.sh`) |
| Detector | impeccable 4.11.1 — `npx impeccable detect --cdp <port> --target localhost` |
| Target | `http://localhost:3000/` at 390x844 (the mobile viewport the product ships on) |
| Commit under test | `993410d` (main, after e03) |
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
| 5 | `cream-palette` | page background `rgb(247, 245, 238)` | token `src/index.css:20` and `src/index.css:35`; applied `src/App.tsx:1353` | e01s04 — **suppressed, not fixed**; see Resolutions |
| 6 | `tiny-text` | 11px body text; intermittent, not pinned to a line yet | reproduces on a deck whose body block renders at the label size | e01s02 |

## Resolutions

A rule may only leave the counted list by being fixed (e01s02–e01s05) or by an explicit detector
ignore carrying a written reason.

**`cream-palette` — suppressed, with a reason.** `DESIGN.md` §The page ground records the cream
canvas as *contested, not defended*: it is the incumbent surface and e01s04 replaces the page world.
Documentation alone did not change the detector. An A/B run on one fixed page state — `detect --cdp`
with and without `--no-design-system` — reported `cream-palette` in both, identically, so the story's
premise that the finding existed *because* DESIGN.md was missing is false. The value therefore moved
to `.impeccable/config.json` → `detector.ignoreRules: ["cream-palette"]`, written through
`impeccable hooks ignore-rule cream-palette`.

This is the weaker of the two resolutions and it is recorded as such. A rule-level ignore is
project-wide — the tool offers no narrower form for this rule (`hooks ignore-value cream-palette
"#F7F5EE"` is refused: *"cream-palette has no extractable ignore value"*), so with the rule off the
detector will accept this background in a file nobody reviewed. The compensating control is a ratchet
in `tests/feedAuditGate.test.ts`: the 20 files that carry the value today are frozen in an explicit
list, and a new one fails the suite. Both spellings are matched, because the detector reports
`rgb(247, 245, 238)` and the source writes hex — a ratchet that matches one and not the other does
not bite, which is how the first version of that test was caught by injecting cream into an unlisted
file and watching it pass.

The suppression is only correct while e01s04 is pending: **e01s04 must delete that entry from
`.impeccable/config.json`**, shrink the ratchet list toward empty, and show `cream-palette` absent
because the page is forest ink, not because the rule is off.

**Everything else stays reported.** After the ignore, the same commit still reports 2 ×
`undersized-ui-text` and 2 × `text-occlusion`, plus `tiny-text` when the served deck triggers it.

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
