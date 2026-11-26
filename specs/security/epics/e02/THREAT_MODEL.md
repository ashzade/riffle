# Threat Model — Epic e02 (Depth & Conversion Closure)

**Flow:** `build_epic` step 0 · `security-review` scope pass
**Epic:** e02 — Depth & Conversion Closure (`specs/epics/e02-depth-conversion-closure/epic.yaml`)
**Epic risk:** **MEDIUM** — the epic adds no route, but its output is the
north-star number, and that number is unsigned client input.
**e02s03 risk (the story being built):** **NONE** — two copy sites, one
arithmetic expression, one scope document. No route, store, secret, or parsed
input.

Every anchor below was re-read this session. Two things the planning notes
assumed turned out not to exist, and are corrected here rather than repeated:

- There is **no `GATE_PASSWORD`** in this repository
  (`grep -rn GATE_PASSWORD --include='*.ts' --include='*.example' .` → nothing).
  The gate is `ADMIN_API_KEY` (`.env.example:109-112`, `requireAdminAuth`, used
  at `server.ts:756` and `:771`). Any smoke or security story that asserts a
  403/503 password behaviour is asserting a route that is not there.
- Conversion state is **in-memory, per process**: `activeSessions` and
  `depthConvertedSessions` are `Map`/`Set` keyed by `event.deviceId`
  (`server/telemetryQueue.ts:330-347`), read by `getDepthConversionRate()`
  (`:525`). There is no `depthConversionStore`, and `/api/metrics/depth-conversion-rate`
  is not a route — the reader is `GET /api/telemetry/dcr` (`server.ts:1341`).

## Surface area touched by the epic

| Surface | Anchor | Change | Threat? |
|---|---|---|---|
| Client event builders | `src/services/telemetryService.ts:220` (`buildDepthConversionEvent`), `:230` (`buildDeckOpenEvent`), `:566` (`recordGoDeeperOpen`) | `DECK_OPENED` dropped from the conversion payload; `trigger: 'swipe'` added; new footer builder | no — payload shape |
| Emission point | `src/App.tsx:954`+ (`handleKeepReading`), `src/components/TopicRow.tsx` | `GO_DEEPER_OPEN` moves from mid-swipe to the footer tap, after chapters land | no |
| Server conversion set | `server/telemetryQueue.ts:333-348` | `DECK_OPENED` no longer marks a device converted | no |
| Read model | `server/metricsStore.ts`, `server/analyticsStore.ts` | deck-open kept as funnel stage | no |
| Telemetry routes | `server.ts:1297` (`POST /api/telemetry/event`), `:1324` (batch), `:1341` (`GET /api/telemetry/dcr`), `:1346` (`GET /api/telemetry/metrics`), `:1461` (`POST /api/metrics/event`) | unchanged by the epic | **yes — T1, T2** |
| Measurement harness | `scripts/dcr-inflation-measure.mjs` | new: spawns a server, drives Chromium, posts probe events | **yes — T4** |
| Chapter promise (e02s03) | `src/App.tsx:984-1018`, `src/components/cards/SummaryCard.tsx:138,417-422` | honest copy | no |
| Scope document (e02s03) | `specs/product/SCOPE_LATEST.yaml` | records that source opens never credit DCR | no |

## Threats

### T1 — The north-star metric is unsigned input keyed to a self-declared identity

`POST /api/telemetry/event` (`server.ts:1297-1323`) destructures `deviceId`,
`sessionId`, `cardId`, `topicId` and `eventType` straight off the request body.
Its only validation is that `eventType` is truthy; a missing device becomes
`'anonymous_device'`; the sole control is `telemetryLimiter`. The handler calls
`enqueueTelemetryEvent`, which then does two things with that identity:

```
if (event.deviceId) { activeSessions.set(event.deviceId, now); …
  if (DEEP_DIVE_EXPAND | GO_DEEPER_OPEN | RELATED_TOPIC_CLICK
    | TOPIC_COMPLETE | TOPIC_SAVE | SHARE) depthConvertedSessions.add(event.deviceId) }
```

So DCR = |devices that posted one of six strings| ÷ |devices that posted
anything| (`server/telemetryQueue.ts:330-347`, `:525`). A single script with six
fabricated ids produces six conversions and a 100 % rate. The device JWT minted
at `/api/auth/device-handshake` (`server.ts:1259`) is **not** required to emit.

