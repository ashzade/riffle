/**
 * story: e03s03 — report-affordance-contract fixture.
 *
 * Mounts one `RiffleMediaViewer` whose media cannot load, so both report affordances the
 * reader can reach are on screen at once: the REPORT button in the Licensing Details sheet
 * footer (`docs/media-reporting.md` §4.1) and the Report button in the "Media Unavailable"
 * panel. They trigger the same action — `POST /api/report`, which writes the permanent global
 * reported-media blocklist — so the story's contract is that they say the same thing.
 *
 * Assertions are read from the rendered DOM (title attribute, accessible name, visible label)
 * by `tests/mediaReportContract.test.ts` over the DevTools protocol, not from component flags:
 * the defect was in the words a reader acts on, so the words are what gets pinned.
 *
 * Dead media is served from `media.invalid` (RFC 2606) and failed at the DevTools network
 * layer, so the fixture is deterministic and offline. Every wait is a bounded poll on a real
 * DOM condition — no fixed sleeps, which is what made the e03s02 fixture's open loop lose a
 * race under full-suite load.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';

import { RiffleMediaViewer } from '../../src/components/media/RiffleMediaViewer';
import { FeedCard } from '../../src/types/index';

const DEAD = (name: string) => `https://media.invalid/e03s03/${name}`;

const card: FeedCard = {
  id: 'e03s03-report-contract',
  topicId: 'topic_e03s03',
  topicSlug: 'e03s03',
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
  // The poster cannot load, which is the rung that shows the "Media Unavailable" panel.
  mediaUrl: DEAD('poster.jpg'),
  mediaType: 'image',
  mediaAttribution: 'CC BY-SA 4.0: Antikythera mechanism, image by E. Person',
};

declare global {
  interface Window {
    __e03s03Ready: boolean;
    __e03s03Setup: () => Promise<boolean>;
    __e03s03Read: () => Record<'sheet' | 'panel', Affordance>;
    __e03s03TapReport: () => Promise<boolean>;
    __e03s03ButtonCount: () => number;
  }
}

/** What a reader can perceive about one report control, read out of the live DOM. */
type Affordance = { present: boolean; label: string; title: string; ariaLabel: string };

const MISSING: Affordance = { present: false, label: '', title: '', ariaLabel: '' };

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll `check` until it is true, or give up after `timeoutMs`. No fixed-sleep races. */
async function settle(check: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    if (check()) return true;
    if (Date.now() - started > timeoutMs) return false;
    await tick(25);
  }
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ background: '#0C1A14' }}>
    <section data-report-run style={{ position: 'relative', width: 390, height: 560 }}>
      <RiffleMediaViewer card={card} isActive topicLeadImage={DEAD('lead.jpg')} />
    </section>
  </div>,
);

function section(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-report-run]') as HTMLElement;
}

function buttons(): HTMLButtonElement[] {
  return [...section().querySelectorAll<HTMLButtonElement>('button')];
}

/** The panel's Report button: the one that is not inside the open sheet. */
function panelReport(): HTMLButtonElement | undefined {
  const sheet = sheetPanel();
  return buttons().find(
    (b) =>
      /^\s*(?:Report|Reported)\s*$/.test(b.textContent ?? '') && !(sheet && sheet.contains(b)),
  );
}

/** The sheet's REPORT button: the last such button inside the open sheet panel. */
function sheetReport(): HTMLButtonElement | undefined {
  const sheet = sheetPanel();
  if (!sheet) return undefined;
  return [...sheet.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    /^\s*(?:Report|Reported)\s*$/.test(b.textContent ?? ''),
  );
}

/** The open Licensing Details sheet, or undefined while it is closed. */
function sheetPanel(): HTMLElement | undefined {
  const info = section().querySelector<HTMLButtonElement>('button[aria-label="Licensing details"]');
  return info?.parentElement?.querySelector(':scope > div') ?? undefined;
}

function read(button: HTMLButtonElement | undefined): Affordance {
  if (!button) return { ...MISSING };
  return {
    present: true,
    label: (button.textContent ?? '').trim(),
    title: button.getAttribute('title') ?? '',
    ariaLabel: button.getAttribute('aria-label') ?? '',
  };
}

window.__e03s03Read = () => ({
  sheet: read(sheetReport()),
  panel: read(panelReport()),
});

/** Open the sheet and wait for the panel state, so both affordances are on screen. */
window.__e03s03Setup = async () => {
  const panelOn = await settle(() => Boolean(panelReport()));
  const info = section().querySelector<HTMLButtonElement>('button[aria-label="Licensing details"]');
  if (!info) return false;
  info.click();
  const sheetOn = await settle(() => Boolean(sheetPanel() && sheetReport()));
  return panelOn && sheetOn;
};

/**
 * Tap the panel's Report button and wait for the reported state. One tap is the documented
 * contract (docs/media-reporting.md §4.2): if a confirmation step appeared, the button would
 * not flip to "Reported" on its own.
 */
window.__e03s03TapReport = async () => {
  const button = panelReport();
  if (!button) return false;
  button.click();
  return settle(() => /^\s*Reported\s*$/.test(panelReport()?.textContent ?? ''));
};

/** How many buttons the section exposes; a confirmation dialog would add one. */
window.__e03s03ButtonCount = () => buttons().length;

window.__e03s03Ready = true;
