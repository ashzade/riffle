/**
 * story: e03s02 — attribution-contract fixture.
 *
 * Mounts `RiffleMediaViewer` once per attribution situation the story says it must not get
 * wrong, and exposes open/read helpers that `tests/mediaAttributionContract.test.ts` drives
 * over the DevTools protocol. Assertions are taken from the rendered sheet — the badge pill,
 * the plain-language line, and the raw attribution string — because the defect was exactly
 * that the badge and the sheet answered from different inputs: on the lead-poster rung
 * (`usingLeadPoster`) the sheet credited `topicLeadAttribution` while the badge classified
 * the card's own, different, file.
 *
 * Dead media is served from `media.invalid` (RFC 2606) and failed at the DevTools layer by
 * the driver, so the fixture is deterministic and offline. Whether the plate paints is
 * e03s01's contract, not this one; the attribution sheet renders regardless.
 */
import React, { useEffect } from 'react';
import { CI_CLOCKS, FAST_CLOCKS, perRunPassBudgetMs } from './attributionTimings';
import { createRoot } from 'react-dom/client';

import { RiffleMediaViewer } from '../../src/components/media/RiffleMediaViewer';
import { FeedCard } from '../../src/types/index';

const DEAD = (name: string) => `https://media.invalid/e03s02/${name}`;

const baseCard = (over: Partial<FeedCard>): FeedCard => ({
  id: 'e03s02-card',
  topicId: 'topic_e03s02',
  topicSlug: 'e03s02',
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
  mediaUrl: DEAD('plate.jpg'),
  mediaType: 'image',
  ...over,
});

/** Attribution strings this suite pins behaviour to. The swap target is passed by the driver. */
const LEAD_POSTER_ATTRIBUTION = 'CC BY-SA 4.0: Antikythera mechanism, image by E. Person';
const CARD_OWN_ATTRIBUTION = "CC0 1.0 Universal: the card's own file, not the one on screen";
const UNKNOWN_ATTRIBUTION = 'Register of Historical Plates — terms unlisted';

type Run = {
  id: string;
  card: FeedCard;
  leadImage?: string;
  leadAttribution?: string;
};

const runs: Run[] = [
  {
    // The card has no frame of its own, so the topic lead image is what the reader
    // sees — the rung where badge and sheet used to read different files.
    id: 'lead-poster',
    card: baseCard({
      id: 'e03s02-lead-poster',
      mediaUrl: undefined,
      mediaType: 'text_dominant',
      leadAttribution: CARD_OWN_ATTRIBUTION,
    }),
    leadImage: DEAD('lead.jpg'),
    leadAttribution: LEAD_POSTER_ATTRIBUTION,
  },
  {
    // Matches none of the three licence patterns; must not be reported as the most
    // permissive licence that exists.
    id: 'unknown',
    card: baseCard({ id: 'e03s02-unknown', mediaAttribution: UNKNOWN_ATTRIBUTION }),
  },
  {
    id: 'cc0',
    card: baseCard({
      id: 'e03s02-cc0',
      mediaAttribution: 'CC0 1.0 Universal (CC0 1.0) Public Domain Dedication',
    }),
  },
  {
    id: 'cc-by-sa',
    card: baseCard({
      id: 'e03s02-cc-by-sa',
      mediaAttribution: 'Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)',
    }),
  },
  {
    id: 'cc-by',
    card: baseCard({
      id: 'e03s02-cc-by',
      mediaAttribution: 'Creative Commons Attribution 4.0 (CC BY 4.0)',
    }),
  },
  {
    // Lead-poster rung whose topic credit is swapped after mount; the badge must
    // follow the new string rather than hold the licence computed at first render.
    id: 'swap',
    card: baseCard({
      id: 'e03s02-swap',
      mediaUrl: undefined,
      mediaType: 'text_dominant',
    }),
    leadImage: DEAD('lead-swap.jpg'),
    leadAttribution: LEAD_POSTER_ATTRIBUTION,
  },
];

