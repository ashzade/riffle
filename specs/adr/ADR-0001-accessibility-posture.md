# ADR-0001: Accessibility posture is WCAG 2.2 AA, scoped to the reader surface

- **Status:** Accepted
- **Date:** 2026-11-29
- **Story:** e04s04 (specs/epics/archive/e04-beta-operational-gates/e04s04-accessibility-adr.md)
- **Supersedes:** `PRODUCT.md` "Undecided: no accessibility standard (e.g. WCAG conformance level)
  has been explicitly committed to…" and the §Accessibility & Inclusion sentence "No
  product-specific standard has been committed yet… Confirm required conformance (e.g. WCAG 2.1 AA)".
- **Method:** every `file:line` below was read from this repository at the commit this ADR lands on,
  and every contrast ratio was computed with the WCAG relative-luminance formula from hex literals
  in source. **No ratio here was measured in a browser.** Two numbers previously recorded in this
  repo's own critique captures could not be reproduced and are reported as such.

## Context

The beta exit criterion in
`specs/product/snapshots/i01-beta-polish/SCOPE_LATEST.yaml:71` requires "Accessibility posture
committed to a stated level in specs/adr/". Until this document nothing had decided it:
`specs/adr/` held only `.gitkeep`, and `PRODUCT.md` recorded the posture as an open question.
That is not a neutral state. Without a
level, every future accessibility decision — is 11px enough, does a 36px pill qualify, does a
`title` attribute count as an accessible name — is re-litigated ad hoc, and the codebase already
shows that cost: `prefers-reduced-motion` is honoured through three unrelated mechanisms, because
each was added by whoever happened to touch that file rather than by a rule.

Three facts make this a decision rather than a policy essay.

1. **The app is more accessible than the brief admits.** Deck advancement is not swipe-only.
   `src/components/FeedContainer.tsx:675` advances the active deck on `ArrowRight`, `:687` goes
   back on `ArrowLeft`, `:699`/`:707` move between topics on `ArrowDown`/`j` and `ArrowUp`/`k`,
   `:654` closes the help overlay on `Escape`/`ArrowLeft`, and `:662` opens help on `?`/`h`. The
   handler is bound at `:724`. There is even a skip link (`src/components/TopicRow.tsx:611`,
   `sr-only focus:not-sr-only`) and a real `<main>` landmark (`src/App.tsx:1353`). The impeccable
   capture's summary line "Arrow keys work on desktop; no keyboard paths for save/share/drawer"
   (`.impeccable/critique/2026-11-24T16-52-46Z__src-app-tsx.md:30`) is half out of date — and the
   half that survives is item 5 below.
2. **The app is less accessible than its green gates imply.** `scripts/feed-audit.sh` shells out to
   a version-pinned `impeccable@4.11.1 detect --cdp`, whose counted rules this project records in
   `specs/verifications/FEED_AUDIT_BASELINE.md` as `tiny-text` and a waived `cream-palette` — a
   legibility and page-ground gate, not a conformance gate. Grepping that baseline and the script for
   `contrast|screen reader|accessib` returns 0 hits, so **neither the feed's only visual gate nor any
   WCAG success criterion is evaluated anywhere**: `package.json` carries no axe-core and no
   eslint-plugin-jsx-a11y, and `grep -rl "feed-audit|compliance-audit|axe" .github/` returns nothing,
   so `.github/workflows/ci.yml` never runs them. Nothing in CI can currently fail an accessibility
   regression.
3. **The product is mobile-first and public.** The primary surface is a swipeable card feed used
   one-handed on a phone in motion (`PRODUCT.md` §Accessibility & Inclusion). That is exactly the
   population for which target size, focus visibility, and text alternatives are load-bearing.

## Decision

**Riffle targets WCAG 2.2 Level AA**, scoped to the reader surface, measured against the rendered
feed rather than against source, with the existing mechanical gates (the 11px legibility floor and
`scripts/feed-audit.sh`) retained as supporting checks, not as the standard.

