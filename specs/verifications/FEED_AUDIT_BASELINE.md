# Feed audit baseline — impeccable P1 gate

Measured, not remembered. These are the findings the live gate produces today, with the source line
behind each. Every row is owned: `tiny-text` by this document's Resolutions
(kept deliberately), `cream-palette` by the bug record named in its Owner column and waived with a
reason. Rows 1-3 are what the gate counts on the served route; row 4 is what it would count without
the waiver.

| Field | Value |
|-------|-------|
| Command | `npm run feed:audit` (`bash scripts/feed-audit.sh`) |
| Detector | impeccable **4.11.1, pinned**. The gate runs a cached CLI only when that cache's own `package.json` reports 4.11.1, and otherwise resolves `npx --yes impeccable@4.11.1`; the pin is declared once as `FEED_AUDIT_IMPECCABLE_VERSION`. A floating `npx impeccable` would let the verdict mean whatever the registry served that day, and an unchecked cache could run a build nobody measured. |
| Target | `http://localhost:3000/feed` at 390x844 (the mobile viewport the product ships on). `detect --cdp` attaches to exactly one page and accepts no `--viewport` flag, so the size comes from the `--window-size` of the Chrome the gate launches. Passing a viewport flag made it exit 1 with "takes no file or URL targets"; opening two tabs made it exit 1 with "2 pages on 127.0.0.1:9333 match localhost". Both were harness failures that looked like verdicts, so the gate audits one surface. |
| Tally | 2 rows counted below: 1 the gate reports on the served route (`tiny-text` ×1) and 1 (`cream-palette`) that is waived rather than fixed; 2 advisory notes. `undersized-ui-text` left the table in e01s02 — see Resolutions. |
| Commit under test | `1e2f04d` for what the gate counts today. `3aad814` is named in Resolutions as the tree the removed rules lived in. |
| Date | 2026-11-27, re-measured 2026-11-28 |
| Gate exit code | 2 — one finding (`tiny-text`) remains |

## Counted findings

**The gate counts 0 or 1 anti-patterns per run; the table below has 2 rows.** The difference is that
`cream-palette` is waived, so it never appears in a run. **The movement has a named cause rather than a
deck:** the `tiny-text` row below is present when the served feed happens to mount a
`StatementTwistCard` in its narrow layout, and absent when it does not — measured 1 finding, then 0, on
consecutive runs against the same tree. Before e01s03 the run always carried two `text-occlusion`
findings on top of that (2 or 3 per run, never the 6 of the first revision). The previous revision attributed the moving count to
"the deck the served feed returns" while the two rules it blamed — 10px pills and 10.5px chips —
were in fact deterministic and are now gone; `undersized-ui-text` has not fired in any run since the
fix, measured four times.

| # | Rule | Offending string | Source | e01 story |
|---|------|------------------|--------|-----------|
| 1 | `tiny-text` | 11px uppercase mono category link, `text-[11px]` | `src/components/cards/StatementTwistCard.tsx:109` | **kept at the floor** — see Resolutions |
| 2 | `cream-palette` | page background `rgb(247, 245, 238)` | token `src/index.css:35` and `src/index.css:50`; applied `src/App.tsx:1353` | **waived, not fixed** — owned by `specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`; see Resolutions |

## Resolutions