declare global {
  interface Window {
    __e03s02Ready: boolean;
    __e03s02Open: () => Promise<number>;
    __e03s02OpenFailures?: OpenFailure[];
    __e03s02Read: () => Record<string, { badge: string; plain: string; raw: string }>;
    __e03s02Swap: (attribution: string) => Promise<boolean>;
  }
}

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * How long one run is allowed to take to paint. A CI runner is far slower than a laptop at the same
 * work, and the assertion below is about *state*, not about speed — so the clock, not the check, is
 * what scales. `?slow=1` is appended by the test harness when GITHUB_ACTIONS is set.
 */
const SLOW = new URLSearchParams(window.location.search).has('slow');
// The same constants the harness uses to size its own ceiling; see tests/fixtures/attributionTimings.ts.
const CLOCKS = SLOW ? CI_CLOCKS : FAST_CLOCKS;
const SETTLE_MS = CLOCKS.runSettleMs;
const DETAILS_MS = CLOCKS.detailsMs;

/** What a run looked like when it failed to open, so the log names the offender instead of a count. */
type OpenFailure = { run: string; panel: boolean; details: boolean; paragraphs: number; ms: number };

/**
 * Poll `check` until it passes. The sheet and its expanded raw line are rendered by React in
 * response to a click, so waiting a fixed number of milliseconds is a guess about when the
 * commit landed; under load the guess loses and the reader of the fixture gets an empty string
 * where the attribution should be. Every wait below is a poll on the thing it needs.
 */
async function settle(check: () => boolean, timeoutMs = SETTLE_MS): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    if (check()) return true;
    if (Date.now() - started > timeoutMs) return false;
    await tick(25);
  }
}

/** As `settle`, for something that has to be *found* rather than merely be true. */
async function settleFor<T>(get: () => T | undefined, timeoutMs = SETTLE_MS): Promise<T | undefined> {
  const started = Date.now();
  for (;;) {
    const found = get();
    if (found) return found;
    if (Date.now() - started > timeoutMs) return undefined;
    await tick(25);
  }
}

/** The Details toggle inside an open sheet, if that run has a raw line to reveal. */
function detailsButton(panel: HTMLElement): HTMLButtonElement | undefined {
  return [...panel.querySelectorAll('button')].find((b) => /^\s*(show\s+)?details\s*$/i.test(b.textContent ?? '')) as
    | HTMLButtonElement
    | undefined;
}

/** A sheet is fully open for reading once its raw attribution paragraph is on screen. */
function sheetIsReadable(section: HTMLElement): boolean {
  const panel = findPanel(section);
  return !!panel && panel.querySelectorAll(':scope > p').length >= 2;
}

let root: ReturnType<typeof createRoot> | null = null;

function render() {
  root = root ?? createRoot(document.getElementById('root') as HTMLElement);
  root.render(
    <div style={{ background: '#0C1A14' }}>
      {/*
        Readiness is published from inside the committed tree, not from module scope. A passive effect
        runs after React has committed and after its listeners are attached, so when the driver sees
        the flag every button it is about to click really can receive the click.
      */}
      <Mounted
        onReady={() => {
          window.__e03s02Ready = true;
        }}
      />
      {runs.map((run) => (
        <section
          key={run.id}
          data-attribution-run={run.id}
          style={{ position: 'relative', width: 390, height: 520 }}
        >
          <RiffleMediaViewer
            card={run.card}
            isActive
            topicLeadImage={run.leadImage}
            topicLeadAttribution={run.leadAttribution}
          />
        </section>
      ))}
    </div>,
  );
}

function Mounted({ onReady }: { onReady: () => void }) {
  useEffect(() => {
    onReady();
  }, [onReady]);
  return null;
}

render();

