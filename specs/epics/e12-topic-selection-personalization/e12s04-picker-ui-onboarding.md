# Story e12s04 — Picker UI + onboarding integration

**Epic:** e12-topic-selection-personalization · **Decision record:** ADR-0013 · **Source brief:** `docs/hermes/2026-12-16/03-e12-handoff-briefs.md` (Brief e12s04)
**Depends on:** e12s03
**Type:** feature (client/UI) · **Status:** backlog

## Scope (plan §2.1, §2.2, §5.5, §5.10)

- Full-screen picker after Row-0 intro dismissal (deep links bypass).
- Card states + target split — check circle is the sole select target (≥48px, toggles both
  directions); card body/REFINE opens the refine surface.
- Refine panel/sheet/chips per breakpoint; runtime-derived counts (§2.6).
- **Hide groups with 0 serving cards** (D11 — data-driven via the e12s02 measurement or a
  serving-count endpoint).
- SKIP → `{groups: []}` once-per-device flag; CONTINUE → save + close + first filtered fetch.
- Telemetry: `TOPIC_PICKER_SHOWN`, `TOPICS_SAVED`.
- AA contrast, `aria-pressed` chips, focus-trapped sheet.

## Required reading

plan §2.1/§2.2/§5.5/§5.10; mockups `docs/assets/onboarding/onboarding-{desktop,tablet,mobile}.png`
+ `card-states.png`; `src/components/IntroCard.tsx` + `src/App.tsx` onboarding wiring; ADR-0006.

## Acceptance criteria

- `impeccable detect` clean + headless screenshots at 375/768/1440.
- Tests for the state machine (select/deselect/refine/continue/skip) + empty-group hiding.
- No feed fetch or impression while open (pinned by test).
- Never re-prompts after SKIP/CONTINUE.

## Stop conditions

- Don't invent topic lists or labels — derive from `curationConfig.ts` + the D6 map.
- Don't re-open the intro cadence question (ADR-0006 stands).

## Verify

```
npx impeccable detect
npm run typecheck && npm run lint && npm run test
```