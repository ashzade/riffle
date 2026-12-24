/**
 * e03s01 render-contract fixture — mounts every card type in `src/components/cards`
 * against media that always fails, inside the real app shell.
 *
 * WHY A BROWSER FIXTURE AND NOT A jsdom TEST
 *   The fallback plate is painted by the Tailwind classes returned from
 *   `getCategoryGradient` (src/utils/categoryGradients.ts). Those classes resolve to a
 *   `background-image` through the `--tw-gradient-*` custom properties and the
 *   `--tw-gradient-position: … in oklab` value in the compiled stylesheet, i.e. through
 *   a CSS cascade. A DOM shim that does not resolve custom properties reports the plate
 *   as flat even when a real browser paints it, so a jsdom assertion here would be a
 *   false red for a working card and a false green for a broken one. The fixture is
 *   therefore served by Vite with `/src/index.css` — the same stylesheet the app ships —
 *   and sampled by `tests/mediaRenderContract.test.ts` over the DevTools protocol.
 *
 * HOW MEDIA IS MADE TO FAIL
 *   Every media URL here points at `media.invalid` (RFC 2606 — never resolvable), and the
 *   driving test additionally fails every matching request at the DevTools layer, so the
 *   failure is deterministic and no network is touched. The component reaches
 *   `imageFailed` through its own `onError` path; nothing is stubbed inside it.
 *
 * THE CARD SET IS NOT HARDCODED HERE
 *   `CARDS` is keyed by the component name. The driving test compares those keys with the
 *   `*.tsx` files in src/components/cards, so a new card that is not mounted here is
 *   reported as an omission instead of passing uncovered.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';

import { ContentNoteTag } from '../../src/components/cards/ContentNoteTag';
import { IntroCard } from '../../src/components/cards/IntroCard';
import { NarrativeHookCard } from '../../src/components/cards/NarrativeHookCard';
import { StatementTwistCard } from '../../src/components/cards/StatementTwistCard';
import { SummaryCard } from '../../src/components/cards/SummaryCard';
import { FeedCard, TopicDirectoryItem } from '../../src/types/index';

/**
 * Unresolvable in two independent ways: a reserved TLD, and a proxy path the driver
 * answers at the browser level. The driver never 404s it and never touches the network —
 * `fail` mode aborts with `AddressUnreachable`, `stall` mode answers nothing.
 */
const DEAD_IMAGE = 'https://media.invalid/e03s01/plate.jpg';
const DEAD_VIDEO = 'https://media.invalid/e03s01/plate.mp4';
const DEAD_THUMB = 'https://media.invalid/e03s01/thumb.jpg';

const baseCard = (over: Partial<FeedCard>): FeedCard => ({
  id: 'e03s01-card',
  topicId: 'topic_e03s01',
  topicSlug: 'e03s01',
  topicDisplayName: 'Antikythera Mechanism',
  cardType: 'narrative',
  title: 'The Antikythera Mechanism',
  focusTag: 'engineering',
  extractText:
    'A bronze geared device recovered from a shipwreck modelled the heavens two thousand years early.',
  sourceUrl: 'https://en.wikipedia.org/wiki/Antikythera_mechanism',
  citationsCount: 12,
  historicalRevisions: 4,
  globalDailyReaders: 900,
  wikipediaClicks: 40,
  citationClicks: 3,
  dwellTimeSeconds: 25,
  attentionVelocity: 6,
  articleWordCount: 4200,
  internalLinksDegree: 21,
  mediaUrl: DEAD_IMAGE,
  mediaType: 'image',
  ...over,
});

const topic: TopicDirectoryItem = {
  id: 'topic_e03s01',
  slug: 'e03s01',
  displayName: 'Antikythera Mechanism',
  category: 'History',
  searchQueries: ['antikythera mechanism'],
  articleWordCount: 4200,
  internalLinksDegree: 21,
  isBiography: false,
  rollingAttentionVelocity: 6,
  featuredQuote: 'The gears were the analogue computer of antiquity.',
  leadImage: DEAD_IMAGE,
  leadAttribution: 'Wikimedia Commons',
  wikipediaSlug: 'Antikythera_mechanism',
  cards: [],
  takeaways: [
    'The mechanism predicted eclipses decades ahead.',
    'Its gear trains were cut by hand.',
  ],
  declaredCardCount: 4,
};

const hookCard = baseCard({ id: 'e03s01-hook' });
const twistCard = baseCard({
  id: 'e03s01-twist',
  cardType: 'statement',
  mediaType: 'video',
  mediaUrl: DEAD_VIDEO,
  videoUrl: DEAD_VIDEO,
  videoThumbnailUrl: DEAD_THUMB,
});
const summaryCard = baseCard({
  id: 'e03s01-summary',
  cardType: 'summary',
  mediaUrl: undefined,
  mediaType: 'text_dominant',
});

