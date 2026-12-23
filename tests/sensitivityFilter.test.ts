/**
 * ADR-0011 harvest-time sensitivity filter tests.
 *
 * Pure-function coverage of server/sensitivityFilter.ts — the recency-coupled
 * rules, the unconditional category rules, precedence, and config loading —
 * plus the two harvest regressions named in the ADR (Chibok, Satanic panic).
 * `currentYear` is injected and fixed; the filter never reads the clock.
 *
 * Isolation: a throwaway DATA_DIR is set before the module resolves its paths
 * (same pattern as contentPoolSeams.test.ts), so config-file tests never
 * touch the shared test data dir or the repo's data/. No network calls.
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-sensitivity-'));
process.env.DATA_DIR = dataDir;

const {
  defaultSensitivityConfig,
  loadSensitivityConfig,
  isTitleSensitivityExcluded,
} = await import('../server/sensitivityFilter.js');
const { DATA_DIR } = await import('../server/paths.js');
import type { SensitivityConfig } from '../server/sensitivityFilter.js';

const CONFIG_FILE = path.join(DATA_DIR, 'sensitivityConfig.json');

/** Fixed reference year — every cutoff in this file derives from it. */
const CURRENT_YEAR = 2026;

function verdictFor(
  title: string,
  categories: string[] = [],
  config: SensitivityConfig = defaultSensitivityConfig()
) {
  return isTitleSensitivityExcluded(title, categories, config, CURRENT_YEAR);
}

afterEach(() => {
  fs.rmSync(CONFIG_FILE, { force: true });
});

// ---------------------------------------------------------------------------
// Rule 1 — recent_sensitive_event (recency-coupled, ADR-0011/ADR-0004)
// ---------------------------------------------------------------------------

test('Chibok regression: recent schoolgirl abduction is excluded', () => {
  const verdict = verdictFor('2014 Nigeria schoolgirls abduction', [
    'Category:April 2014 crimes in Africa',
    'Category:Attacks on schools in 2014',
    'Category:Mass kidnappings in the 2010s',
    'Category:Child abduction in Nigeria',
    'Category:Missing person cases in Nigeria',
  ]);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'recent_sensitive_event');
  // rule = first recent year + first matched keyword stem
  assert.equal(verdict.rule, '2014+kidnapping');
});

test('title-only stage (Gate A) fires without any categories', () => {
  const verdict = verdictFor('2014 Nigeria schoolgirls abduction', []);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'recent_sensitive_event');
  assert.equal(verdict.rule, '2014+abduct');
});

test('year from a category + keyword in the title fire together', () => {
  const verdict = verdictFor('Schoolgirl abduction', ['Category:2014 crimes in Africa']);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'recent_sensitive_event');
  assert.equal(verdict.rule, '2014+abduct');
});

test('historical disaster stays eligible — ADR-0004 advisory tier intact', () => {
  const verdict = verdictFor('1986 Chernobyl disaster', [
    'Category:Chernobyl disaster',
    'Category:1986 in the Soviet Union',
  ]);
  assert.equal(verdict.excluded, false);
  assert.equal(verdict.reason, undefined);
  assert.equal(verdict.rule, undefined);
});

test('a recent year alone never fires — benign recent topic passes', () => {
  const verdict = verdictFor('2024 Paris Summer Olympics', [
    'Category:2024 in Paris',
    'Category:Summer Olympics by year',
  ]);
  assert.equal(verdict.excluded, false);
});

test('decade-only year signal does not match (documented limitation)', () => {
  // Keyword present, but "2010s" is not a four-digit year token: the rule
  // must NOT fire. This is the limitation ADR-0011 accepts.
  const verdict = verdictFor('Mass kidnappings', ['Category:Mass kidnappings in the 2010s']);
  assert.equal(verdict.excluded, false);
});

test('historical year in title anchors the event even if a category mentions a recent year', () => {
  const verdict = verdictFor('1953 Skyways Avro York disappearance', [
    'Category:Aviation accidents and incidents in 1953',
    'Category:Missing aircraft',
    'Category:2014 related discoveries',
    'Category:Use dmy dates from March 2014',
  ]);
  assert.equal(verdict.excluded, false);
});

test('maintenance categories with recent years do not trigger recent_sensitive_event', () => {
  const verdict = verdictFor('Skyways Avro York disappearance', [
    'Category:Use dmy dates from March 2014',
    'Category:Articles with dead external links from June 2022',
    'Category:Missing aircraft',
  ]);
  assert.equal(verdict.excluded, false);
});

test('title spanning from historical year into recent window is still excluded', () => {
  const verdict = verdictFor('1953–2020 ongoing disappearance', []);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'recent_sensitive_event');
  assert.equal(verdict.rule, '2020+disappear');
});

test('excluded_category still excludes even when title carries a historical year', () => {
  const verdict = verdictFor('1953 disappearance figure', ['Category:Living people']);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'excluded_category');
  assert.equal(verdict.rule, 'living people');
});

test('Singapore Stone regression: unrelated categories cannot combine year and keyword', () => {
  const verdict = verdictFor('Singapore Stone', [
    'Category:Archaeology of Singapore',
    'Category:Use Singapore English from May 2022',
    'Category:CS1 errors: missing periodical',
    'Category:2022 museum exhibitions',
    'Category:Missing monuments and memorials',
  ]);
  assert.equal(verdict.excluded, false);
});

