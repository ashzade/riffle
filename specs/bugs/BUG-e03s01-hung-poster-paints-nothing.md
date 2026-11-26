# BUG-e03s01: a hung poster was declared loaded and painted nothing

**Found by:** `tests/mediaRenderContract.test.ts` → "media that hangs forever is abandoned and
still paints a plate", added in e03s01.
**Component:** `src/components/media/RiffleMediaViewer.tsx`
**Severity:** high — every media slide on a network that stalls rather than errors.

## Symptom

On a card that carries a video (or a YouTube embed) with a poster, when the poster request
neither loads nor errors — a hanging TCP connect, which is what a saturated or blocked CDN
looks like from the client — the slide ends on an `<img>` at `opacity-100` painting nothing
over the container's own dark background. No plate, no fallback notice, and the loading
affordance is gone, so the reader has nothing to wait on and nothing to look at.

Measured from the fixture under CDP `Fetch` interception with every media request left
unanswered:

```
+21.8s  StatementTwistCard  liveMedia=[{tag:IMG, painted:false, slotPlate:0}]
                            slidePlates=[]  backgroundColor=rgb(16, 35, 26)
```

`painted:false` is `complete && naturalWidth > 0`: the element had no bitmap. `slotPlate:0`
means no gradient covered the box it occupied. `rgb(16, 35, 26)` is the bare container.

## Root cause

Two timers race on the same element and the wrong one wins.

`RiffleMediaViewer.tsx` arms the intended give-up path at 8s — the comment above it reads "A
hanging load must reach the same designed fallback as a hard error" — but that effect returns
early for video mode, which is exactly the card type that carries a poster for a clip. The
only timer left running for that poster was:

```ts
const t = setTimeout(() => setImageLoaded(true), 10000);
```

It asserted success from the passage of time rather than from evidence. Marking the poster
loaded did three damaging things at once: it set `opacity-100` on an element with no bitmap,
it unmounted the `!posterOk` plate the video branch had already painted, and it satisfied the
`imageLoaded || imageFailed` guard that the 8s watchdog checks before arming — so the correct
fallback could never run afterwards.

## Fix

End the grace window by asking what painted, and route the answer through the existing
give-up path:

```ts
const t = setTimeout(() => {
  const poster = imgRef.current;
  if (poster?.complete && poster.naturalWidth > 0) setImageLoaded(true);
  else handlePosterError();
}, 10000);
```

`handlePosterError()` retries the unproxied URL, and on a second failure marks the poster
failed, which restores the plate. The behaviour is bounded: two 10s windows at worst, and the
retry is the same one a hard error already takes.

## Why this was not caught before

There is no unit test for `RiffleMediaViewer`. The render contract is the only automated guard
on this component, and before e03s01 the suite answered every intercepted request with
`AddressUnreachable`, so `onerror` fired in milliseconds and no watchdog path was ever reached.

## Verification

- `tests/mediaRenderContract.test.ts` → the hang rung asserts, per media element: no `error`
  event, no `load` event, the loading affordance is gone, and either a plate covering the slot
  or the terminal notice. Green after the fix; red with the timer reverted to
  `setImageLoaded(true)` (checked by mutation).
- Screenshot of the stalled fixture at 24s: the slide shows its gradient plate.
- `npm run typecheck`, `npm run lint`, `npm test` green.