/** Open every run's Licensing Details sheet and expand the raw attribution line. */
window.__e03s02Open = async () => {
  const passDeadline = Date.now() + CLOCKS.openPassDeadlineMs;
  const sections = [...document.querySelectorAll<HTMLElement>('[data-attribution-run]')];
  // One run's lost click must not spend the whole pass. Each run gets its own slice; the pass
  // deadline stays the outer bound so the CDP ceiling above it remains honest.
  const runSlice = perRunPassBudgetMs(CLOCKS, sections.length);
  const failures: OpenFailure[] = [];
  window.__e03s02OpenFailures = failures;
  let readable = 0;
  for (const section of sections) {
    const started = Date.now();
    const info = section.querySelector<HTMLButtonElement>('button[aria-label="Licensing details"]');
    if (!info) {
      failures.push({ run: section.dataset.attributionRun ?? '?', panel: false, details: false, paragraphs: 0, ms: 0 });
      continue;
    }
    info.click();
    // Opening the sheet, expanding Details, and painting the raw line are three separate renders.
    // Wait for each, and return the count of runs that actually got there, so a sheet that never
    // opened reads as a count mismatch instead of a silent empty string.
    const left = () => Math.max(1, Math.min(runSlice, passDeadline - Date.now()));
    const panel = await settleFor(() => findPanel(section), left());
    if (!panel) {
      failures.push({ run: section.dataset.attributionRun ?? '?', panel: false, details: false, paragraphs: 0, ms: Date.now() - started });
      continue;
    }
    const details = await settleFor(() => detailsButton(panel), Math.min(DETAILS_MS, left()));
    if (details) details.click();
    if (await settle(() => sheetIsReadable(section), left())) {
      readable += 1;
    } else {
      failures.push({
        run: section.dataset.attributionRun ?? '?',
        panel: true,
        details: !!details,
        paragraphs: panel.querySelectorAll(':scope > p').length,
        ms: Date.now() - started,
      });
    }
  }
  return readable;
};

function findPanel(section: HTMLElement): HTMLElement | undefined {
  // The sheet trigger and the sheet itself are siblings; the panel is the wrapper's
  // first div child once open. Matching by text anywhere in the section would land on
  // the outermost viewer div, which contains the words but is not the sheet.
  const info = section.querySelector<HTMLButtonElement>('button[aria-label="Licensing details"]');
  return info?.parentElement?.querySelector(':scope > div') ?? undefined;
}

/**
 * The three strings a reader can act on, read out of the sheet itself: the badge pill
 * (second span of the header row), the plain-language line (first paragraph), and the
 * raw attribution (second paragraph, present once Details is expanded).
 */
window.__e03s02Read = () => {
  const out: Record<string, { badge: string; plain: string; raw: string }> = {};
  for (const section of [...document.querySelectorAll<HTMLElement>('[data-attribution-run]')]) {
    const id = section.getAttribute('data-attribution-run') as string;
    const panel = findPanel(section);
    if (!panel) {
      out[id] = { badge: '', plain: '', raw: '' };
      continue;
    }
    const header = panel.querySelector(':scope > div');
    const badge = header ? [...header.querySelectorAll('span')][1]?.textContent ?? '' : '';
    const paras = [...panel.querySelectorAll(':scope > p')];
    out[id] = {
      badge: badge.trim(),
      plain: (paras[0]?.textContent ?? '').trim(),
      raw: (paras[1]?.textContent ?? '').trim(),
    };
  }
  return out;
};

/**
 * Swap the topic lead credit the displayed asset is attributed to, with no card or
 * poster change — the sheet must follow, and so must the badge.
 */
window.__e03s02Swap = async (attribution: string) => {
  const run = runs.find((r) => r.id === 'swap');
  if (!run) return false;
  run.leadAttribution = attribution;
  render();
  // Wait for the swapped credit to be on screen rather than guessing how long the re-render takes.
  return settle(() => JSON.stringify(window.__e03s02Read()).includes(attribution));
};