### Scope

**In scope (normative).** Anything a reader can perceive or operate:

- the feed and its rows — `src/App.tsx`, `src/components/FeedContainer.tsx`,
  `src/components/cards/*.tsx`, `src/components/TopicCardFooter.tsx`,
  `src/components/WideCardFooterControls.tsx`;
- the media viewer — `src/components/media/RiffleMediaViewer.tsx`;
- overlays a reader can open — the saved drawer (`src/components/SavedDrawer.tsx`), the card
  overflow and more menus (`src/components/CardOverflowMenu.tsx`, `src/components/CardMoreMenu.tsx`),
  the help overlay (`src/components/FeedContainer.tsx:945`);
- terminal and empty states — `src/components/LoadingSlide.tsx`,
  `src/components/RetiredLandingCard.tsx`.

**Out of scope for conformance.** The sourcing pipeline (`server/`, `src/db/`, `scripts/*.ts`), the
deploy tooling, and `dist/assets/aistudio/` vendored assets — never reader-facing.
`RetiredLandingCard.tsx` is in scope for as long as it still renders.

### Why 2.2 and not 2.1

`PRODUCT.md` proposed "WCAG 2.1 AA" as the thing to confirm. 2.2 is chosen because it adds criteria
this app's actual interaction model needs and 2.1 does not have:

- **2.4.7 Focus Not Obscured (Minimum)** (AA) — the feed stacks fixed and absolutely positioned
  chrome over a snap scroller; floating controls and the bottom sheet sit on top of focusable
  content.
- **2.5.8 Target Size (Minimum)** (AA) — the design system's icon buttons are 32–40 CSS px
  (`src/components/TopicCardFooter.tsx:65`, `:75`, `:127`; `src/App.tsx:1404`, `:1415`, `:1452`;
  `src/components/media/RiffleMediaViewer.tsx:1250`). 2.5.8 puts a number on that; 2.1 had none.
- **2.4.11 Focus Appearance** (AA) — the focus style is `outline-2 outline-offset-2` in riffle
  green (`DESIGN.md` §Components → Buttons, "always present, never suppressed"). 2.4.11 is the
  criterion that says whether that is enough.

### Why AA and not AAA

AAA would make `prefers-reduced-motion` binding (**2.3.3 Animation from Interactions** is AAA) and
would require sign-language and plain-language alternatives (**1.2.6**, **3.1.5**) that a
summarised-content product would have to build, not merely fix. AA keeps the promise to the criteria
the feed currently misses and can close.

## Consequences

The feed must satisfy AA on the in-scope surfaces. **It does not today.** Listing that distance is
the point of this section: this ADR is a decision, not a claim of conformance, and must not be
cited as one in a beta exit review.

### Known unmet obligations, with evidence

1. **No accessibility check is machine-enforced.** `scripts/feed-audit.sh` evaluates no WCAG
   criterion, no a11y library is installed, and CI does not invoke the audits at all. Cheapest
   path to a real gate: add axe-core to the existing CDP harness (`scripts/lib/headless-browser.mjs`)
   and wire it into `.github/workflows/ci.yml`. That is a follow-on story, not part of this decision.