const CARDS: Record<string, () => React.JSX.Element> = {
  // A hook slide with a dead image: the poster 404s, the lead image 404s, so the
  // plate is the only thing that can paint.
  NarrativeHookCard: () => (
    <NarrativeHookCard card={hookCard} topic={topic} isActive cardIndex={0} totalCards={4} />
  ),
  // A twist slide whose media is a dead video: this is the rung that reaches the
  // terminal "Media unavailable" state rather than the poster-only one.
  StatementTwistCard: () => (
    <StatementTwistCard card={twistCard} topic={topic} isActive cardIndex={1} totalCards={4} />
  ),
  // The summary card has no media slot; its plate is the card's own background, so
  // "never a blank slide" still has to hold for it.
  SummaryCard: () => (
    <SummaryCard
      card={summaryCard}
      topic={topic}
      isActive
      cardIndex={3}
      totalCards={4}
      onScrollNextTopic={() => undefined}
    />
  ),
  // IntroCard has no media at all. It is mounted so the suite can state, from a
  // sample and not from a grep, that its slide paints a background.
  IntroCard: () => <IntroCard onStartExploring={() => undefined} />,
  // Non-interactive tag only: no media, no fill of its own — mounted on the
  // white card ground it lives on so the render contract checks its real surface.
  ContentNoteTag: () => (
    <div className="bg-white p-4">
      <ContentNoteTag contentNote="Content note: Loss of life or disaster" />
    </div>
  ),
};

/**
 * Media outcomes are recorded as they happen, because `RiffleMediaViewer` unmounts the
 * element it failed on and paints the plate in its place. Sampling the live DOM after
 * the fact would find no media element at all and could not say what failed, so each
 * failure is captured at the moment it fires, together with the box it occupied.
 *
 * The listener is installed before the first render and uses the capture phase: image
 * and video load errors do not bubble, but they do reach a capturing window listener.
 */
type MediaOutcome = {
  card: string;
  tag: string;
  src: string;
  ok: boolean;
  /** the box the media element occupied, and its painted parent slot */
  mediaBox: { w: number; h: number; left: number; top: number };
  slotBox: { w: number; h: number; left: number; top: number };
};

const mediaOutcomes: MediaOutcome[] = [];

function recordMedia(target: EventTarget | null, ok: boolean) {
  const el = target as HTMLImageElement | HTMLVideoElement | null;
  if (!el || (el.tagName !== 'IMG' && el.tagName !== 'VIDEO')) return;
  const section = el.closest('[data-render-contract-card]');
  const slot = el.parentElement;
  if (!section || !slot) return;
  // A <video> reports one failure for the element and one for its <source> child, and
  // the proxy retried some images; the contract cares about distinct media, not retries.
  const card = section.getAttribute('data-render-contract-card') as string;
  const src = (('src' in el && (el.src as string)) || '').slice(0, 160);
  if (mediaOutcomes.some((o) => o.card === card && o.tag === el.tagName && o.src === src && o.ok === ok)) return;
  // Document coordinates, not viewport coordinates: the driver samples later, and a
  // page of stacked slides may have scrolled in between.
  const pack = (r: DOMRect) => ({
    w: Math.round(r.width),
    h: Math.round(r.height),
    left: Math.round(r.left + window.scrollX),
    top: Math.round(r.top + window.scrollY),
  });
  mediaOutcomes.push({
    card,
    tag: el.tagName,
    src,
    ok,
    mediaBox: pack(el.getBoundingClientRect()),
    slotBox: pack(slot.getBoundingClientRect()),
  });
}

window.addEventListener('error', (e) => recordMedia(e.target, false), true);
window.addEventListener('load', (e) => recordMedia(e.target, true), true);

declare global {
  interface Window {
    __e03s01Ready: boolean;
    __e03s01Outcomes: MediaOutcome[];
    __e03s01Run: string;
  }
}

// The deck gives every slide the viewport box; a card sized with h-full collapses
// inside an auto-height parent, which would sample a 24px strip instead of a slide.
const SLIDE_STYLE: React.CSSProperties = { position: 'relative', width: 390, height: 844 };

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <div style={{ display: 'flex', flexDirection: 'column', gap: 0, background: '#0C1A14' }}>
    {Object.entries(CARDS).map(([name, mount]) => (
      <section key={name} data-render-contract-card={name} style={SLIDE_STYLE}>
        {mount()}
      </section>
    ))}
  </div>,
);

window.__e03s01Outcomes = mediaOutcomes;

/**
 * Which media this document was mounted to simulate. The driver navigates more than once
 * against the same target — fail, then stall — and `Page.navigate` resolves as soon as
 * navigation *starts*, so a readiness flag alone can sample the outgoing document. The
 * driver waits for this token instead.
 */
window.__e03s01Run = new URLSearchParams(window.location.search).get('run') || 'fail';


// The driver waits on this instead of a wall-clock sleep: every card has been
// through its first commit, so a missing plate is a real omission, not a race.
window.__e03s01Ready = true;
