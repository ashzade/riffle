# BUG-2026-12-24T13-28-21Z — Text-only card body text shrinks with extract length

**Date:** 2026-12-24
**Severity:** medium
**Priority:** P2
**Scope:** `src/components/cards/StatementTwistCard.tsx` (text-only Mode B body), `src/components/cards/NarrativeHookCard.tsx` (text-only Mode B body), `tests/textOnlyBodySize.test.ts`
**Status:** fixed — 2026-12-24 (Story: t_7ddfe0a6)
**Story:** t_7ddfe0a6

## Symptom

Text-only (Mode B) cards rendered their body smaller purely because the extract
was longer: the same card showed 18px for a short extract and 13.5px for a
long one on mobile, and 24px → 16px across length tiers on wide screens.
Readers of longer extracts got the least legible text, against the DESIGN.md
legibility floor intent.

## Root cause

Both components carried an identical length-tiered ternary for the Mode B body:
`textOnlyBodyClass` stepped 18px → 16px → 14.5px → 13.5px across char tiers
440/300/180, and `wideTextOnlyBodyClass` stepped 24px → 18px → 16px across
tiers 400/240 (with a desktop bump). Body size was a function of text length,
not of layout mode.

## Fix

One body size per layout mode, line-height 1.6 throughout:

- Mobile (`mode === 'mobile'`): `text-[18px] leading-[1.6]`
- Tablet (landscape via `isWide && !isDesktop`, and portrait via
  `isTabletPortrait`): `text-[20px] leading-[1.6]`
- Desktop (`isDesktop`): `text-[22px] leading-[1.6]`

The `extractLength` tier ternaries (`textOnlyBodyClass`,
`wideTextOnlyBodyClass`) are deleted; every Mode B body usage now uses the
single mode-based `textOnlyBodyClass`. `isLongTextOnly` is retained — it
still drives mobile padding/margin only. Media-mode (Mode A) bodies, titles,
badges, and footers are untouched.

## Verification

- `tests/textOnlyBodySize.test.ts` (8/8): renders both components text-only
  with a ~100-char and ~600-char extract at 390×844, 820×1180, 1024×768 and
  1440×900 (stubbing `globalThis.window` so `useLayoutMode`'s initializer
  computes each mode) and asserts the rendered body font-size class is
  identical for short and long, at 18/20/20/22px respectively.
- Playwright screenshots at the four viewports confirm computed body
  font-sizes 18/20/20/22px with no horizontal overflow.
