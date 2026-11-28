
## Round 2 — the external review, and what it found that I had not

Two fresh-context agents reviewed the diff. The correctness reviewer returned five blockers and twelve
should-fixes; the critic refused to certify the story. Most were right. Recording them is the point of
this section, including the one that was wrong, because the difference between "the reviewer said so"
and "the tree says so" is the whole subject of the round before this one.

**Blocker 1 was false, and I proved it before acting on it.** It claimed
`tests/legibilityFloor.test.ts:99` was a syntax error that `tsx --check` accepted and `node --check`
rejected. Neither tool behaves that way for this file: `node --check` on a TypeScript file rejects the
type annotation and accepts a genuine missing paren — it is not parsing the source at all, so it cannot
corroborate anything about `.ts` syntax. The real check is the test run itself, which passed. Line 99 is
a multi-line template literal whose closing backtick sits at column 0, inside the `for` body. The claim
was that the loop's body ended early, which would mean `hits` stayed empty and the floor test passed
vacuously — a serious objection if true. It is not true, and it is now impossible to believe by
accident: control 30 drops the shared label to 10px and three tests fail.

**Four blockers were true, and each one was the same failure I had already been warned about.**

- `REPO = process.cwd()` made the test depend on who invoked it, so running `tsx --test .` from
  `tests/` would make the file find zero sources and assert nothing. It now resolves from
  `import.meta.url`.
- The sweep globbed `src/components/cards/*.tsx`. The shared label lives at
  `src/components/DisputeLabel.tsx`, outside that pattern, and the anti-copy test required an
  import of `DisputeLabel` while never opening that file. A sub-floor label inside the shared module
  would have passed all four tests. The sweep now walks `src/components` recursively.
- The anti-copy test asserted that a card's source contains the literal string `disputeLabel` plus a
  class string. `NarrativeHookCard` renders `{dispute}` from a local alias, so the strongest guard
  silently did not apply to one of the three cards it names. It now asserts on the *treatment* —
  label colour with uppercase mono — in any file other than the shared module.
- The chip test took the first size in the class string, so the exact regression it documents,
  `text-[12px] sm:text-[11px]`, would pass it. It now takes the smallest size on the chip's opening
  tag, which is what renders.

**The two rendering blockers were design errors I had made, not oversights in the tests.** `leading-none`
was in the shared base, but the bare SummaryCard run never had it: it would have changed a footer line
box in a way nobody measured. `text-right` was on a flex item, where `text-align` does nothing. Both are
out of the base now — `leading-none` stays on the pill, where it belongs, and `text-right` is gone.
`variant` is required rather than defaulting to `pill`, because a default no call site uses is a branch
that can never be seen to work, which is the dead-control shape this project has now removed three times.

**The blind spot that mattered most was never in the diff.** The baseline counted what the 390px route
shows and said nothing about what it cannot show: the wide-layout branch of `IntroCard` sizes its fan
labels with `clamp(9px, …)`, which is 9px below the floor on desktop, and `detect --cdp` attaches to one
viewport, so no run of this gate will ever see it. I found four such lines, filed them as
`specs/bugs/BUG-2026-11-28T17-05-00Z__wide-layout-fan-labels-sit-below-the-legibility-floor.md`, and put
them in the test as an exemption **with a required count** — the sweep now fails if there are not exactly
four, so the blind spot is a stated quantity rather than an absence.

**`tiny-text` is not gone, and my own first correction of that claim was incomplete.** The previous
revision of the baseline said probing under 12px "returned nothing", which was the right experiment to
run and the wrong thing to conclude from it: it scanned only nodes *strictly below* 12px, and 11px is
not below 11.5 in the sense I had been assuming. A targeted CDP probe found the remaining offender — an
11px uppercase mono **category link** in `StatementTwistCard`'s narrow variant —
`src/components/cards/StatementTwistCard.tsx:104`, `text-[11px]`, `tracking-[0.14em]`, rendered from
`topic.categoryLabel`. It is on the floor, so this story's rule is satisfied; `tiny-text` disagrees with
that and the disagreement is not mine to resolve, so it is counted as a row with a reason instead of
written out of the table. The same probe is what proved the chips were the `tiny-text` sites rather
than deck-dependent body text.

**Two claims in my own hand-verified table turned out to be claims, not measurements: the battery ran
one file.** Controls live in JSON, but `run_named` hardcoded `tests/feedAuditGate.test.ts`, so the four
legibility tests had no mutation coverage while the audit doc asserted they did. The harness now carries
a per-control `test_file`, the fixture has 30 controls, all 30 bite, and the static test over the
fixture resolves patterns against the suite each control actually names.

**Still standing from the critic.** e01s02's criterion says *all* functional text; the fan's 9.5px labels
are functional text that this story leaves sub-floor, which is defensible only because the fan is
e01s03's whole subject. The critic's stronger objection — that a story which re-measured the gate proved
nothing about the layout it never ran — is the reason the wide-layout bug exists rather than a sentence
in a commit message.

## Round 3 — the runner itself was a control that could not fail

The land verification for this story ran `npm test` and it reported `ℹ fail 0` while also reporting
`ℹ cancelled 4`: four browser-contract tests in `tests/mediaAttributionContract.test.ts` never ran,
because their parent's 165 s ceiling had been eaten by the `before` hook (vite + headless Chrome under
contention). `node --test` v26.13.1 does not count a cancelled test as a failure and exits 0, so every
prior green run in this project's history — including the CI that gated e01s01 and both of this story's
review rounds — carried the possibility that whole suites had not executed.

`scripts/run-tests.sh` + `scripts/lib/tally-guard.mjs` now require the reporter's tally to account for
itself: a missing or zero `tests` line, any `cancelled`, or a sum of parts that does not equal the
total all exit non-zero. Controls 31–34 bite on the wiring and on the two guard branches. Filed as
BUG-2026-11-28T19-05-00Z.
