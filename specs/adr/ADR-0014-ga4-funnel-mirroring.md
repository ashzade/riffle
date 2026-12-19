# ADR-0014 — Google Analytics (GA4) funnel mirroring, env-gated

Status: Accepted | Date: 2026-12-18 | Story: owner request recorded directly (riffle-ops chat, 2026-12-18; no epic) | Supersedes: —

## Context — what was true in the repo when this decision was recorded

- **No third-party analytics exists.** A repo-wide search for `gtag`, `googletagmanager`, `google-analytics`, and GA measurement IDs returns zero hits in `src/`, `server/`, `server.ts`, and `index.html` (verified at `efec6ea`). The only analytics surface is first-party: client event recording (`src/services/telemetryService.ts`) feeding `server/telemetryQueue.ts` and cumulative rollups in `server/analyticsStore.ts` (`METRICS_VERSION = 2`, `server/analyticsStore.ts:28`), exposed admin-gated at `GET /api/telemetry/metrics` and `GET /api/telemetry/dcr` (PRODUCT.md:20).
- **The funnel events GA would mirror already have named client emit points.** `recordTopicView` (`src/services/telemetryService.ts:446`), `recordCardView` (`:465`), `recordTopicComplete` (`:474`), `recordShare` (`:487`), and the depth-conversion recorders `recordDeepDive` (`:426`), `recordGoDeeperOpen` (`:624`), `recordRelatedTopicClick` (`:382`). The north-star DCR counts exactly `DEEP_DIVE_EXPAND`, `GO_DEEPER_OPEN`, `RELATED_TOPIC_CLICK`, `TOPIC_COMPLETE`, `TOPIC_SAVE`, and `SHARE` (PRODUCT.md:20).
- **The frontend reads no environment configuration today.** No `import.meta.env` reference exists in `src/`; configuration lives in client constants (`src/config/feedConfig.ts`) and server-side env. `tsconfig.json` already carries `"types": ["vite/client"]`, so a `VITE_`-prefixed build-time variable is typed and available with no new dependency.
- **The app is a single view with no router.** `package.json` carries no `react-router`; `src/App.tsx:103` reads `window.location.search` directly. A GA4 `page_view` therefore fires once per load; topic transitions are events, not route changes.
- **No Content-Security-Policy would block Google's script.** `server.ts:497` runs `helmet({ contentSecurityPolicy: false })`; the built `index.html` is served from `dist/` (`server.ts:1738-1740`).
- **The product's privacy posture is explicit and narrow.** Share URLs deliberately carry no sharer identifier ("privacy requirement in §4", `src/utils/shareUrl.ts:11`); YouTube embeds use `youtube-nocookie.com` (`src/utils/youtubeEmbed.ts:34`, `src/components/media/RiffleMediaViewer.tsx:1221`). No cookie banner or consent store exists anywhere in the app. GA4's default cookie (`_ga`, a rotating client identifier; GA4 does not persist IP addresses) is the first third-party-set identifier this app would carry. The owner weighed that trade-off on 2026-12-18 and accepted it.

## Decision

Riffle ships Google Analytics 4 support as an env-gated mirror of the existing reader funnel: the gtag.js loader loads only when a build-time measurement ID (`VITE_GA_MEASUREMENT_ID`) is set, and when enabled sends one `page_view` per app load plus five custom events — `topic_view`, `card_view`, `topic_complete`, `share`, and `deep_dive` — emitted from the existing telemetry recorders, with the three depth-conversion gestures distinguished by a `gesture` parameter (`expand` | `go_deeper_open` | `related_click`). Unset or empty ID means zero GA code paths execute: no script, no dataLayer, no events.

**In scope:**

- A GA module (loader + event emitter) that no-ops when the measurement ID is unset, wired at the existing `telemetryService` recorders — one choke point per event, no component-level duplication.
- Event parameters limited to content identifiers (`topic_id`, `card_id`, share `channel`, `gesture`); no device identifier, no user identifier, no free-text values.
- Tests pinning both halves of the gate: nothing fires with no ID; the event-name/parameter contract fires with one (fake loader, no network).
- This ADR recording the privacy trade-off the owner accepted.

**Out of scope:**

- Consent banner / Consent Mode v2 — owner ruled it unnecessary for the Canada-first audience; revisit only if EU/UK traffic becomes material (see Alternatives).
- Server-side Measurement Protocol mirroring — the first-party `analyticsStore` remains the source of truth for DCR; GA is a lens on acquisition and device context, not a replacement.
- Google Signals, remarketing, and ad features — remain off in the GA property.
- Tag Manager (GTM) — direct gtag.js only; no container layer.
- Any change to `analyticsStore.ts`, `telemetryQueue.ts`, or the DCR computation — confirmed as shipped, not modified.

## Consequences

**What must now be true:**

- GA activity requires `VITE_GA_MEASUREMENT_ID` to be set in the build environment (Render) and a redeploy; until then the shipped code is inert.
- The GA event names and parameters in the module must match the contract pinned by tests; a renamed event silently orphans GA dashboards.
- Any future change to the DCR conversion-event set (PRODUCT.md:20) must be mirrored in the GA module or the two funnels drift.

**What is no longer true:**

- "Riffle loads no third-party analytics script" is no longer true once the measurement ID is set. This ADR is the record of that exception: GA4's `_ga` cookie, accepted by the owner, with no reader-facing banner.

**What is not yet true:**

- No GA4 property exists yet; nothing is live until the owner creates one at analytics.google.com and sets the ID in Render. This ADR records the decision, not the deployment.

## Alternatives considered

- **Pageview-only GA4** (offered to the owner; funnel mirroring was chosen). Mechanism of failure: GA would report traffic volume but could not tie topic engagement to acquisition source or device — the marginal value of adding GA over the first-party store would be near zero, and the events would be bolted on later anyway.
- **Consent Mode v2 with a consent banner.** Mechanism of failure: every measurement gates on a reader decision most readers never give, collapsing the sample; and a banner is reader-facing friction on a product whose pitch is frictionless reading. Canada-first audience (PIPEDA/CASL do not require a banner for analytics cookies the way ePrivacy does). Revisit if EU/UK traffic becomes material.
- **Server-side Measurement Protocol.** Mechanism of failure: doubles the event surface (every server event path needs a GA twin), puts GA knowledge inside the server, and loses gtag's built-in batching and deduplication — for a mirror whose source of truth is already first-party.