2. **Contrast fails today on translucent text.** Computed with the WCAG formula from source hex,
   and the flagship case has since been re-measured on the rendered page:
   - `#5B6B61` at 70% alpha on the summary card's keyboard-hint copy — `← → flip cards · ↑ ↓ next
     topic`, 11px mono, `src/components/cards/SummaryCard.tsx:507`. First computed as **2.97:1**
     over a `bg-white/75`-on-paper ground. That ground is wrong: `bg-white/75` appears only in
     `IntroCard.tsx:138,306`, while this card's ground is opaque `bg-white`
     (`SummaryCard.tsx:470`, `:520`). Measured on the rendered page it is **3.02:1**, ink
     compositing to `#8C9790`, agreed by two independent methods (axe-core's contrast rule, and
     pixel readback of a screenshot sampled through the WCAG formula). It fails AA for normal text
     (4.5:1), which is the floor that governs 11px type; it does *not* fail the 3:1 large-text
     floor, so the original "fails both floors" claim was wrong in the direction that made the
     case look worse than it is. Two further facts matter for any gate that wants to catch it: the
     hint renders only in the wide layout (`SummaryCard.tsx:467`, `isWide` per
     `src/hooks/useLayoutMode.ts:17-18`), so it is absent at a mobile viewport; and axe grades
     contrast only for nodes it considers on screen, so it is invisible to a scan that does not
     scroll it into view.
   - `#5B6B61` on the mint gradient stop `#CFE8D5` measures **4.34:1** at
     `src/components/media/RiffleMediaViewer.tsx:1304` — the "Media Unavailable" fallback, whose
     ground is `getCategoryGradient()` (`src/utils/categoryGradients.ts:9`, and the science palette
     at `:28` also starts at `#CFE8D5`). Below 4.5:1. Confirmed by axe on the rendered page.
   - Solid token pairs pass comfortably — `#10231A` on `#F7F5EE` **15.07:1**, `#5B6B61` on
     `#F7F5EE` **5.17:1**, `#1F7A4D` on `#F7F5EE` **4.86:1**, `#10231A` on `#C6F04A` **12.51:1** —
     which is why the failure mode is specifically *alpha*, not hue. Consequence: `DESIGN.md` needs
     a documented alpha ramp whose worst-case floor is 4.5:1; it has none today.
   - **A prior measurement in this repo cannot be reproduced.** The same capture records
     "Riffle-green accent text on paper measures 3.94:1 at 15px/500" and a "Myth" tag `#B98A2F` at
     3.12:1 (`.impeccable/critique/2026-11-24T16-52-46Z__src-app-tsx.md:46`, P1 at `:70`). `#B98A2F`
     does not appear in `src/` at all (`grep -rn "B98A2F" src/` → 0 hits), and solid `#1F7A4D` on
     `#F7F5EE` is 4.86:1, not 3.94:1. Neither figure is cited here as a live failure; both are
     evidence that the repo has no repeatable contrast measurement.
3. **Reduced motion is inconsistent, and the inconsistency is structural.** Two sites read
   `matchMedia` in JS (`FeedContainer.tsx:302`, `:479`) and the media viewer shimmers carry
   `motion-reduce:animate-none` (`RiffleMediaViewer.tsx:1040`, `:1213`, `:1249`). But the CSS block
   at `src/index.css:150` only disables two classes, `.riffle-skeleton-shimmer` and `.riffle-dot-pulse`,
   and the drawer entrance is unguarded — `src/components/SavedDrawer.tsx:49` and `src/App.tsx:1443`
   use Tailwind arbitrary-value animations with no `motion-reduce:` variant. Consequence: the motion
   policy must be stated once in CSS, not re-decided per call site.
4. **Keyboard advancement has no key-repeat or IME guard.** The single global handler
   (`FeedContainer.tsx:647`) tests `e.key` but never `e.repeat` and never `e.isComposing`, and the
   typing guard at `:649` lists `input`, `textarea`, `select` only. Consequence: holding `ArrowRight`
   drives the deck as fast as the OS repeats the key, and a composition session can leak into
   navigation.
5. **The keyboard model stops at navigation, and the deck has no heading outline.** The only
   keyboard handlers in scope are the feed navigator (`FeedContainer.tsx:647`), the more-menu
   (`CardMoreMenu.tsx:60`), and the media viewer (`RiffleMediaViewer.tsx:398`, `:1285`) — so save,
   share, and the drawer are reachable by `Tab` but operate by pointer alone. Separately, 15 `<h1>`
   elements are spread across card titles (`StatementTwistCard.tsx:185`, `:224`, `:242`, `:306`,
   `:334`; `NarrativeHookCard.tsx:448`, `:501`, `:527`, `:594`, `:630`; `SummaryCard.tsx:475`, `:524`;
   `IntroCard.tsx:117`, `:290`; `LoadingSlide.tsx:110`) and `grep -rn "aria-labelledby" src/` returns
   0 hits, so no labelled region delineates one deck from the next. A screen-reader user navigating by
   heading hears every card title as top-level with no structure around it. Consequence: AA 1.3.1 and
   2.4.6 need a documented heading and landmark model for the feed; none exists.
