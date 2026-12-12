// Audit Fix #1 ([QW1] <- [F4], docs/AUDIT_REPORT_SIMPLIFIED.md §1.1): metric
// definition versioning. PRODUCT.md admitted the gap this pins shut — analytics
// rollups are cumulative and "there is no metric-definition version to re-read
// them against, so pre-change and post-change deckOpenRate are not comparable."
//
// The dashboard must stamp the definition version in force AND flag a rollup
// whose cumulative funnel counters predate it (the pre-e02s02 deckCompleted-vs-
// deckOpened era mix), so an era-mixed number is identifiable instead of quietly
// misleading. The flag is driven by the version stamped in analytics.json:
// absent/1 = pre-versioning counters (era-mixed); 2 = born under current defs.
//
// Isolation: DATA_DIR is pointed at a private temp dir BEFORE analyticsStore is
// imported (paths.ts resolves process.env.DATA_DIR once, at import time). The
// worktree ships no data/ snapshot, so first-run seeding is a no-op and the
// directory stays fully under this file's control — no race with the shared
// suite DATA_DIR.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ISO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-metrics-version-'));
process.env.DATA_DIR = ISO_DIR;
process.env.LOG_DIR = ISO_DIR;

const ANALYTICS_FILE = path.join(ISO_DIR, 'analytics.json');

const { initAnalyticsStore, getAnalyticsDashboardMetrics, METRICS_VERSION } = await import(
  '../server/analyticsStore.js'
);

function writeAnalytics(payload: Record<string, unknown>): void {
  fs.writeFileSync(ANALYTICS_FILE, JSON.stringify(payload));
}

test('METRICS_VERSION is exported and is the current definition (2)', () => {
  assert.equal(METRICS_VERSION, 2, 'bump this when a metric definition changes, and add a changelog line');
});

test('fresh store (no analytics.json): born at the current version, not era-mixed', async () => {
  if (fs.existsSync(ANALYTICS_FILE)) fs.rmSync(ANALYTICS_FILE);
  await initAnalyticsStore();
  const m = getAnalyticsDashboardMetrics();
  assert.equal(m.metricsVersion, METRICS_VERSION);
  assert.equal(m.funnelCountersSpanVersions, false, 'a fresh store has no pre-version counters to mix');
});

test('pre-versioning rollup (no stamp): flagged era-mixed, version still reported', async () => {
  // The shape a real pre-versioning analytics.json has: cumulative counters, no
  // metricsVersion key. This is the 624-completions-vs-99-opens era.
  writeAnalytics({ eventCounts: { topic_view: 5 }, funnel: { deckOpened: 99, deckCompleted: 624 } });
  await initAnalyticsStore();
  const m = getAnalyticsDashboardMetrics();
  assert.equal(m.metricsVersion, METRICS_VERSION, 'the payload reports the definition in force now');
  assert.equal(
    m.funnelCountersSpanVersions,
    true,
    'unstamped counters predate versioning — the dashboard must say so, not present 624/99 as a funnel'
  );
});

test('stamped v1 rollup: flagged era-mixed', async () => {
  writeAnalytics({ metricsVersion: 1, funnel: {} });
  await initAnalyticsStore();
  const m = getAnalyticsDashboardMetrics();
  assert.equal(m.funnelCountersSpanVersions, true);
});

test('stamped v2 rollup: not flagged', async () => {
  writeAnalytics({ metricsVersion: METRICS_VERSION, funnel: {} });
  await initAnalyticsStore();
  const m = getAnalyticsDashboardMetrics();
  assert.equal(m.funnelCountersSpanVersions, false);
});

test('the version stamp survives a persist round-trip (a v2 store stays v2)', async () => {
  // A fresh store persists under the current version; reloading it must not
  // re-flag it. (Flush is debounced; call the flush hook directly.)
  if (fs.existsSync(ANALYTICS_FILE)) fs.rmSync(ANALYTICS_FILE);
  await initAnalyticsStore();
  const { flushAnalyticsStore } = await import('../server/analyticsStore.js');
  await flushAnalyticsStore();
  assert.ok(fs.existsSync(ANALYTICS_FILE), 'flush wrote analytics.json');
  const onDisk = JSON.parse(fs.readFileSync(ANALYTICS_FILE, 'utf-8'));
  assert.equal(onDisk.metricsVersion, METRICS_VERSION, 'the persisted rollup carries the current stamp');
  await initAnalyticsStore();
  assert.equal(getAnalyticsDashboardMetrics().funnelCountersSpanVersions, false);
});