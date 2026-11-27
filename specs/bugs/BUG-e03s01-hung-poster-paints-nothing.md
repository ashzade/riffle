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

## The guard the first fix needed

Judging the element at the deadline is right, but only when that element is on screen. The
poster `<img>` is mounted by the image branch, so on a card whose *clip* is playing there is no
mounted image and `imgRef.current` is null. Treating null as "did not paint" marked a healthy
video's poster failed, reported it, and called `onMediaFailed` on a slide that was working —
a worse bug than the one being fixed. The timer now says nothing when there is no mounted
poster; once a clip actually fails and image mode mounts the poster, the 8s watchdog (which is
already keyed on `showImageMode`) takes the give-up path.

Consequence, accepted: a card whose clip *and* poster both hang now runs the whole ladder —
clip grace, clip retry, then the poster's own window — so it reaches its plate in ~40s rather
than ~20s. That is the same ladder a hard error walks, and the hang test's budget was raised to
match. The alternative was a faster give-up bought by mis-reporting working media.

## Why this was not caught before

There is no unit test for `RiffleMediaViewer`. The render contract is the only automated guard
on this component, and before e03s01 the suite answered every intercepted request with
`AddressUnreachable`, so `onerror` fired in milliseconds and no watchdog path was ever reached.

## Verification

- `tests/mediaRenderContract.test.ts` → the hang rung asserts, per media element: no `error`
  event, no `load` event, the loading affordance is gone, and either a plate covering the slot
  or the terminal notice. Green after the fix; red with the timer reverted to
  `setImageLoaded(true)` (checked by mutation), and green with the null-ref guard in place.
- The null-ref guard is what keeps a playing clip with a hanging poster from being reported as
  failed media; without it the fix regressed that case.
- Screenshot of the stalled fixture at 24s: the slide shows its gradient plate.
- `npm run typecheck`, `npm run lint`, `npm test` green.

## Outstanding: cover the case the fix nearly broke

No automated test exercises **clip healthy, poster hanging** — the exact case where the
first version of the fix marked a working video as failed media, because the poster
`<img>` is mounted only by the image branch and a null ref was read as "did not paint."
That regression was found by trace, not by a test.

Recipe for the next session:
1. `tests/fixtures/mediaRenderContract.entry.tsx` — add a frame with
   `media: { video: MEDIA_VIDEOS.playable, poster: MEDIA_IMAGES.never }` and a matching
   expectation in `EXPECTED_SLIDES`.
2. Measure three things for it: the slide's plate count, `imageLoaded`, and whether a
   replace job landed for the card. Assert the clip is **not** reported failed and that
   the slide ends with paint.
3. Confirm the `paint` metric cannot satisfy this silently: `slotCover` counts a playing
   video as a plate, so paint alone stays green even if the poster path misbehaves. The
   failure-report assertion is the one that bites.
4. Mutation-prove it: delete the `if (!img) return` guard in the poster deadline, watch
   the rung go red, restore.

Status: not started, because the implementing session ran out of context before writing it.

## Where the pieces are (located, not yet used)

- Cards are declared in `tests/fixtures/mediaRenderContract.entry.tsx`: `baseCard()` plus
  `hookCard` (dead image), `twistCard` (`mediaType: 'video'`, `videoUrl: DEAD_VIDEO`,
  `videoThumbnailUrl: DEAD_THUMB`), `summaryCard`, `IntroCard`. Add the new case as a
  fourth card there, alongside `twistCard`.
- `window.__e03s01Run` is read from `?run=` and defaults to `fail`; the hang run drives the
  existing `media that hangs forever...` test in `tests/mediaRenderContract.test.ts`.
- Which URLs stall is decided by the **driver's CDP Fetch interception in the test file**,
  not by the fixture — see the `requests the browser paused and never answered` field. The
  new fixture needs a distinct poster URL so the driver can stall the poster and let the
  clip answer.
- `recordMedia()` already captures per-element outcomes (`card`, `tag`, `src`, `ok`,
  `mediaBox`, `slotBox`) via a capture-phase window listener installed before first
  render. That is the hook to assert "the working clip was not reported failed" — do not
  add a new one.

Status: still not started. The implementing session spent its remaining context locating
the above and stopped rather than write assertions it could not measure.
