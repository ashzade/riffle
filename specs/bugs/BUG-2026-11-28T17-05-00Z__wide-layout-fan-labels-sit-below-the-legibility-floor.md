# BUG-2026-11-28T17-05-00Z — the wide-layout fan labels sit below the legibility floor, and no gate can see it

**Story:** e01s02 — fan labels below the legibility floor at wide layout.
**Severity:** P2 — legibility defect on a shipping layout, invisible to the P1 gate as scoped.
**Found while:** writing the e01s02 floor sweep, after the external review of that branch pointed at
`text-[clamp(9px,0.9vw,12px)]` as a construct the sweep did not match.
**Status:** closed by e01s03. The four `clamp(9px,0.9vw,12px)` labels are gone — three became `FanRibs` decoration and the front card's label is a fixed 11px — measured at 1200×900 with `FEED_AUDIT_WIDTH=1200 npm run feed:audit`, exit 0.
**Status (was):** open. Exempted explicitly in `tests/legibilityFloor.test.ts`, not ignored.

## Symptom

`src/components/cards/IntroCard.tsx:44`, `:56`, `:68`, `:78` render the four fanned card labels as

```
text-[clamp(9px,0.9vw,12px)]
```

The first argument of `clamp()` is its floor, so at any viewport under ~1333px these labels render
**below 12px**, and under 1000px they render at **9px** — under the 11px legibility floor the P1 rule
states. This is the wide-layout branch of the intro card (`if (isWide)`, `IntroCard.tsx:29`), i.e. the
tablet and desktop presentation.

## Why nothing catches it today

`npm run feed:audit` audits one surface: `http://localhost:3000/feed` at 390×844, because `detect --cdp`
attaches to a single page and the gate deliberately launches one viewport (`FEED_AUDIT_BASELINE.md`,
Target row). The wide branch is not rendered at 390px. So the detector has never seen these nodes, and
the P1 gate reports a clean legibility picture for the layout the mobile product ships on while the
desktop layout breaches the same rule four times.

The static sweep in `tests/legibilityFloor.test.ts` originally matched only `text-[<N>px]`, so it also
could not see a `clamp()`. That is why this is exempted **by name with a count** rather than being
absent from the list: the sweep now asserts that exactly four `clamp(9px…` lines exist in that file, so
the blind spot is a stated, tracked quantity instead of an accident.

## Expected

Either the wide labels move to the 11px floor (`clamp(11px,…)`), or the project decides desktop
legibility is out of the floor's scope and says so in `DESIGN.md` — but the current state, where the
floor is stated as absolute and the desktop quietly violates it, is not a decision anyone made.

## Fix shape

Change the four clamp minimums, and give the gate a second surface to look at. It cannot report this
today by construction: `scripts/feed-audit.sh:23` reads a single `FEED_AUDIT_URL` and launches one
Chrome window at one size, so a desktop-only branch is outside what the command can observe. The fix
is a viewport parameter alongside that URL — one launch and one attach per surface, same exit-code
contract — not a claim that multi-URL support already exists. It does not.

## Why it is not folded into e01s02

e01s02 is scoped to the served mobile route, and its gate evidence is that route. Raising desktop
labels without a desktop measurement would be a second unverifiable claim in a story whose last round
was spent retracting unverifiable claims.