6. **Dialog semantics exist; focus containment does not.** Three overlays declare
   `role="dialog"`/`aria-modal="true"` (`FeedContainer.tsx:945`, `SavedDrawer.tsx:39`,
   `RiffleMediaViewer.tsx:1358`) and two restore focus to their trigger on close
   (`SavedDrawer.tsx:28`, `CardOverflowMenu.tsx:122`), but no component implements a focus trap and
   nothing sets `inert` on the background (repo-wide grep for `inert|focusTrap|trapFocus` over
   `src/` → 0 hits; the only explicit `tabIndex` in scope is `RiffleMediaViewer.tsx:1267`).
   Consequence: 2.4.3 Focus Order and 2.1.2 Keyboard cannot be claimed for those overlays today.
7. **Text alternatives for Wikipedia media are thin.** Posters render as CSS `background-image`, so
   content images carry no `alt` at all; only four `<img>` elements exist
   (`RiffleMediaViewer.tsx:1024`, `:1166`, `:1262`, `:1385`), of which two take `alt=""` and two take
   `alt={card.title}`. Consequence: AA 1.1.1 needs a per-surface decision about whether a decorative
   rendering is defensible, and `card.title` is a weak substitute for a description.
8. **Touch targets pass on an unenforced convention.** The small icon controls reach the design
   system's 44 px minimum through an `after:` pseudo-element that pads the hit area — the pattern is
   in five places (`TopicCardFooter.tsx:65`, `:75`, `:127`, `CardMoreMenu.tsx:107`, `SaveButton.tsx:35`),
   one of which is annotated in source at `TopicCardFooter.tsx:63` — while the *visible* box is 28–36 px.
   That clears 2.5.8 (24 px) and the house rule, but only by construction: nothing checks the rendered hit
   box, so shrinking a visual size silently shrinks the target. Consequence: the check must be against
   the measured box, not the class name.
9. **Deck telemetry cannot see the keyboard path.** e02s02 closed the swipe-vs-button asymmetry by
   making `DECK_OPENED` a pure funnel stage, but the trigger enum is `'swipe' | 'button' | 'report'
   | 'restore'` (`src/services/telemetryService.ts:186`) and `shouldRecordDeckOpen` returns true only
   for `'swipe'` (`:188-190`). Keyboard advancement is registered onto the same footer callback
   (`TopicRow.tsx:539`, consumed by `FeedContainer.tsx:197`), so it is recorded as `'button'` and
   never opens the funnel stage. Consequence: input modality is unmeasurable, which makes "the
   keyboard path is equivalent" unfalsifiable — fix it in the same pass as the semantics work, not as
   accessibility-only guesswork.
10. **Decorative surfaces are hidden from assistive technology deliberately, and that is a decision
    worth naming.** The intro fan carries `aria-hidden="true"` on its container
    (`src/components/cards/IntroCard.tsx:58`) with the reasoning stated in the file's own header
    comment (`:12`, "the fan is decoration"), so its inaccessible sliver-text is a choice rather than
    an omission. Consequence: the same reasoning must be applied explicitly to background posters
    (item 7) instead of being re-invented per surface.