**Epic effect: reduces, does not introduce.** e02s02 removed `DECK_OPENED` from
the conversion set, which deletes the cheapest inflation class — auto-advance and
any synthetic swipe used to count as depth. The remaining six are deliberate
actions. Authenticating the intake is e04s02's question, not this epic's.

### T2 — Telemetry reads are public while operational controls are keyed

Admin endpoints require the bearer key (`requireAdminAuth` + `ADMIN_API_KEY`,
`server.ts:756`, `:771`). `GET /api/telemetry/dcr` (`:1341`) and
`GET /api/telemetry/metrics` (`:1346`) have **no middleware at all** — the
analytics dashboard payload (`getAnalyticsDashboardMetrics()`) is readable by
anyone who can reach the host. The epic does not change either route, but it
changes what the exposed number means, so the honest statement to publish is:

> These are directional, client-reported numbers on a process-local denominator.

### T3 — Metric integrity across a deploy

Two stores with different lifetimes back the same story: `activeSessions` /
`depthConvertedSessions` reset on every process start, while the analytics
rollups are cumulative lifetime counters. A deploy that narrows the conversion
set will therefore not produce a clean before/after on one dashboard, and
`DECK_OPENED` is still *ingested and reported* — the event is not the tell that
an old build is running. The harness prints `deckOpenedSeen` on every run
(`scripts/dcr-inflation-measure.mjs:523`, surfaced at `:606`, `:614`, `:639`) so
this is caught with evidence. Reviewers should treat any "DCR did not move" claim
that does not name which counter it compares as unproven.

### T4 — The measurement harness runs a browser with an unauthenticated CDP port

`scripts/dcr-inflation-measure.mjs` is dev-only **by construction**: it creates
its own `DATA_DIR`/`LOG_DIR` under `/tmp` (`:99`, `:127`) and spawns the server
against them with `NODE_ENV=development` (`:130`), so it cannot write production
deck or metrics data. Its assertions use synthetic ids (`probe-<event>-…`,
`:165`), never real user identities. The residual risk is local: it launches
Chromium with `--remote-debugging-port=9413` (`:59`, `:222`, `:230`) on
loopback, and any process on the machine can drive that browser for the seconds
the run lasts. Acceptable for a dev script; do not run it on a shared host.

### T5 — e02s03: the honesty defect is a truthfulness risk, not an injection risk

The chapters route answers only `{ chapters, hasMore }` (`server.ts:1227`), yet
the zero-chapter branch (`src/App.tsx:985-994`) marks the topic seen and
completed, which reaches `fullArticleCovered`
(`src/components/FeedContainer.tsx:869-872`) and renders "every chapter covered"
(`src/components/cards/SummaryCard.tsx:419-420`). The story removes a claim the
client cannot verify. No new input is parsed, no new output crosses a trust
boundary; the only user-visible change is copy.

## Vulnerability categories reviewed

| Category | Applies? | Evidence |
|---|---|---|
| Injection / input validation | no delta | intake untouched; no new parsing |
| AuthN / AuthZ | no delta (pre-existing) | `/api/telemetry/*` unauthenticated before and after (T1, T2); admin gate unchanged |
| SSRF | not touched | media proxy is e04s02's scope |
| Secrets exposure | no delta | `ADMIN_API_KEY` / `AUTH_JWT_SECRET` handling untouched; harness logs no secret |
| PII | no delta | identity is a random device id chosen by the client, unchanged |
| Data integrity (metric) | **yes** | T1, T3 |
| Availability | no delta | `telemetryLimiter` unchanged; harness binds loopback only |

## Gate decision

- Blast radius for e02s03: two copy sites, one expression, one document.
  Impact score below the `grill-me` threshold — no session needed.
- Steps 1-3 of the cycle are already satisfied: context surveyed, tasks authored
  by `plan-work` (`e02s03-tasks.yaml`, 3 runnable tasks), branch
  `fix/dcr-depth-conversion-closure` with a green baseline (426 tests / 422 pass /
  0 fail).
- T1 and T2 are recorded here as **accepted for e02** and handed to e04
  (`e04s02` security review, `e04s01` post-deploy smoke), which is where an
  authenticated intake and a truthful dashboard claim get fixed together.
