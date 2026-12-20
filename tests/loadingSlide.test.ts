import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LoadingSlide,
  MAX_UPCOMING_CHIPS,
  resolveUpcomingGroups,
} from '../src/components/LoadingSlide.js';
import { TOPIC_PICKER_SHORT_LABELS } from '../src/data/curationConfig.js';

const noop = () => {};

test('resolveUpcomingGroups returns empty when unfiltered and servingGroups is unavailable', () => {
  assert.deepEqual(resolveUpcomingGroups({ selectedGroups: [], servingGroups: null }), {
    groups: [],
    overflowCount: 0,
  });
  assert.deepEqual(resolveUpcomingGroups({ servingGroups: [] }), {
    groups: [],
    overflowCount: 0,
  });
});

test('resolveUpcomingGroups shows live servable groups capped at MAX_UPCOMING_CHIPS when unfiltered', () => {
  const result = resolveUpcomingGroups({
    selectedGroups: [],
    servingGroups: [
      'INTERNET_FOLKLORE',
      'HISTORICAL_MYSTERY',
      'LOST_INGENUITY',
      'CELESTIAL_ODDITIES',
    ],
  });
  // Normalized to catalog order and capped at MAX_UPCOMING_CHIPS.
  assert.deepEqual(result, {
    groups: ['HISTORICAL_MYSTERY', 'LOST_INGENUITY', 'CELESTIAL_ODDITIES'],
    overflowCount: 1,
  });
  assert.equal(result.groups.length, MAX_UPCOMING_CHIPS);
});

test('resolveUpcomingGroups filters to user-selected groups and fails open while catalog is pending', () => {
  const result = resolveUpcomingGroups({
    selectedGroups: ['CRIME_AND_DECEPTION', 'LOST_INGENUITY'],
    servingGroups: null,
  });
  assert.deepEqual(result, {
    groups: ['CRIME_AND_DECEPTION', 'LOST_INGENUITY'],
    overflowCount: 0,
  });
});

test('resolveUpcomingGroups intersects selected groups with servingGroups to exclude empty groups', () => {
  const result = resolveUpcomingGroups({
    selectedGroups: ['CRIME_AND_DECEPTION', 'LOST_INGENUITY', 'CELESTIAL_ODDITIES'],
    servingGroups: ['HISTORICAL_MYSTERY', 'CELESTIAL_ODDITIES'],
  });
  assert.deepEqual(result, {
    groups: ['CELESTIAL_ODDITIES'],
    overflowCount: 0,
  });
});

test('resolveUpcomingGroups returns empty when selected groups have zero servable cards', () => {
  const result = resolveUpcomingGroups({
    selectedGroups: ['INTERNET_FOLKLORE'],
    servingGroups: ['HISTORICAL_MYSTERY', 'SCIENTIFIC_PHENOMENON'],
  });
  assert.deepEqual(result, {
    groups: [],
    overflowCount: 0,
  });
});

test('LoadingSlide copy avoids "first story" / "first stories" and hides chips when none resolve', () => {
  const html = renderToStaticMarkup(
    createElement(LoadingSlide, {
      readTodayCount: 3,
      booting: true,
      selectedTopicGroups: [],
      servingTopicGroups: null,
      onRevisitLastTopic: noop,
      onRetryLoadMoreTopics: noop,
    })
  );
  assert.doesNotMatch(html, /first stor/i);
  assert.doesNotMatch(html, /Archives/);
  assert.doesNotMatch(html, /Coming up/);
  assert.match(html, /Fresh stories are picked and ready in a moment\./);
});

test('LoadingSlide renders accurate short labels for selected topics and overflow count', () => {
  const escapeHtml = (value: string) => value.replace(/&/g, '&amp;');
  const html = renderToStaticMarkup(
    createElement(LoadingSlide, {
      readTodayCount: 3,
      booting: true,
      selectedTopicGroups: [
        'CRIME_AND_DECEPTION',
        'DISASTERS_AND_FAILURES',
        'LOST_INGENUITY',
        'CELESTIAL_ODDITIES',
      ],
      servingTopicGroups: [
        'HISTORICAL_MYSTERY',
        'CRIME_AND_DECEPTION',
        'DISASTERS_AND_FAILURES',
        'LOST_INGENUITY',
        'CELESTIAL_ODDITIES',
      ],
      onRevisitLastTopic: noop,
      onRetryLoadMoreTopics: noop,
    })
  );
  assert.match(html, /Coming up/);
  assert.ok(html.includes(escapeHtml(TOPIC_PICKER_SHORT_LABELS.CRIME_AND_DECEPTION)));
  assert.ok(html.includes(escapeHtml(TOPIC_PICKER_SHORT_LABELS.DISASTERS_AND_FAILURES)));
  assert.ok(html.includes(escapeHtml(TOPIC_PICKER_SHORT_LABELS.LOST_INGENUITY)));
  assert.ok(!html.includes(escapeHtml(TOPIC_PICKER_SHORT_LABELS.HISTORICAL_MYSTERY)));
  assert.match(html, /\+1 more/);
});

test('LoadingSlide source omits "first story" wording and hardcoded Archives chip across layouts', () => {
  const src = readFileSync(new URL('../src/components/LoadingSlide.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /first stor/i);
  assert.doesNotMatch(src, /Archives/);
  assert.match(src, /Loading fresh stories…/);
});