11. **The feed disables pinch-zoom, so SC 1.4.4 Resize Text fails.** `index.html:97` ships
    `maximum-scale=1.0, user-scalable=no`, which axe-core reports as a `meta-viewport` violation —
    and it is the only AA *violation* on the served feed at 390x844, the rest being gradients axe
    cannot score. Tracked as `specs/bugs/BUG-2026-12-01T01-02-42Z__feed-pins-zoom-off-and-no-obligation-owns-it.md`.
    This item was **missing from the original ten**: the list was built by reading the components
    for the criteria the ADR happened to discuss, and the viewport tag sits in a build-time template
    none of that reading routed through. The omission is the reason `specs/product/SCOPE_LATEST.yaml`
    mapped five epics onto ten obligations and left an adopted AA criterion with no owner, which
    would have made e05's "every finding names an owning story" exit criterion unsatisfiable on the
    gate's first run. Consequence: 1.4.4 belongs to e06, whose obligation is legibility at the size
    the reader chooses.

### What this decision costs

- The beta exit criterion is "Accessibility posture committed to a stated level in `specs/adr/`"
  (`specs/product/snapshots/i01-beta-polish/SCOPE_LATEST.yaml:71`, which is where i01's scope is kept
  now that `specs/product/SCOPE_LATEST.yaml` describes i02), which this file satisfies. Meeting AA is a
  separate, larger
  commitment — the gap list is the deliverable that keeps the distinction honest.
- Contrast work may force palette changes. The failing instances are alpha blends, and riffle green
  itself is **not** a locked brand commitment (`PRODUCT.md` §Brand Commitments), so the fix is
  permitted rather than blocked.
- Hex colour literals are hardcoded throughout the reader surface — measured at planning: 33 distinct
  values across `src/**/*.tsx` (491 occurrences) and 10 in `src/index.css` (19 occurrences), 35 distinct
  across the two — so a contrast gate has to resolve
  literals, not tokens. That is an argument for tokenising colour as part of the follow-on work.
- Measuring "rendered" contrast needs the browser harness, because opacity modifiers, gradient
  stops, and `mix-blend` overlays all move the effective ground. Hand arithmetic on hex — used
  above — finds candidate failures; it does not certify passes.

### Precedent set by this document

`specs/adr/` had no shape to follow, so this file establishes one: **Context / Decision /
Consequences**, with the decision's scope stated as an inclusion list plus an exclusion list, with
Consequences required to name what is *not* true yet, and with a method note that separates
verified numbers from inherited ones. Subsequent ADRs follow it.

## Alternatives considered

- **Keep the posture undecided until an audit.** Rejected: the beta exit criterion requires a
  decision, and indecision is itself a decision — one that leaves every future call site to pick its
  own bar.
- **Adopt AA across the whole repository.** Rejected: it would put the sourcing pipeline and deploy
  tooling under a bar they cannot fail, diluting the check on the only surface readers use.
- **Adopt WCAG 2.1 AA (the level `PRODUCT.md` suggested).** Rejected: 2.1 has no machine-checkable
  target-size criterion and no focus-obscuration criterion — the two this swipe-first mobile surface
  is most exposed to.
- **Adopt AAA.** Rejected: makes animation-from-interactions and plain-language alternatives binding,
  a content-production commitment far beyond the beta.
- **Rely on the existing feed audit as the accessibility gate.** Rejected: `scripts/feed-audit.sh`
  evaluates zero WCAG criteria — it runs the pinned `impeccable@4.11.1` detector, and the rule set the
  project records for it in `specs/verifications/FEED_AUDIT_BASELINE.md` is `tiny-text` plus a waived
  `cream-palette`.

## Open questions this ADR does not settle

- Whether the media fallback gradients should be darkened or the fallback text promoted to
  `forest-ink`, rather than nudged in alpha.
- Whether background posters should be exposed to assistive technology at all, or formally declared
  decorative with the caption carrying meaning.
- Whether the pinned detector (`impeccable@4.11.1`) encodes any contrast heuristic at all. Its
  bundled `cli/bin/cli.js` is minified, and neither `tiny-text` nor `contrast` appears as a literal
  string in it, so the gate's real rule list is only known from the findings it emits.
- Whether a focus trap is worth the complexity for a three-overlay surface, or whether `inert` alone
  satisfies 2.4.3 and 2.1.2 here.
