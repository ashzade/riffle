# BUG-2026-11-27T17-02-00Z: the reported confirmation promises a global hide the client never confirmed

**Story:** e03s03 — reported-confirmation copy on touch devices.
**Status:** open
**Found by:** external reviewer (`request-review`, agent_team run `r1`/`review`, finding F1), during e03s03.
**Component:** `src/services/mediaSuppression.ts` `reportMediaToServer()` + `src/components/media/RiffleMediaViewer.tsx` `handleReportMedia` / `handleSheetReport`
**Severity:** medium — the copy this story shipped is true on the happy path and false on a path the server can take deliberately (rate limit).
**Relationship to e03s03:** discovered *because* of it. Before the branch the confirmation understated ("hidden from your feed"), which stayed true even when the network write failed. The branch made the claim global, and nobody had ever checked whether the client knows the global write worked.

## Symptom

After one tap, the control reads:

> Reported — hidden for every reader while we look for a replacement

…regardless of whether `/api/report` succeeded. The reader can be told the asset is gone for
everyone while it is in fact hidden only in their own browser.

## Root cause (three facts that compose into the lie)

1. **The client never inspects the response.** `reportMediaToServer` is typed
   `Promise<void>` and swallows both failure modes:

   ```ts
   // src/services/mediaSuppression.ts:349-366
   return fetch('/api/report', { method: 'POST', … })
     .then(() => undefined)
     .catch(() => undefined);
   ```

   There is no `res.ok` check, so a 429 or a 500 resolves exactly like a 200. The Firestore leg
   is likewise `.catch`-guarded, and the function's own header says "a failed/offline request
   never blocks or undoes local suppression" — correct as a UX goal, wrong as a truth claim.

2. **The UI commits to the claim before anything is awaited.** `setMediaReported(true)` runs
   synchronously at `RiffleMediaViewer.tsx:734` (panel path) and again in the sheet path, while
   `reportMediaToServer(...)` is only kicked off afterwards at `:740` / `:792` and its result is
   never observed by the component.

3. **The server can refuse on purpose.** `POST /api/report` sits behind `writeLimiter`
   (`server.ts:832`), which answers 429 under load. `docs/media-reporting.md` §6 documents the
   failure path ("if the server write fails the media stays hidden locally") — the PRD always
   knew this happens; only the copy forgot.

## How to reproduce

1. Run the app against a server with `writeLimiter` saturated (or a proxy that returns 500 for
   `/api/report`).
2. Tap **Report** on a card's Licensing Details sheet.
3. Observe the control reads "Reported — hidden for every reader …" while `/api/reported-media`
   does not contain the asset key, and a second browser on a fresh device still shows the media.

The existing contract suite cannot see this: it *forces* the failure (`Fetch.failRequest` on
`*/api/*`, `tests/mediaReportContract.test.ts:95-99`) and asserts the reported-state copy anyway,
so the one tap the browser tests perform is precisely a tap whose global write failed.

## Fix shape (not attempted here)

Two parts, both small, and the second needs a product decision about wording:

1. `reportMediaToServer` resolves a result instead of `void`:
   `{ persistedGlobally: boolean; reason?: 'rate-limited' | 'unreachable' | 'rejected' }`, derived
   from `res.ok` (an unconfigured Firestore mirror is *not* a failure — the Riffle store is
   authoritative). ~10 lines plus a unit test each for 200 / 429 / network error.
2. The viewer holds `reportOutcome: 'local' | 'global'` and the confirmation renders the truthful
   variant. The candidate sentence — "Reported on this device — we could not confirm the global
   report" — is a copy decision for the product owner, not an engineer's, which is why this is
   logged instead of patched mid-story.

## Why it is logged rather than fixed in e03s03

e03s03's charter is that the affordance must not promise something the code doesn't do, and it
ships that for the copy it owns. This defect is a *different* promise — the client's assumption
that a write succeeded — which reaches into request handling, the store contract, and new
user-facing wording. Landing it inside a copy-clarity story would mix a network-layer change with
two string constants and would have to invent user-facing words nobody approved.
