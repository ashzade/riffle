# ADR-0015 — Topic picker refine surface: inline accordion, light theme on tablet/desktop

Status: Accepted | Date: 2026-12-19 | Story: owner request recorded directly (riffle-ops chat, 2026-12-19; no epic) | Supersedes: — (amends the refine-surface shape recorded in ADR-0013 / plan §2.2 for md+ breakpoints; ADR-0013's decisions D1–D12 otherwise stand)

## Context — what was true in the repo when this decision was recorded

- **The shipped refine surface is a portaled overlay, not inline.** `src/components/TopicPicker.tsx:279-284` portals the refine surface to `document.body`: a bottom sheet on mobile, and a right-hand side panel at lg+ (`lg:inset-y-0 lg:left-auto lg:right-0 lg:w-[26rem]`). The surface carries its own focus trap and inerts the picker behind it (`src/components/TopicPicker.tsx:154-161`).
- **The expansion model is already single-group.** `refiningGroup` is singular in the selection state (`src/services/topicPickerState.ts:42-56`); `openRefine` selects an unselected group ALL-first so the surface always shows a live selection (`:162-175`), `closeRefine` preserves picks (`:178-184`), and deselecting clears picks and collapses the surface (`:138-158`). A one-expanded-at-a-time accordion maps 1:1 onto the existing machine; no state-model change is required.
- **The shipped picker chrome is dark; the design system and every mockup are light.** The overlay renders `bg-[#10231A]` at all breakpoints (`src/components/TopicPicker.tsx:357`), while DESIGN.md declares Paper `#F7F5EE` the body background (`DESIGN.md:106`, `src/index.css:60`) and forest-ink the text/border color (`DESIGN.md:99`). No ADR records a dark-canvas decision; ADR-0013's binding D1 is "build what's mocked" (`docs/onboarding-topic-selection-plan.md:172`), and the owner reviewed against seven LIGHT mockups (`specs/adr/ADR-0013-topic-selection-personalization.md:12`), including the original desktop picker — a cream canvas with a right-hand REFINE panel (`docs/assets/onboarding/onboarding-desktop.png`). The dark chrome is an undocumented deviation from both the design doc and the mockup record.
- **The owner supplied a new mockup on 2026-12-19** (`docs/assets/onboarding/topic-selection-refine-inline.png`): a light canvas; a responsive card grid where the refining group's card EXPANDS IN PLACE to span the full grid width — green border, light-green (mint) fill, a header row (selection check, title, `N OF M SUBTOPICS · FEED TUNED` caption, `COLLAPSE ▲` control) and the subtopic chip tray inside the panel; unselected groups stay compact cards with a check circle and subtopic count; unpicked chips render struck-through; a footer strip carries an `N TOPIC · N SUBTOPICS` counter beside the CONTINUE button. The user instruction: "instead of a side panel, it's an accordion type component", scoped to tablet and desktop.
- **The e12s05 editor shares the component verbatim** — selection machine, card grid, and refine surface are shared; only header/footer chrome and the dirty-check differ by mode (`src/components/TopicPicker.tsx:20-23`). A refine-surface change therefore reaches the "Your topics" editor on the same breakpoints.
- **The current surface is pinned by tests.** `tests/e12s04TopicPicker.test.ts:375` pins the refine-surface contract (portal, chips, Esc, breakpoints) by source inspection; DOM tests pin the grid, card states, and the check-circle/card-body target split (`:297`, `:328`, `:357`).

## Decision

On tablet (md ≥ 768px) and desktop, the topic picker's refine surface becomes an **inline accordion**: the refining group's card expands within the grid to span all columns and hosts the subtopic chip tray, replacing the portaled side panel. On the same breakpoints the picker adopts the **light paper theme** the design doc and mockups specify; phones (< md) keep the shipped dark overlay + bottom-sheet flow untouched. The owner chose this scope on 2026-12-19 (three options presented; "match the mockup on tablet + desktop" selected).

**In scope:**

- **Accordion mechanics (md+):** clicking a card's body expands that group in place and selects it (existing `openRefine` semantics); a COLLAPSE control (or re-click) collapses it (`closeRefine`); the check circle remains the sole deselect target (deselect clears picks and collapses). One group expands at a time — the singular `refiningGroup` model is unchanged. Esc collapses the expanded panel on md+ as it closes the sheet today.
- **Expanded panel anatomy (md+):** full-grid-width panel, green border + mint fill, header row with the selection check, title, live caption, and collapse control; wrapping chip tray below. Caption maps the existing runtime counts (§2.6) to the mockup's format: explicit picks → `N OF M SUBTOPICS · FEED TUNED`; all-picked → `ALL M SUBTOPICS`. Counts stay runtime-derived; nothing is hardcoded.
- **Chips (md+):** picked chips render white-on-green-outline per the mockup; unpicked chips render in the mockup's struck-through muted style BUT REMAIN TAPPABLE with `aria-pressed="false"` — the strikethrough is this design's "not picked" expression, not a disabled state. No per-subtopic availability model exists (ADR-0013 D7's deferral of live availability stands); every subtopic stays selectable.
- **Light theme (md+):** paper ground `#F7F5EE`, forest-ink text/borders, white cards, mint expanded fill, existing green accents — all existing DESIGN.md tokens (`DESIGN.md:84-109`, `src/index.css:33-52`), no new colors. Applies to the picker AND the editor (shared component; one code path, no mode split).
- **Footer (md+):** left-aligned counter `N TOPIC(S) · M SUBTOPIC(S)` where M is the effective subtopic scope (Σ over selected groups of explicit picks, or the group's full count when selected-ALL) beside the existing CONTINUE button. Mobile footer unchanged.
- **Focus containment (md+):** the inline panel lives inside the overlay subtree, so the overlay's existing trap contains it; the surface's separate portal trap applies to the mobile sheet only.

**Out of scope — confirmed as shipped, not modified:**

- The mobile (< md) flow: dark overlay, bottom-sheet refine surface with its portal + trap + explicit close, and the mobile footer's `· N PICKS` suffix — all confirmed as shipped, not modified. A future story may extend the light theme to phones; the owner scoped this change to tablet/desktop.
- Per-subtopic availability signals and the D7 live-availability revisit — unchanged.
- Topic lists, labels, short-label map (D6), empty-group hiding (D11), the filter contract (D8), telemetry payloads (D-g) — unchanged; this is a presentation-layer change over the same state machine.
- The step-3 onboarding screen (none mocked; ADR-0013 out-of-scope note stands).
- ADR-0013, the e12 epic capsule, and the plan doc are historical records of what shipped then; they are not rewritten. This ADR is the amendment record.

## Consequences

**What must now be true:**

- On md+ the refine surface renders inline in the grid (no portaled side panel); on < md it renders exactly as today. The breakpoint split is deliberate and test-pinned at both ends.
- The md+ picker/editor chrome uses the light paper theme per DESIGN.md; the a11y contrast gates grade it on the cream page ground the gates already measure (`DESIGN.md:164`).
- Tests pin the new surface: accordion expand/collapse, the collapsed-panel chip styles, the footer counter formula, and the unchanged mobile sheet; the e12s04 source-pin test is rewritten for the inline surface.
- Owner reviews headless screenshots (375/768/1440) before the change merges; the implementing worker commits but does not land.

**What is no longer true:**

- The lg+ right-hand side panel is retired. The picker header's "dark canvas" framing (`src/components/TopicPicker.tsx:2-4`) becomes breakpoint-conditional: dark below md, light paper at md+.

**What is not yet true:**

- A light theme on phones (deferred by owner scope); per-subtopic availability (D7 deferral stands).

## Alternatives considered

- **Accordion layout, keep the dark chrome.** Rejected by the owner: it would not match the supplied mockup and would preserve the dark-vs-DESIGN.md contradiction on the screens being redesigned.
- **Light theme on every breakpoint including phones.** Deferred, not rejected on merit: it exceeds the owner's stated tablet/desktop scope and grows the test/a11y surface of one story; the mobile dark sheet ships untouched until a follow-up story extends the theme.
- **Keep the side panel, add in-card quick chips.** Rejected: two refine surfaces over one `refiningGroup` state means duplicated chip DOM or mode-switching confusion; the accordion is the single-surface expression of the existing state model.

---

## Addendum (2026-12-19) — phones join the light theme and the inline accordion

Story `t_2cde5434`. The owner approved a phone mockup
(`docs/assets/onboarding/topic-selection-refine-inline-mobile.png`, committed
with this addendum) showing the picker on a 375px viewport: light paper
chrome, single-column stacked cards, and the in-grid expanded card with its
chip tray. This extends ADR-0015's md+ treatment down to phones and retires
the breakpoint split for the refine surface.

**Decisions:**

1. **Light theme at every breakpoint.** The phone's dark overlay chrome
   (`bg-[#10231A]` with light-on-dark text) is retired. The picker/editor
   overlay is paper `#F7F5EE` with forest-ink text at all widths — one theme,
   no `md:` split. All existing DESIGN.md tokens; no new colors.
2. **The phone slide-up sheet is removed.** No portal, no nested focus trap,
   no inert machinery, no "YOUR FEED SO FAR" section, no X close button. The
   inline accordion (in-grid expansion, full grid width, green border + mint
   fill, wrapping chip tray) renders at every breakpoint from a single code
   path — one render path per breakpoint is no longer needed because there is
   only one path. The overlay's existing trap contains the panel everywhere.
3. **Esc collapses the expanded panel at every breakpoint** (the md+ behavior
   extends to phones; the sheet's Esc handler was already breakpoint-agnostic,
   so this is the same effect with the sheet gone).
4. **Footer (phone):** scope tally `N TOPIC(S) · M SUBTOPIC(S)` — the same
   runtime formula as md+ (`getFooterScopeCounts`; ALL groups contribute their
   full subtopic count; nothing hardcoded) — above a full-width dark-green
   `#18623D` CONTINUE button (slightly rounded, side margins, white mono
   uppercase, no hairline divider). The embedded `· N PICKS` suffix is removed;
   the tally carries the counts. Edit mode gets the same treatment: EDIT
   chrome, UNSAVED CHANGES indicator, CANCEL + full-width APPLY on the same
   footer pattern. The md+ footer (tally left, CTA right, hairline divider) is
   unchanged.
5. **Recorded divergence (flagged for the owner).** The phone mockup's caption
   reads the bare tally — `N OF M SUBTOPICS` or `ALL M SUBTOPICS` — without
   the md+ caption's `· FEED TUNED` suffix, and the phone collapse control is
   a triangle-only glyph (accessible name via `aria-label`) where md+ shows
   "Collapse ▲". Both divergences follow the mockup; all values remain
   runtime-derived from the existing count helpers. The owner may reverse
   either in review; neither is hardcoded.
6. **Superseded statements.** The out-of-scope note above ("The mobile (< md)
   flow … confirmed as shipped, not modified. A future story may extend the
   light theme to phones") is superseded by this addendum: this story is that
   follow-up. The md+ footer contract, the state machine
   (`topicPickerState.ts`), topic lists/labels, the filter contract, and
   telemetry payloads are unchanged — presentation only.

**Consequences (addendum):**

- One theme, one refine surface, one Esc behavior — the breakpoint split that
  the original decision deliberately test-pinned at both ends is retired for
  the refine surface and the chrome; the footer keeps a phone/md+ layout split
  (stacked full-width CTA vs. tally-left/CTA-right) per the mockup.
- Tests pin the inline accordion at 375px (DOM coverage of the expanded card,
  chip rules, footer formula, triangle-only collapse) and the retirement of
  the sheet; the e12s04/e12s05 source-pin contracts are rewritten accordingly.
- The a11y contrast gates already grade the cream ground at the phone
  breakpoint (the page ground the gates measure); the picker now paints that
  same ground, so no gate extension is required.
