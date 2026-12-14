# 04 — Competitor Research Notes (first pass)

Date: 2026-12-14 · Author: riffle-ops (Hermes) · Status: findings draft for owner review
Companion: `03-competitor-feature-ux-research-plan.md` (questions + sources; written before any lookups).

**Scope note:** the owner's answer to Decision D4 was a bare "D4" with no competitor set named
(open question A14). This pass therefore used the repo's existing benchmark set (WikiScroll,
WikTok, WanderWiki) plus discovery results. Every claim below carries a source URL and the
access date 2026-12-14; anything not independently verified is marked UNVERIFIED. No claims
are made about what Riffle should build — §5 feeds 03's question list only.

## 1. WikiScroll — two unrelated products share the name

### 1a. WikiScroll (web app / PWA) — wikiscroll.com
- Independent reader, not a Wikimedia product; source: github.com/Golps/WikiScroll.
- Positioning: "Turn doomscrolling into discovery"; 20-second discovery moments; images are
  public-domain / CC0 works from Wikimedia Commons.
- Interaction: swipe left = skip, swipe right = save, long-press / Spacebar = Ambient Mode
  (distraction-free reading); keyboard hints; two-finger trackpad swipes; responsive cards.
- Curation controls: topic selection (or random mix with all off); an **Article Depth slider**
  (Popular → Known → Balanced → Niche → Obscure, based on readership).
- Unique civic mode: **"Help Wikipedia"** — discovers articles you can help improve, labeled by
  help type ("Needs citations", "Short article"); filters by work type, varies by language.
- Wikivoyage travel vertical: country/region + trip-style filters, map context (Leaflet /
  OpenStreetMap / Nominatim), controls separate from Wikipedia topics.
