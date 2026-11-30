# BUG-2026-11-27T22-20-00Z: the cream page ground is waived by a detector rule, and until now nothing owned the waiver

**Story:** e01s03 — found by external review of the intro-fan legibility work.
**Status:** open — waiver scoped and reasoned; the page-world decision is unowned
**Found by:** external reviewer (`request-review`, agent_team run `r2`/`review`, BLOCKER 2 and part of
BLOCKER 3), during e01s01. Every claim below was re-measured in the parent session before being
accepted; two of the reviewer's own statements were wrong and are corrected in *Reviewer claims that
did not survive measurement*.
**Component:** `src/index.css:20` (`--color-paper`), `src/index.css:35` (`--paper`), `src/App.tsx:1353`
(page `<main>`), `.impeccable/config.json`
**Severity:** medium — the finding is not a crash, it is a suppressed rule whose stated owner did not
exist. That is how a temporary waiver becomes permanent.

## Symptom

`impeccable detect` reports `[cream-palette] cream/beige page background rgb(247, 245, 238)` against
the live feed. e01s01 chose to suppress it rather than fix it, and pointed at its owner:

- `DESIGN.md:111-114` — "The **approved** resolution is e01s04 …
  (`specs/epics/archive/e01-feed-design-completion/e01s04-dark-page-world.md`)"
- `specs/verifications/FEED_AUDIT_BASELINE.md:54` — "**e01s04 must delete that entry**"

**`e01s04` does not exist.** `specs/epics/archive/e01-feed-design-completion/` contains e01s01–e01s03 only;
`epic.yaml` registers three stories; `specs/release-plan.yaml` has no e01s04 line; and no file under
`specs/` mentions it except the ones this story wrote. The word "approved" records a user decision
that was never recorded anywhere. The removal condition of a project-wide suppression was a fiction —
the exact defect class `AUDIT-e01-e01s01.md:129` calls out for `DESIGN_LANGUAGE_V1.md`, reproduced in
the file written to fix it.

## Second symptom: the suppression was wider than it needed to be

e01s01 wrote `detector.ignoreRules: ["cream-palette"]`, which is project-wide. Two documented,
narrower options existed and were claimed not to:

- `impeccable hooks ignore-value cream-palette "*" --file <glob>` — "Turn one rule off in matching
  files only, leaving it active everywhere else" (`reference/hooks.md:42`).
- `--reason "<who decided: evidence>"` — the reason belongs in the config entry itself
  (`reference/hooks.md:64`), so the waiver is self-documenting rather than depending on prose elsewhere.

The skill's written policy is explicit that project-wide suppression is not self-serve: "Self-serve
stops at `ignore-value`. `ignore-file` and `ignore-rule` silence too much to add on your own
judgment; **ask the user first**" (`reference/hooks.md:67`). No such ask is recorded, and the gate
never asked.

## Reviewer claims that did not survive measurement

- "The A/B used `--no-design-system`, a flag that appears nowhere in the documented surface." True
  that it is undocumented, but the flag is accepted and does not error (`detect --no-design-system
  src/index.css` → exit 0). The A/B result itself reproduced: with `cream-palette` removed from any
  ignore, the live scan reports the finding **once with the design-system context on and once with it
  off** — so documenting the palette genuinely cannot clear it. The conclusion stands; the citation
  needed to be a measured one.
- "`--json` output is unavailable." `detect --cdp <port> --target <t> --json` works and is documented
  (`reference/audit.md:69`), which is how the cream finding's shape was confirmed: `file` is the page
  URL and `line` is 0, i.e. a live-DOM finding has no source file for `--file` to match.

## Fix that shipped with this record

1. The project-wide rule is gone. `.impeccable/config.json` now carries one `ignoreValues` entry:
   `rule: cream-palette`, `value: "*"`, `files: ["http://localhost:3000/*", "http://127.0.0.1:3000/*"]`,
   and a `reason` naming this record. The rule stays active for every other origin and for source scans.
2. Proved narrow, both directions, against the live feed: with the entry in place the scan reports the
   finding **0** times; repointing the same entry's glob at `http://elsewhere.invalid/*` makes it
   report **1** time. A waiver that cannot be shown to bite is not a waiver, it is a blindfold.
3. `DESIGN.md` and `FEED_AUDIT_BASELINE.md` name this file as the owner instead of a phantom story, and
   the word "approved" is gone — nothing is approved here, the surface is contested and deferred.
4. `tests/feedAuditGate.test.ts` asserts the shape rather than the prose: `ignoreRules` must **not**
   contain `cream-palette`; the `ignoreValues` entry must carry a non-empty `files` list and a non-empty
   `reason`; and every `specs/**.md` path referenced by `DESIGN.md` or the baseline must exist on disk.

## Still open — needs a human decision, not another agent's judgment

The page ground itself is unresolved. `DESIGN.md` calls `#F7F5EE` contested: it is the incumbent
surface, and the alternative already drafted is a forest-ink ground with the deck surfaces lifted off
it. That is a design change with visual consequences across every card, not a defect with an obvious
patch, so it needs either:

- a scheduled story (via `change-request`, which would create the real `e01s04` and cost it against the
  epic's WSJF ordering), or
- an explicit user waiver saying the cream ground is now intended, in which case `DESIGN.md` should stop
  calling it contested and the detector suppression becomes the permanent, honest position.

Until one of those happens this record stays open, the waiver stays scoped to the dev origin, and the
ratchet in `tests/feedAuditGate.test.ts` keeps the 20 files that carry the value frozen.
