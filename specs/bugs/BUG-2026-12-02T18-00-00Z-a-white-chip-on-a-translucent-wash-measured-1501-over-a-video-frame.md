# BUG-2026-12-02T18-00-00Z — the muted-video chip put white text on a translucent wash

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `src/components/media/RiffleMediaViewer.tsx` (the "Tap to unmute" chip, the retry chip)
**Status:** fixed — both chips paint the DESIGN.md ink instead of a wash over the frame
**Fixed:** 2026-12-02
**Story:** found by the e05s02 gate on the first run that drove the phone; #817
**Anchors:** `specs/verifications/A11Y_BASELINE.md`, `DESIGN.md`

## Symptom

The first gate run that actually drove the deck and the phone column reported a contrast finding no
instrument had produced before:

```
a11y: 1280x800 —       .bottom-3 — measured 1.50:1 (floor 4.5:1) — ink #ffffff on ground #d3d3d4
                       across 126 glyph pixel(s); axe could not resolve this background
```

## Root cause

`bg-black/70` over a video frame is not black. It is 70% of whatever the frame is painting, and the frame
behind this chip was a light grey poster, so the composited ground was `#d3d3d4`. White text on `#d3d3d4`
is 1.50:1 — the least contrast the gate has ever measured, and it was invisible for two independent
reasons:

1. axe declines to grade text whose background is translucent, and reports `incomplete`, not a violation.
2. The chip only exists on a slide the gate never reached, because the phone pass drove nothing
   (BUG-2026-12-01T16-00-00Z).

## Fix

Both chips now carry `bg-[#10231A]` — the DESIGN.md ink — with the `backdrop-blur-md` removed, so the text
sits on a colour the page paints rather than on a frame chosen at runtime. White on `#10231A` is 15:1.

## Verification

The gate confirms it the way it confirmed the flagship hint: the run stopped reporting the finding, and
printed `stale baseline row: color-contrast on /feed was not reported this run; the finding it waives is
gone, so delete the row`. A temporary baseline row was added for the finding and deleted once the fix
landed; the row's life is the evidence.

## Regression guard

The pixel oracle already fails closed: a node whose measured ratio is below the floor is a finding, and an
overlay that axe cannot resolve is graded from shots rather than skipped. No new guard was needed — the
guard that was missing was the drive that reaches the slide.
