# Story e12s05 — Edit flow + end-of-picks + Saved drawer

**Epic:** e12-topic-selection-personalization · **Decision record:** ADR-0013 · **Source brief:** `docs/hermes/2026-12-16/03-e12-handoff-briefs.md` (Brief e12s05)
**Depends on:** e12s03, e12s04
**Type:** feature (client/UI) · **Status:** backlog

## Scope (plan §2.3, §2.4, §2.5, §5.6, §5.7)

- Editor screen ("Your topics", CANCEL + UNSAVED CHANGES indicator, APPLY · N TOPICS,
  per-card REFINE).
- Top-chrome icon + Saved-drawer "YOUR TOPICS" section (sub-topic rows or "All N subtopics",
  EDIT TOPICS, "Your feed only shows these topics." note) — both lead to the editor.
- End-of-picks screen — "That's the end of your picks":
  - **ADD A TOPIC chips only for unselected groups with ≥1 serving card** (today that excludes
    LOST_INGENUITY/CELESTIAL_ODDITIES);
  - EDIT TOPICS; BROADEN YOUR TOPICS →; SHOW EVERYTHING → `groups: []` + refetch.
- Deselect-all-in-editor ≡ show everything.
- Telemetry: `FEED_PREFS_OPENED`, `FEED_EXHAUSTED_SHOWN`.
- APPLY/CANCEL run the §5.4 version/abort rules.

## Required reading

plan §2.3–§2.5/§5.6/§5.7; mockups `docs/assets/onboarding/mobile-edit-topics.png`,
`mobile-end-of-picks.png`, `mobile-saved-drawer.png`; e12s03 prefs store; Saved drawer component.

## Acceptance criteria

- Screenshots at 375 (drawer/editor/end-of-picks).
- Tests for APPLY/CANCEL/deselect-all/chip-eligibility (0-serving-card groups never get a chip).
- Exhaustion screen replaces any bare empty state.
- typecheck/lint/test green.

## Stop conditions

- Chips are data-driven only — no hardcoded group lists.
- Don't touch ranking.

## Verify

```
npm run typecheck && npm run lint && npm run test
```