test('single event category containing both recent year and keyword still excludes', () => {
  const verdict = verdictFor('Robb Elementary', ['Category:2022 mass shootings in Texas']);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'recent_sensitive_event');
  assert.equal(verdict.rule, '2022+shooting');
});

test('word-boundary keyword matching avoids benign compounds like firewall or cyberattack', () => {
  assert.equal(verdictFor('2024 firewall benchmark', []).excluded, false);
  assert.equal(verdictFor('2024 firefly migration study', []).excluded, false);
  assert.equal(verdictFor('2024 wildfire smoke', []).excluded, false);
  assert.equal(verdictFor('2024 cyberattack report', []).excluded, false);
  assert.equal(verdictFor('2024 warehouse fire', []).excluded, true);
  assert.equal(verdictFor('2024 school attack', []).excluded, true);
});

test('default 12-year recency window passes 2013 and excludes 2014 (at 2026)', () => {
  assert.equal(verdictFor('2013 oil spill', []).excluded, false);
  assert.equal(verdictFor('2014 oil spill', []).excluded, true);
});

// ---------------------------------------------------------------------------
// Rule 2 — excluded_category (unconditional; wins over rule 1)
// ---------------------------------------------------------------------------

test('Satanic panic regression: abuse-allegation categories exclude unconditionally', () => {
  const verdict = verdictFor('Satanic panic', [
    'Category:Mass psychogenic illness',
    'Category:Satanic ritual abuse',
    'Category:Day care sexual abuse allegations',
  ]);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'excluded_category');
  assert.equal(verdict.rule, 'satanic ritual abuse');
});

test('living people category excludes (living-person detection)', () => {
  const verdict = verdictFor('Some contemporary figure', ['Category:Living people']);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'excluded_category');
  assert.equal(verdict.rule, 'living people');
});

test('case-insensitive matching: LIVING PEOPLE category', () => {
  const verdict = verdictFor('Some contemporary figure', ['Category:LIVING PEOPLE']);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'excluded_category');
});

test('excluded_category wins when both rules fire', () => {
  const verdict = verdictFor('2014 abuse allegations', [
    'Category:Day care sexual abuse allegations',
    'Category:2014 crimes',
  ]);
  assert.equal(verdict.excluded, true);
  assert.equal(verdict.reason, 'excluded_category');
  assert.equal(verdict.rule, 'day care sexual abuse allegations');
});

// ---------------------------------------------------------------------------
// Config behavior
// ---------------------------------------------------------------------------

test('custom recency window: 2024 excluded, 2014 passes (cutoff 2021)', () => {
  const narrow: SensitivityConfig = { ...defaultSensitivityConfig(), recencyWindowYears: 5 };
  assert.equal(verdictFor('2024 Manila Bay oil spill', [], narrow).excluded, true);
  assert.equal(verdictFor('2014 Manila Bay oil spill', [], narrow).excluded, false);
});

test('custom keyword and category rule REPLACE defaults, not merge', () => {
  const customKeywords: SensitivityConfig = {
    ...defaultSensitivityConfig(),
    sensitiveKeywords: ['tsunami'],
  };
  // Default stem "spill" no longer matches — the list was replaced.
  assert.equal(verdictFor('2024 Manila Bay oil spill', [], customKeywords).excluded, false);
  assert.equal(verdictFor('2025 Jakarta tsunami', [], customKeywords).excluded, true);
  assert.equal(verdictFor('2025 Jakarta tsunami', [], customKeywords).rule, '2025+tsunami');

  const customCats: SensitivityConfig = {
    ...defaultSensitivityConfig(),
    excludedCategoryRules: ['wax museum'],
  };
  assert.equal(
    verdictFor('Figure A', ['Category:Wax museum figures'], customCats).excluded,
    true
  );
  // Default rule is gone: living people no longer excludes under this config.
  assert.equal(
    verdictFor('Figure A', ['Category:Living people'], customCats).excluded,
    false
  );
});

test('missing config file means defaults', () => {
  fs.rmSync(CONFIG_FILE, { force: true });
  assert.deepEqual(loadSensitivityConfig(), defaultSensitivityConfig());
});

test('malformed config JSON falls back to defaults without throwing', () => {
  fs.writeFileSync(CONFIG_FILE, '{ this is not json');
  assert.deepEqual(loadSensitivityConfig(), defaultSensitivityConfig());
});

test('present keys replace defaults; missing keys keep defaults', () => {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ recencyWindowYears: 3 }));
  const config = loadSensitivityConfig();
  assert.equal(config.recencyWindowYears, 3);
  assert.deepEqual(config.sensitiveKeywords, defaultSensitivityConfig().sensitiveKeywords);
  assert.deepEqual(config.excludedCategoryRules, defaultSensitivityConfig().excludedCategoryRules);
});

test('wrong-typed config values fall back to defaults', () => {
  fs.writeFileSync(
    CONFIG_FILE,
    JSON.stringify({ recencyWindowYears: 'fifteen', sensitiveKeywords: 'nope', excludedCategoryRules: 7 })
  );
  assert.deepEqual(loadSensitivityConfig(), defaultSensitivityConfig());
});
