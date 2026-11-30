# BUG-2026-11-28T17-40-00Z — tiny-text and the legibility floor disagree about the category link

**Story:** e01s02 — tiny text and the legibility floor.
**Severity:** P3 — one 11px link on the narrow card layout. Cosmetic, persistent, and currently owned by
nobody.
**Found while:** tracing the `tiny-text` finding left over after e01s02 put functional text on the floor.
**Status:** open.

## Symptom

`src/components/cards/StatementTwistCard.tsx:104` renders `topic.categoryLabel` as an outbound source
link:

```
font-mono font-medium uppercase tracking-[0.14em] leading-[1.35] text-[#5B6B61]
wide ? 'text-[13px]' : 'text-[11px]'
```

At the mobile layout it is 11px. The P1 detector reports it as `tiny-text` ("text below 12px"), and it
appears in `specs/verifications/FEED_AUDIT_BASELINE.md` as counted row 3.

## Why it is a disagreement and not a defect

Two thresholds in this project do not agree, and both are load-bearing:

- **DESIGN.md** states the legibility floor as 11px minimum, with the ramp step above it being 12px.
  Under that rule, 11px is legal, and e01s02's job was to bring text *up to* it.
- **impeccable's `tiny-text`** classifies this node as body copy and requires 12px.

Moving the link to 12px would satisfy the detector and break the ramp: 12px is not a step in the type
scale this card's labels were unified onto in e01s02, and the same link renders at 13px in the wide
layout. Moving it to 13px everywhere would make a category label as large as the statement it labels.

So the row stays counted, with this record as its owner. The gate reports it; nothing suppresses it.
The choice this document declines to make is whether DESIGN.md's floor or the detector's threshold wins
— which is a design decision, not a test failure.

## What would close it

Either a decision that the floor is 12px for anything the detector can call body copy — which would
re-open e01s02's unification — or a detector configuration that classifies `tracking-[0.14em] uppercase
font-mono` runs as labels, which is what they are and would make the finding go away honestly.

## Not in scope for e01s03

`specs/epics/archive/e01-feed-design-completion/e01s03-intro-fan-occlusion.md` owns the intro fan: its occlusion
findings and its 9.5px labels. The baseline previously listed e01s03 as this row's owner, which named a
story that would never fix it.