**`text-occlusion` — fixed in e01s03, removed from the table.** The fan on the intro card carried four
real labels per layout (`Ancient / Engine`, `History / Enigma`, `Odd Economics`, and the front card's
`Your Next Find`) at 9.5px mobile / `clamp(9px, …)` wide. Each back card shows only a ~28px sliver of
its 112px face — the offsets step 28px — so the detector measured 57% of the first two labels under the
next opaque card. No spread fixes that: the geometry cannot hold a word at the floor. The fan container
was already `aria-hidden="true"`, so it is decoration, and the fix made it decoration in fact: the three
back labels are now `FanRibs` (three short rules echoing the removed mark's rhythm) and the front
card's label — the only text a reader needs — is 11px, which clears the floor at both viewports.

Measured: 390×844 → `0 anti-patterns`, exit 0 (was 2 × `text-occlusion`). 1200×900 → exit 0, and the
four `clamp(9px, …)` labels that the 390px gate could never see are gone with them, which closes
`BUG-2026-11-28T17-05-00Z`. Both fans stay `aria-hidden`; `tests/legibilityFloor.test.ts` now asserts
that any text left inside a fan is ≥11px, and control 29 of the battery puts a 9.5px label back into a
fan to prove that guard bites.

A rule may only leave the counted list by being fixed (e01s02–e01s03) or by an explicit detector
ignore carrying a written reason.

**`undersized-ui-text` — fixed in e01s02, removed from the table.** Four call sites rendered functional
text below the 11px floor. The line numbers below describe the tree at `3aad814`, the commit before the
fix; they are prose about history, not citations to check, and the counted table above is the only place
that carries live citations.

- the 10.5px principle chips, `src/components/cards/IntroCard.tsx:355` and `:358` at `3aad814`
- the 10px dispute pill, `src/components/cards/NarrativeHookCard.tsx:354` and
  `src/components/cards/StatementTwistCard.tsx:99` at `3aad814`

The label also disagreed with itself: the same `topic.disputeLabel` was a bordered 10px pill on two
cards and a bare 11px run at `tracking-[0.14em]` on SummaryCard, which the previous revision recorded as
"is not reported" — a difference in treatment on adjacent cards inside one deck, not an absence.

The size went to 11px, the chips became one module (`src/components/DisputeLabel.tsx`, with
`pill` and `bare` variants so the deliberate difference survives and the accidental one cannot
return), and SummaryCard's 0.14em became the canonical tracking because that rendering was already
on the floor. `npm run feed:audit` now reports the rule zero times.

**`tiny-text` — half fixed, and the half that remains is a threshold disagreement, not a defect.**
This one is worth reading twice, because the obvious diagnosis was wrong. The baseline recorded it as "11px body text; intermittent; reproduces
on a deck whose body block renders at the label size", and it did look deck-dependent: 1 of 3 runs.
After the legibility fix it *still* fired, once, while no element on the page measured below 12px.
Probing every rendered text node under 12px returned nothing, so the finding named the two principle
chips at their new 11px size — text the detector classifies as body copy, not as a label. The ramp step
above 11px is 12px, so the chips moved there. What the retraction did *not* establish was that
`tiny-text` would then be silent: it still fires, in 2 of 4 runs. The probe behind the earlier claim
walked every element in the live DOM whose computed `font-size` was **≤ 11.5px** — not "< 12px", and not
the class strings — and returned exactly four: the three visible fan labels at 9.5px and one 11px node.
That 11px node is what the rule is still reporting. The real remaining
offender is counted as row 3 — the 11px category link — and the wide-layout fan labels at
`clamp(9px,…)` are a third source the mobile gate structurally cannot see, filed as
`specs/bugs/BUG-2026-11-28T17-05-00Z__wide-layout-fan-labels-sit-below-the-legibility-floor.md`.

The lesson stands, with the missing half: a finding whose explanation is "it depends on the deck" needs
a measurement before anyone acts on the story the intermittency suggests, and the measurement has to
cover the surface being claimed. Three runs at one viewport produced a retraction that was itself
partly wrong.

**`cream-palette` — waived, scoped to the audited route, with the reason in the config itself.**
`DESIGN.md` §The page ground records the cream canvas as *contested, not defended*: it is the
incumbent surface, and no story is scheduled to replace it. The owner is
`specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`.

Documenting the palette cannot clear the finding. Measured on one fixed page state: with the waiver
removed entirely, `detect --cdp` reports `cream-palette` **once with the design-system context on and
once with it off** (`--no-design-system`), identically — so the premise that the finding existed
*because* DESIGN.md was missing is false. What the detector reacts to is the computed `body`
background, not the prose.

```json
{ "rule": "cream-palette", "value": "*", "reason": "…names BUG-2026-11-27T22-20-00Z…",
  "files": ["http://localhost:3000/feed*", "http://127.0.0.1:3000/feed*"] }
```

`value: "*"` is the only form the tool accepts for this rule — `add-value cream-palette "#F7F5EE"` is
refused with "cream-palette has no extractable ignore value" — so the waiver silences **every**
cream-palette finding on the matched route, not only the `rgb(247, 245, 238)` page ground. A future
second cream surface on `/feed` would be swallowed by it. That residual is stated here rather than
hidden; the glob is what keeps it small.

Narrowness is measured, not claimed:

| Config | Surface scanned | `cream-palette` reported |
|--------|-----------------|--------------------------|
| committed (route-scoped) | live `/feed` | 0 |
| committed (route-scoped) | live `/` (app root) | **1** |
| glob repointed to `http://elsewhere.invalid/*` | live `/feed` | 1 |
| committed | dirty fixture off the audit port (`127.0.0.1:58201`) | 1 |

The second row is the one that matters: the waiver used to name the two dev origins, which silenced
cream anywhere on `:3000`, including surfaces the gate never audits. It now names the audited route,
so the app root is criticising cream again while `/feed` stays waived.

Two claims an earlier version of this file made were wrong and are retracted: that the tool offers no
narrower form than `ignoreRules` (it does — `ignore-value <id> "*" --file <glob>`, documented at
`reference/hooks.md:42`), and that a rule-level ignore carries no reason field (`--reason` exists,
`reference/hooks.md:64`). `reference/hooks.md:67` also states that `ignore-rule` "silence[s] too much
to add on your own judgment; ask the user first" — the previous project-wide entry skipped that, so
the suppression now sits in the self-serve tier the tool actually sanctions.

A live-DOM finding has no source file to scope against (`--json` reports `file` as the page URL and
`line` as 0), so file-scoping alone cannot cover a scan of the rendered feed. The compensating
control for the source side is a ratchet in `tests/feedAuditGate.test.ts`: the 20 files that carry the
value today are frozen in an explicit list and a new one fails the suite. Its scope is the walk, and
the walk is `src/**` plus `index.html`, over `.ts`/`.tsx`/`.css`/`.html` only — so `public/favicon.svg`,
which also carries `#F7F5EE`, is deliberately outside it. That file is an icon asset, not a page
surface; naming the boundary is honest, pretending it is repo-wide would not be. Four spellings are
matched: the hex, `rgb(247, 245, 238)`, `var(--paper)`/`var(--color-paper)`, and a Tailwind utility
(`bg-paper`). The first draft matched only the hex and stayed green when the rgb spelling was injected
into an unlisted component; the second draft missed the utility class, and a file containing nothing
but `className="bg-paper min-h-screen"` passed it. Both holes were found by attacking the ratchet, not
by reading it.

**The waiver is only correct while that bug record is open.** Whoever closes
`BUG-2026-11-27T22-20-00Z` deletes the `ignoreValues` entry, shrinks the ratchet list toward empty,
and shows `cream-palette` absent because the page is no longer cream — not because the rule is off.

**Everything else stays reported.** The tree at `3aad814` — before e01s02 and e01s03 — reported the
counted five with the waiver in place: 2 × `undersized-ui-text`, 2 × `text-occlusion`, 1 × `tiny-text`.
Two of those five are since fixed, and are recorded under Resolutions rather than here. Remove the
waiver from that tree and `cream-palette` is back on top of them, reported once, at `body`.

## Advisory notes (never counted, never fail the gate)

| Rule | Detail |
|------|--------|
| `straggler` | widows in feed prose — `"you."`, `"top."` alone on a last line. Deck-dependent: the detector reads the visible copy, so this set changes with the served feed. |

## Correction to the ledger premise

The plan recorded "7 primary findings and 3 warnings" (see `specs/release-plan.yaml` and
`specs/epics/archive/e01-feed-design-completion/e01s01-runnable-p1-gate.md` §Verification). Against the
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
- No server answering at the target → exit 1, refused **at the preflight**, before any browser is
  launched. It previously printed "clean — no findings" and exited 0, because an error page contains
  no anti-patterns to criticise.
- Tab whose URL is not the target, or whose title is not the app → exit 1, refuses to scan. Both are
  read from the *same* `/json` entry; two greps over the whole blob pass whenever the app happens to
  have another tab open.
- Tab that is the app but never rendered `<main>` → exit 1. `index.html` hardcodes the title and
  nothing in `src/` assigns `document.title`, so a shell whose bundle crashed answered the old
  title-only check, the detector found nothing to criticise in an empty DOM, and the gate printed
  "clean" over a dead app.
- Detector exit code outside {0, 2, 75, 78} → reported as a harness failure and normalised to 1, so
  callers only ever see 0 clean / 2 findings / 1 harness.
- Detector verdict is preserved through teardown. It previously exited 1 on a findings run: the
  EXIT trap ran `rm -rf` against a Chrome profile that was still being written, `set -e` promoted
  that to a harness failure, and the real verdict (2) was replaced.

## Controls re-measured after the review round

Thirty controls, run by the battery (`python3 scripts/feed-audit-mutation-battery.py`) rather than by
hand: each mutation is applied to the tree, reverted from a snapshot copy (never `git checkout`, which
ate a round of fixes once), and scored from the test reporter's own tally lines. 26 target this gate,
4 target `tests/legibilityFloor.test.ts`; the field that says which is on each control, and the static
test over the fixture file fails if a control's `old` string has drifted from its file or its pattern
names no test in its suite. All 30 bite:

| # | Mutation | Failing test |
|---|----------|--------------|
| 1 | detector invoked with `--viewport 390x844` | the CDP-invocation test, plus both fixture scans (exit 1) |
| 2 | `--window-size` removed from the launched browser | the mobile-viewport test |
| 3 | shared resolver import broken | the delegation test, plus both fixture scans |
| 4 | waiver `files` widened to `["*"]` | the waiver-scope test |
| 5 | waiver `value` set to `#F7F5EE` instead of `*` | the waiver-scope test |
| 6 | waiver replaced by `ignoreRules: ["cream-palette"]` | the waiver-scope test |
| 7 | cached detector CLI used without checking its version | the wiring/pin test |
| 8 | preflight `if` made false (stage deleted) | the no-server test |
| 9 | preflight prints its warning but does not `exit 1` | the no-server test, via the *stage* assertion |
| 10 | app-identity check removed from the tab probe | the wrong-server test |
| 11 | floating `npx impeccable` instead of the pin | the wiring/pin test |
| 12 | clean fixture's page ground painted cream | the exit-0 test |
| 13 | counted `cream-palette` row's rule id renamed | the baseline-vocabulary test |
| 14 | dead rule id `side-tab` restored as a Resolutions/Advisory rule cell | the dead-id assertion |
| 15 | phantom spec path added to `DESIGN.md` | the phantom-path test |
| 16 | cream hex added to a 21st source file | the ratchet test |
| 17 | cream reached by `var(--paper)` indirection in a new file | the ratchet test |
| 18 | `src/index.css:35` moved past end of file | the citation-range test, plus the content test |
| 19 | `src/index.css:35` moved to a blank line (in range, wrong place) | the content test |
| 20 | a component citation moved to line 2 | the content test |
| 21 | a new file painting the surface with `className="bg-paper"` | the ratchet test |
| 22 | a value-bearing citation moved one line away (239 → 240) | the content test |
| 23 | the tally row's advisory count changed | the baseline-vocabulary test |
| 24 | waiver `files` widened back to `http://localhost:3000/*` | the waiver-scope test |
| 25 | waiver reason stops naming the owner bug record | the waiver-scope test |
| 26 | exit-code normalisation removed from the default arm | the exit-normalisation test |
| 27 | preflight ignores `FEED_AUDIT_TIMEOUT` (hardcoded wait) | the wiring/pin test |
| 28 | `FEED_AUDIT_TIMEOUT` declaration deleted | the wiring/pin test |
| 29 | tab located by title instead of by URL | the wrong-server test |
| 30 | mount probe hardcodes `mounted` | the unmounted-shell test |
| 31 | mount signal dropped (title-only acceptance) | the unmounted-shell test |

Nine rows in the previous version of this table were wrong, and the way they were wrong is the
reason this file now states how each control was measured:

- **Row 9 as written (`|| true` on the preflight) never bit.** The gate still exited 1 — 30 seconds
  later, at the CDP stage — and the assertion only asked for a non-zero exit plus `/server|not
  reachable/i`, which the *next* stage's own message satisfies. A control that bites because a
  different control fired is not a control. The test now asserts the later stages' diagnostic strings
  are absent, which is what makes "refused at the preflight" a claim rather than a guess.
- **Rows 8 and 10 claimed to be browser-free.** They are not: identity and mount are decided after
  Chrome is up. Worse, the wrong-server test asserted `/Riffle|feed/i` against output in which every
  diagnostic line is prefixed `feed-audit:`, so it could not fail. On a machine with no Chromium the
  run exited 1 at the browser check, both assertions passed anyway, and the control was vacuous. The
  two identity tests now require a browser and `t.skip` otherwise, guarded by `assert.ok(!isCi())`
  so a skip can never hide the control in CI (where CI installs a browser).
- **Rows 18–20 were lenient by ±3 lines.** `IntroCard.tsx:239` was cited as the 9.5px label; the
  value is on 235, and the window covered the gap. 22 is the new control that measures exactly that:
  a value-bearing citation is now required to hold the value *on the cited line*, so drifting one
  line fails. (Citations that point at geometry — rows 3 and 4 name the covering fan card, whose own
  line carries `top-[11px]`, not the 9.5px label it occludes — are still checked by window, which is
  why the rule is "a cited line holds a row-named value, or the row cites a covering element".)
- **Row 14's other half could not fail.** It checked `rowsIn(section('## Resolutions'))`, and
  `rowsIn` only matches numbered `| N | \`rule\` |` rows; the Resolutions section is prose plus a JSON
  block, so the collection is structurally empty and a dead id restored into the *unnumbered* tables
  was invisible. Now the cell shape of every table in the file is scanned.
- **Row 7's assertion was a token-presence test** — `/cached_version.*IMPECCABLE_VERSION/` stayed
  true when the comparison was replaced by `[[ -n "$cached_version" ]]`, which would have run any
  cached CLI. It now matches the actual comparison.
- **Row 12's stated reason was a guess.** The clean fixture's `#f7f5ee` is a *text* colour on a dark
  page ground, so it never tripped `cream-palette`; the test passed for a different reason than the
  table claimed. Painting the fixture's `background` cream is what makes it bite.
- **The "nine browser executables" count in the waiver rationale was mine and was wrong** — Chrome is
  not in `/Applications` on this machine at all. Replaced with what was measured: `npx impeccable`
  resolves a CLI that finds exactly one browser here, and the render suite passes
  `--executable-path`, so it never exercises the discovery the gate depends on.
- **`StatementTwistCard.tsx` was missing from row 2 of the findings table** while carrying a
  byte-identical 10px chip at `:99`, and neither `DESIGN.md` nor `e01s01` named it.
- **The measurement harness itself was vacuous.** It counted leading `✔` lines, so "the one matching
  test failed" and "the pattern matched no test at all" produced the same number — which reported
  nine biting controls as no-ops until I checked by hand. It now reads the reporter's own
  `tests`/`fail` tallies and refuses to report a verdict when the pattern selects nothing.

Two more assertion repairs, found by attacking the claims rather than the code: the exit-0 test
required only `/clean/i` while the *missing-server* refusal prints "the gate refuses to scan nothing",
which contains it — it now pins "no findings", the only phrase in the clean path; and the preflight
was documented as honouring `FEED_AUDIT_TIMEOUT` while the script hardcoded the wait (controls 27–28).