- Persistence: collections (shareable snapshot links with message-app previews), reading
  history, gentle stats (today's count + weekly chart, tracked per source); **explicitly no
  streaks or daily goals**; no account — preferences/saved/history stored in the browser.
- 15 languages; mature/sensitive topics hidden by default with an opt-in toggle; offline
  reading of cached articles via service worker; cards preload ahead.
- Content freshness caveat (stated): articles prepared weekly from Wikimedia public data for
  English — a recent edit can take a week or more to appear.
- Anti-engagement stance (verbatim): "Follow your curiosity, not an engagement score… They do
  not train a feed around your last swipe."
Source: https://wikiscroll.com/ (accessed 2026-12-14)

### 1b. "WikiScroll: Scroll & Learn" (iOS app) — App Store id6742419984
- Developer **Burak Kose** — appears unrelated to the wikiscroll.com web app (Golps); same
  name only. UNVERIFIED whether any relation exists.
- Monetized + ad-supported: subscriptions Weekly 59,00 kr / Yearly 299,00 kr, Lifetime
  249,00–399,00 kr (Norwegian krone listing); App Store age rating notes "Contains:
  Advertising".
- Tracking: privacy labels list Identifiers + Usage Data **used to track you** across other
  companies' apps/sites, plus Diagnostics linked to identity.
- Features: random-article swipe, Timeline (On This Day) mode, topic personalization, home-screen
  widgets, 8 languages, iOS 15+.
- Accessibility: "The developer has not yet indicated which accessibility features this app
  supports."
Relevance: the monetization/tracking pole of this category — a contrast case for Riffle's
anonymous, zero-ad, zero-tracking posture (and a WCAG-posture contrast for ADR-0001).
Source: https://apps.apple.com/no/app/wikiscroll-scroll-learn/id6742419984 (accessed 2026-12-14)

## 2. WikiTok — wikitok.io (Isaac Gemal)
- Launched February 2025; idea originated from a Tyler Angert tweet ("all of wikipedia on a
  single, scrollable page") + James Cham reply; Gemal built it in one late-night session with
  AI coding helpers. MIT license; TypeScript/React; has its own (contested-notability) Wikipedia
  article; Wikimedia Foundation spokesperson publicly called it "a great example" of experimental
  ways to interact with Wikipedia.
- Original form: random Wikipedia article snippets with full-screen images + short excerpts,
  "Read More" out-link, 14 languages, PWA (github.com/IsaacGemal/wikitok; React 18 + Vite +
  Tailwind).
- Current form (wikitok.io): **personalised feeds** — News, Popular, For You; "Swipe left or
  right to instantly update your preferences"; "**Tap to expand and go deeper**"; then "read,
  listen or follow a journey"; "Infinity" = every article as a sphere in a 3D map placed by
  meaning, coloured by subject; Search/Save/Comment/Chat/Share/**Level Up**/Learn; **free
  account required** for full features.
- Traction: developer estimates ~500k people have tried it (Seattle Times interview) —
  UNVERIFIED, self-reported; no analytics source.
Sources (all accessed 2026-12-14): https://wiktok.io ·
https://en.wikipedia.org/wiki/WikiTok ·
https://arstechnica.com/gadgets/2025/02/new-wikitok-web-app-allows-infinite-tiktok-style-scroll-of-wikipedia ·
https://seattletimes.com/business/what-if-tiktok-and-wikipedia-had-a-baby ·
https://github.com/IsaacGemal/wikitok

Relevance: "tap to expand and go deeper" is the closest existing analogue of Riffle's
DEEP_DIVE_EXPAND — but over random snippets (no curated narrative decks, no hook→fact-card
structure), account-gated, and gamified (Level Up), which cuts against Riffle's
optimize-for-learning-value ethics (PRODUCT.md §Positioning).

## 3. WanderWiki — iOS (Antti Aittamaa, lagerland.app)
- iPhone/iPad, iOS 18.2+; no account; App Store privacy label "**Data Not Collected**"; no ads;
  independent, not affiliated with the Wikimedia Foundation. Requests go only to Wikipedia's
  public API + image server; no third-party SDKs, no server of its own.
- Model: **20 free articles/day**; Premium $1.99/mo, $8.99/yr, $24.99 lifetime (also Weekly
  $0.99 and a $1 "Support the Developer" IAP); 1-week free trials; Family Sharing on all tiers.
- Personalisation without tracking: "For You" (Premium) built from **16 declared interest
  topics** chosen in one-screen onboarding, drawn from Wikipedia categories behind those
  topics, computed **on-device**; correctable via long-press ("less like this", "not
  interesting", hide article).
- Content surfaces: random deck; 16 topic decks; **Today in History** (Premium — events,
  births, deaths, holidays; 19 languages; daily notification can name one pick); full-article
  reader with **Listen** (read aloud) + progress memory + reading-time estimates; saved
  articles **download offline** into folders (no sync); swipe feed itself needs a connection.
- Habit mechanics: streak reminders + weekly recap sharing — note this sits in tension with
  Riffle's no-streak stance; WikiScroll-web shares that stance (see §5.8).
- Widgets: On This Day (with photographs), Reading Year, Continue Reading, Got a Minute
  (pick 2/5/10/20 min), Two Doors (one in-interests, one out); full-page on iOS 27; Siri
  "Surprise me with WanderWiki"; Control Center / Lock Screen / Action button controls.
- Scale: 32 Wikipedia editions, 40 app locales; actively developed — v2.2.2 shipped ~20h
  before access (widget expansion changelog).
- Traction signal: "This app hasn't received enough ratings or reviews to display an
  overview"; launch self-post to r/apps 2026-03-11 (1 point, 0 comments at access).
- Developer's stated philosophy (journal, Feb–Nov 2026): session length "is the one number
  where I want WanderWiki to come in below the competition"; success test = "did I just read
  something the algorithm would not have shown me, and did I close the app before I lost ten
  minutes I didn't mean to lose?"
Sources (all accessed 2026-12-14):
https://apps.apple.com/us/app/wanderwiki-swipe-to-discover/id6758459119 ·
https://lagerland.app/alternatives/wikipedia-app/ ·
https://lagerland.app/journal/reading-without-a-feed/ ·
https://lagerland.app/journal/how-to-find-interesting-wikipedia-articles/ ·
https://www.reddit.com/r/apps/comments/1rqsx5m/i_made_a_swipebased_wikipedia_explorer_and_its/

Relevance: the ethically closest neighbour to Riffle (anonymous, calm, no tracking, anti-feed)
— but article-level (whole articles, not fact decks), freemium-monetised, and streak-driven.

## 4. Discovery results (adjacent products, lighter pass)
- **Scrollopedia** — "Wikipedia truly bingable": selectable categories, custom page lists
  (Reddit r/wikipedia launch post, 2025).
- **Swipe Wiki / Wikitter ("Scroll & Learn") / Pocket Wiki** — the App Store "customers also
  bought" cluster around Wikipedia swipe/feed readers; category is crowded at the shallow end.
- **Official Wikipedia app** — Explore tab (current events, popular articles, On This Day,
  freely-licensed photos): the incumbent surface every product here differentiates against;
  Wikimedia Foundation runs a 2026 download campaign ("Want to learn more?").
- **Kiwix** — whole-encyclopedia offline; a different problem (offline access, not discovery),
  cited by WanderWiki's own journal as the offline answer.
- **Depths of Wikipedia** (Instagram, Annie Rauwerda) — human curation of weird Wikipedia
  entries; the social-media analogue of Riffle's narrative-hook curation.
Sources: as per search-result listings above; accessed 2026-12-14.

## 5. Cross-cutting observations (input to 03's question list — not proposals)
1. **User-facing depth control** exists only in WikiScroll-web (readership-based
   Popular→Obscure slider). Riffle's quality gate is pipeline-side only; no competitor was
   observed offering a reader-tunable depth/obscurety control.
2. **"Go deeper" expansion** exists (WikiTok) but as snippet expansion; none of the observed
   competitors has Riffle's hook→fact-cards→deep-dive deck structure with a 5-fact floor.
3. **On-device personalisation without tracking** (WanderWiki's declared-topics For You) is the
   category's answer to relevance; Riffle has device-scoped bookmarks + thumbs signals but no
   For-You surface today.
4. **Today-in-history / On-This-Day** is a common editorial anchor (WanderWiki Premium,
   WikiScroll-iOS, official app); absent from Riffle's observed flows.
5. **Offline reading** differentiates the iOS apps (WanderWiki downloads + folders; WikiScroll
   PWA caches); Riffle is online-only.
6. **"Help Wikipedia" civic mode** (WikiScroll-web) is a unique trust/positioning play that
   rhymes with Riffle's verbatim-sourcing ethos.
7. **Monetisation pole**: subscriptions + ads + cross-app tracking (WikiScroll-iOS) vs
   freemium-no-tracking (WanderWiki) vs free/no-account (WikiScroll-web, original WikiTok).
   Riffle sits at the free/no-account pole; the category demonstrably tolerates paid tiers.
8. **Habit mechanics split the category**: streaks + reminders (WanderWiki) vs explicitly none
   (WikiScroll-web). Riffle's current no-streak stance aligns with WikiScroll-web; an explicit
   owner ruling would settle it either way (feeds 03's A6/A14 context).

## 6. UNVERIFIED / open items
- WikiTok's ~500k-user figure — developer self-estimate via press; no analytics source.
- App Store download counts — not public for any of these; review-mining would need a browser
  pass (next external-lookup gate, owner approval).
- WikiScroll-iOS (Köse) vs WikiScroll-web (Golps) relationship — appears to be a name
  collision only; UNVERIFIED.
- WikiTok "Infinity" 3D map and account-gated features — homepage description only; not
  exercised (account required).
- WanderWiki DAU / session length — developer states these are not collected; no third-party
  figures exist.
- **Owner's real competitor set (A14) is still unnamed.** If it differs (e.g., includes
  LLM-narrated apps or article-to-audio apps), this pass must be extended before any of §5 is
  treated as category-wide truth.

## 7. Suggested next steps (owner decisions, not actions taken)
- Confirm or replace the competitor set (A14). If it holds: next pass = App Store review
  mining + one hands-on WikiTok session (account-gated), both needing owner approval for the
  external lookups they require.
- Treat §5.1–5.8 strictly as candidate questions for the 03 plan / epic pipeline — none of
  them is a proposed feature, and nothing here may enter `specs/` without the owner's A9
  ruling (may Hermes record demo-feedback observations into specs/?).