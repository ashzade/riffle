import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/db/index.js';

import {
  DEFAULT_FEED_CONFIG,
  configureFeedConfig,
  resetFeedConfig,
} from '../src/config/feedConfig.js';
import {
  clearMetricsStoreForTesting,
  recordMetricEvent,
  getMetricRecord,
} from '../server/metricsStore.js';
import { calculateBaseGlobalQuality } from '../server/qualityScore.js';
import {
  setCardsInPoolForTesting,
  getCardsInPool,
  mergeCardsIntoPool,
  getTopicsPublishedSince,
  getTopicArchiveLookup,
  getTopicChapters,
  getRetiredTopicRecord,
  assignFactMedia,
  computeRelatedArchiveIds,
} from '../server/contentPool.js';
import { MAX_FACTS } from '../server/textUtils.js';
import { orderFactsChronologically } from '../server/chronology.js';
import { passHardGates } from '../server/mediaScoring.js';
import { boundHookText } from '../src/utils/sentenceChunk.js';
import { generateFeed } from '../server/feedEngine.js';
import {
  enqueueTelemetryEvent,
  getDepthConversionRate,
  resetTelemetryStatsForTesting,
} from '../server/telemetryQueue.js';
import { clearUserSignalsForTesting, getDeviceSignals } from '../server/userSignals.js';
import { getAnalyticsDashboardMetrics, resetAnalyticsStoreForTesting } from '../server/analyticsStore.js';
import { injectRetiredOgTags } from '../server/share.js';
import {
  evaluateTopicEligibility,
  isDisallowedViolenceOrDeathTopic,
  isDisallowedContemporaryTopic,
  detectDisputeLabel,
  extractArticleChaptersFromHtml,
  extractParagraphsFromMediaWikiHtml,
  runDeterministicPipeline,
} from '../src/utils/snippetPipeline.js';
import { RiffleCard } from '../server/types.js';
import { evaluateIntroCadence } from '../src/services/visitMeta.js';
import { transformCardToTopic } from '../src/services/feedService.js';
import { buildTopicDeck, DECK_CAP } from '../src/utils/topicDeck.js';

function makeTopicCard(
  id: string,
  overrides: Partial<RiffleCard> = {}
): RiffleCard {
  const title = overrides.title || `Topic ${id}`;
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    mediaType: 'image',
    imageUrl: `https://upload.wikimedia.org/wikipedia/commons/sample_${id}.jpg`,
    hookSection: {
      title,
      rawText: `${title} is an unusual engineering artifact preserved in public records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 0,
      narrativeGroup: 'SCIENTIFIC_PHENOMENON',
      parentCategory: 'History of Engineering',
      ...(overrides.metadata || {}),
    },
    facts: [1, 2, 3, 4, 5].map((n) => ({
      id: `${id}_fact_${n}`,
      title: `${title} detail ${n}`,
      text: `Independent measurement ${n} recorded specific physical tolerances for ${title}.`,
      focusTag: 'EVIDENCE',
    })),
    relatedTopics: ['Astrolabe', 'Antikythera mechanism', 'Clockwork', 'Water clock'],
    ...overrides,
  };
}

beforeEach(() => {
  resetFeedConfig();
  clearMetricsStoreForTesting();
  clearUserSignalsForTesting();
  resetTelemetryStatsForTesting();
  resetAnalyticsStoreForTesting();
  setCardsInPoolForTesting([]);
});

test('V1 defaults: inline contextual tips disabled and Layer B thumbs-down active', () => {
  assert.equal(DEFAULT_FEED_CONFIG.flags.contextualTips, false);
  assert.equal(DEFAULT_FEED_CONFIG.flags.thumbsDownShadowMode, false);
});

test('V1 metrics: WIKI_CLICK, CITATION_CLICK, and SOURCE_CLICK are excluded from DCR and quality ranking', () => {
  const cardA = makeTopicCard('outbound_test');
  const cardB = makeTopicCard('baseline_test');
  setCardsInPoolForTesting([cardA, cardB]);

  for (let i = 0; i < 10; i++) {
    recordMetricEvent('outbound_test', 'impression');
    recordMetricEvent('baseline_test', 'impression');
  }

  enqueueTelemetryEvent({
    deviceId: 'dev_out',
    cardId: 'outbound_test',
    eventType: 'WIKI_CLICK',
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_out',
    cardId: 'outbound_test',
    eventType: 'CITATION_CLICK',
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_out',
    cardId: 'outbound_test',
    eventType: 'SOURCE_CLICK',
  });

  const recA = getMetricRecord('outbound_test');
  const recB = getMetricRecord('baseline_test');
  assert.equal(recA.completions, 0);
  assert.equal(recA.goDeeper, 0);
  assert.equal(recA.saves, 0);
  assert.equal(recA.shares, 0);
  assert.equal(getDeviceSignals('dev_out').size, 0);
  const fixedNow = Date.now();
  assert.equal(
    calculateBaseGlobalQuality(recA, undefined, fixedNow),
    calculateBaseGlobalQuality(recB, undefined, fixedNow),
    'outbound clicks must never change global quality score'
  );

  const dcr = getDepthConversionRate();
  assert.equal(dcr.depthConvertedSessions, 0, 'outbound clicks must not count toward DCR');
  assert.equal(dcr.dcrPercentage, 0);
});

test('V1 safety gates: strictly disallow violence, atrocity, death, and living-person biographies', () => {
  assert.equal(
    isDisallowedViolenceOrDeathTopic('Siege of Carthage', 'A brutal massacre destroyed the settlement.'),
    true
  );
  assert.equal(
    isDisallowedViolenceOrDeathTopic('Victorian Mourning', 'A catalog entry.', ['Category:Deaths in 1899']),
    true
  );
  assert.equal(
    isDisallowedContemporaryTopic('Ada Example is a living person born in 1982.', ['Category:Living people']),
    true
  );
  assert.equal(
    isDisallowedViolenceOrDeathTopic('Antikythera mechanism', 'An ancient Greek hand-powered brass gearwork calculator.'),
    false
  );
});

test('V1 editorial labels: detectDisputeLabel identifies Legend, Myth, and Disputed markers', () => {
  assert.equal(detectDisputeLabel('According to ancient folklore and legend, the stone spoke.'), 'Legend');
  assert.equal(detectDisputeLabel('Modern historians debunked this popular myth as a fabricated tale.'), 'Myth');
  assert.equal(detectDisputeLabel('Scholars continue to debate whether the inscription is authentic, and its origin remains disputed.'), 'Disputed');
  assert.equal(detectDisputeLabel('Inspectors measured the brass gear teeth at the workshop in 1902.'), null);
});

test('V1 chapters: extractArticleChaptersFromHtml and getTopicChapters stream ordered sections', async () => {
  const html = `
    <p>Lead sentence should not be repeated inside continuation chapters.</p>
    <h2>Discovery and Recovery</h2>
    <p>Divers spotted the bronze frame off the northern reef during a sponge expedition in early spring 1900. Archaeologists subsequently transported the fragile timber fragments to Athens for saltwater conservation.</p>
    <h2>Gear Train Analysis</h2>
    <p>Radiographic imaging in 1974 revealed thirty meshing bronze gears cut with triangular teeth. Researchers calculated that the epicyclic train modeled the uneven anomalistic motion of the Moon.</p>
    <h2>References</h2>
    <p>Journal citations belong in references and should never stream as reader chapters.</p>
  `;

  const extracted = extractArticleChaptersFromHtml(html, 'Antikythera mechanism');
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].sectionTitle, 'Discovery and Recovery');
  assert.equal(extracted[1].sectionTitle, 'Gear Train Analysis');

  const card = makeTopicCard('chapter_card', {
    title: 'Antikythera mechanism',
    chapters: extracted,
    hasMoreChapters: true,
  });
  setCardsInPoolForTesting([card]);

  const page1 = await getTopicChapters('chapter_card', 0, 1);
  assert.ok(page1);
  assert.equal(page1!.chapters.length, 1);
  assert.equal(page1!.chapters[0].sectionTitle, 'Discovery and Recovery');
  assert.equal(page1!.hasMore, true);
  assert.equal(page1!.nextSectionIndex, page1!.chapters[0].sectionIndex);

  const page2 = await getTopicChapters('chapter_card', page1!.nextSectionIndex!, 1);
  assert.ok(page2);
  assert.equal(page2!.chapters.length, 1);
  assert.equal(page2!.chapters[0].sectionTitle, 'Gear Train Analysis');
  assert.equal(page2!.hasMore, false);
});

test('V1 feed: Today feature pins at Slot #0 when includeTodayFeature is requested', () => {
  configureFeedConfig({ flags: { poolsVarietyAndResurfacing: true } });
  const c1 = makeTopicCard('regular_1', { metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'CULTURAL_LORE' } });
  const cToday = makeTopicCard('today_featured_1', { metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON' } });
  const c2 = makeTopicCard('regular_2', { metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY' } });
  setCardsInPoolForTesting([c1, cToday, c2]);

  const res = generateFeed({
    deviceId: 'dev_today',
    limit: 3,
    batchSeed: 'today-seed',
    todayFeatureCardId: 'today_featured_1',
    includeTodayFeature: true,
  });

  assert.equal(res.cards[0].id, 'today_featured_1');
  assert.equal(res.cards[0].isTodayFeature, true);
  assert.equal(res.cards[0].metadata.feedPool, 'today_feature');
});

test('Phase 1 archive: topics beyond 200+ entries are never evicted', () => {
  const initialBatch = Array.from({ length: 220 }, (_, i) =>
    makeTopicCard(`perm_topic_${i}`, {
      title: `Permanent Topic ${i}`,
      addedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
    })
  );
  setCardsInPoolForTesting(initialBatch);
  const extraBatch = Array.from({ length: 35 }, (_, i) =>
    makeTopicCard(`perm_topic_extra_${i}`, {
      title: `Extra Permanent Topic ${i}`,
      addedAt: new Date(1_700_001_000_000 + i * 1000).toISOString(),
    })
  );
  const added = mergeCardsIntoPool(extraBatch);
  assert.equal(added, 35);
  assert.equal(getCardsInPool().length, 255, 'all 255 topics must remain without eviction');
});

test('Phase 1 archive: publishedAt > since returns only newer active topics', () => {
  const cutoff = 1_700_000_000_000;
  const oldTopic = makeTopicCard('old_1', {
    publishedAt: new Date(cutoff - 60_000).toISOString(),
  });
  const newActive = makeTopicCard('new_active_1', {
    publishedAt: new Date(cutoff + 60_000).toISOString(),
  });
  const newRetired = makeTopicCard('new_retired_1', {
    publishedAt: new Date(cutoff + 120_000).toISOString(),
    retiredAt: new Date(cutoff + 180_000).toISOString(),
  });
  setCardsInPoolForTesting([oldTopic, newActive, newRetired]);

  const newer = getTopicsPublishedSince(cutoff);
  assert.equal(newer.length, 1);
  assert.equal(newer[0].id, 'new_active_1');
});

test('Phase 1 archive: retired/missing share lookup returns structured retired payload without throwing', async () => {
  const retiredCard = makeTopicCard('retired_topic_1', {
    title: 'Retired Engineering Monograph',
    retiredAt: '2026-01-01T00:00:00.000Z',
  });
  setCardsInPoolForTesting([retiredCard]);

  const lookup = await getTopicArchiveLookup('retired_topic_1');
  assert.equal(lookup.status, 'retired');
  if (lookup.status === 'retired') {
    assert.equal(lookup.topic.id, 'retired_topic_1');
    assert.equal(lookup.topic.title, 'Retired Engineering Monograph');
  }

  const retired = await getRetiredTopicRecord('definitely_nonexistent_retired_id');
  assert.equal(retired, null);
});

test('Phase 2 safety: evaluateTopicEligibility strictly rejects living people and violence/atrocity/death', () => {
  // Living people cases
  assert.equal(
    evaluateTopicEligibility({
      title: 'Elena Vance',
      extract: 'Elena Vance is a Canadian marine biologist studying Pacific kelp forests.',
      categories: ['Category:Living people', 'Category:1985 births'],
    }).reason,
    'living_person'
  );
  assert.equal(
    evaluateTopicEligibility({
      title: 'Marcus Cole',
      extract: 'Marcus Cole (born 1978) competed at the national track championships.',
      categories: ['Category:1978 births'],
    }).reason,
    'living_person'
  );
  assert.equal(
    evaluateTopicEligibility({
      title: 'Jordan Rivera',
      extract: 'Jordan Rivera designed orbital antennae during early tests.',
      infoboxOrHtml: '| birth_date = 1984-05-12\n| nationality = American',
    }).reason,
    'living_person'
  );

  // Violence / atrocity / war crime / suicide / mass-casualty cases
  assert.equal(
    evaluateTopicEligibility({
      title: 'Operation Harbor Assault',
      extract: 'Investigators documented war crimes and mass murder in the valley.',
    }).reason,
    'violence_or_death'
  );
  assert.equal(
    evaluateTopicEligibility({
      title: 'Bridge Tragedy',
      extract: 'Over 420 passengers died when the timber trestle gave way.',
    }).reason,
    'violence_or_death'
  );
  assert.equal(
    evaluateTopicEligibility({
      title: 'Unknown Archive Victim',
      extract: 'Archival notes catalog the unusual case.',
      categories: ['Category:Deaths in 1912'],
    }).reason,
    'violence_or_death'
  );

  // Safe historical & archaeological topics must pass cleanly
  assert.equal(
    evaluateTopicEligibility({
      title: 'Sutton Hoo',
      extract: 'Sutton Hoo near Woodbridge in Suffolk is the site of two early medieval cemeteries dating from the 6th to 7th centuries.',
      categories: ['Category:Archaeological sites in Suffolk', 'Category:Anglo-Saxon sites'],
    }).eligible,
    true
  );
  assert.equal(
    evaluateTopicEligibility({
      title: 'Antikythera mechanism',
      extract: 'The Antikythera mechanism is an ancient Greek hand-powered brass orrery used to predict astronomical positions.',
      categories: ['Category:Ancient Greek technology'],
    }).eligible,
    true
  );
});

test('Phase 2 narrative ordering: structural Setup -> Turn -> Consequence preserved, hook <= 45 words, deck 5-8 cards', () => {
  const html = `
    <p>The brass astrolabe mechanism represents one of the earliest geared planetary calculators known to Mediterranean astronomy, though its exact workshop remains elusive across surviving museum inventories.</p>
    <h2>Early Origins</h2>
    <p>Greek astronomers in Alexandria constructed bronze geared models during the second century BCE to track lunar anomalies across multi-year eclipse cycles. Inscribed plates calibrated the zodiac ring to thirty-day solar intervals across seasonal festivals.</p>
    <h2>Gear Train Mechanism</h2>
    <p>Thirty interlocking triangular-toothed gear wheels rotated on concentric iron axles inside a cedar housing no larger than a shoebox. Pin-and-slot differential assemblies slowed the lunar pointer accurately near apogee and accelerated it cleanly near perigee.</p>
    <h2>Modern Radiographic Turn</h2>
    <p>High-resolution X-ray tomography scanned the fused bronze fragments in 2005 and uncovered previously hidden Greek dial inscriptions along the rear cover. Micro-CT slices revealed tiny twenty-four-letter calendar annotations that corrected a century of speculative museum reconstructions.</p>
    <h2>Scientific Consequence</h2>
    <p>Historians revised medieval clockwork timelines by more than a millennium after verifying the differential epicyclic gearing inside the fragments. Contemporary workshops subsequently milled working brass replicas that reproduced ancient eclipse predictions within single-day precision.</p>
  `;

  const extracted = extractParagraphsFromMediaWikiHtml(html, 'Brass Astrolabe', 'wikipedia_html');
  const pipeline = runDeterministicPipeline(extracted, {
    articleTitle: 'Brass Astrolabe',
    leadSummary: 'Ancient geared astronomical calculator.',
    maxFacts: MAX_FACTS,
  });

  assert.equal(MAX_FACTS, 8);
  assert.ok(pipeline.selected.length >= 5 && pipeline.selected.length <= 8);

  // Assert strictly monotonic structural order (sectionIndex -> paragraphIndex -> orderIndex)
  for (let i = 1; i < pipeline.selected.length; i++) {
    const prev = pipeline.selected[i - 1];
    const curr = pipeline.selected[i];
    const secPrev = prev.sectionIndex ?? Number.MAX_SAFE_INTEGER;
    const secCurr = curr.sectionIndex ?? Number.MAX_SAFE_INTEGER;
    assert.ok(secPrev <= secCurr, 'facts must remain in original section progression');
    if (secPrev === secCurr) {
      assert.ok((prev.paragraphIndex ?? 0) <= (curr.paragraphIndex ?? 0));
    }
  }

  // Server chronology preserves structural ordering as well
  const orderedFacts = orderFactsChronologically(
    pipeline.selected.map((s, idx) => ({
      id: `f_${idx}`,
      title: s.sectionTitle || `Detail ${idx + 1}`,
      text: s.text,
      sectionIndex: s.sectionIndex,
      paragraphIndex: s.paragraphIndex,
      orderIndex: s.orderIndex,
    }))
  );
  assert.deepEqual(
    orderedFacts.map((f) => f.text),
    pipeline.selected.map((s) => s.text)
  );

  // Hook word cap <= 45 words
  const longLead =
    'In 1901 Mediterranean sponge divers discovered fused bronze clockwork gears resting beside amphorae on a steep limestone shelf. Modern X-ray tomography later decoded subtle lunar inscriptions inside thirty interlocking plates that transformed how historians dated ancient precision mechanical engineering.';
  const hook = boundHookText(longLead);
  assert.ok(hook.split(/\s+/).filter(Boolean).length <= 45, `hook exceeded 45 words: ${hook}`);
});

test('Phase 2 media integrity: unmatched facts remain text_dominant and blocked symbols fail passHardGates', () => {
  const facts = [
    {
      id: 'f1',
      title: 'Lunar Gear Differential',
      text: 'The epicyclic lunar gear train modeled anomalous orbital speed across nineteen Saros cycles.',
    },
    {
      id: 'f2',
      title: 'Archival Harbor Ledger',
      text: 'Shipping manifests from 1884 cataloged timber exports along the northern canal.',
    },
  ];

  const gallery = [
    {
      url: 'https://upload.wikimedia.org/wikipedia/commons/lunar_gears_plate.jpg',
      attribution: 'Public Domain',
      caption: 'Close-up diagram of the lunar gear train and epicyclic differential',
      filename: 'Lunar_gear_train_epicyclic',
      section: 'Lunar Mechanism',
    },
    {
      url: 'https://upload.wikimedia.org/wikipedia/commons/unrelated_mountain.jpg',
      attribution: 'Public Domain',
      caption: 'Alpine glacier peaks photographed during summer solstice',
      filename: 'Alpine_glacier_summer',
      section: 'Geography',
    },
  ];

  const assigned = assignFactMedia(facts, gallery);
  assert.equal(assigned[0].mediaType, 'image');
  assert.equal(assigned[0].mediaUrl, gallery[0].url);
  assert.equal(assigned[1].mediaType, 'text_dominant', 'unmatched fact must stay text-dominant');
  assert.equal(assigned[1].mediaUrl, undefined, 'must never attach unrelated fallback image');

  // Hard gate blocks generic flags/logos unless topic is explicitly heraldry/flags
  const flagCandidate = {
    url: 'https://upload.wikimedia.org/wikipedia/commons/Flag_of_Greece.svg',
    title: 'Flag of Greece',
    description: 'National flag banner',
    license: 'Public Domain',
    attribution: 'Wikimedia Commons',
    kind: 'image' as const,
    tier: 4 as const,
    source: 'Wikimedia Commons',
    keys: ['flag_of_greece.svg'],
    features: { relevance: 0.5, quality: 0.7, visual: 0.3 },
    provenance: { query: 'Flag of Greece', rung: 1, rank: 1 },
  };
  assert.equal(
    passHardGates(flagCandidate, {
      topic: {
        title: 'Antikythera mechanism',
        category: 'Ancient Greek technology',
        clean: 'antikythera mechanism',
        tokens: ['antikythera', 'mechanism'],
        aliases: [],
        summary: '',
      },
    }).ok,
    false
  );
  assert.equal(
    passHardGates(flagCandidate, {
      topic: {
        title: 'Flag of Greece',
        category: 'Flags',
        clean: 'flag of greece',
        tokens: ['flag', 'greece'],
        aliases: [],
        summary: '',
      },
    }).ok,
    true
  );
});

test('Phase 2 chapters media attachment and active archive related-topic graph (3-5 IDs)', () => {
  const html = `
    <h2>Radiographic Discovery</h2>
    <p>Technicians assembled portable X-ray scanners in 2005 inside the National Archaeological Museum basement to map internal bronze plates.</p>
  `;
  const chapters = extractArticleChaptersFromHtml(
    html,
    'Antikythera mechanism',
    [],
    [
      {
        section: 'Radiographic Discovery',
        url: 'https://upload.wikimedia.org/wikipedia/commons/xray_scanner.jpg',
        type: 'image',
        license: 'CC-BY-4.0',
      },
    ]
  );
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].mediaUrl, 'https://upload.wikimedia.org/wikipedia/commons/xray_scanner.jpg');
  assert.equal(chapters[0].mediaType, 'image');

  const anchor = makeTopicCard('anchor_1', {
    title: 'Antikythera mechanism',
    tags: ['ancient technology', 'gearwork', 'astronomy'],
    relatedTopics: ['Astrolabe', 'Orrery'],
  });
  const peerA = makeTopicCard('peer_astrolabe', {
    title: 'Astrolabe',
    tags: ['ancient technology', 'astronomy'],
  });
  const peerB = makeTopicCard('peer_orrery', {
    title: 'Orrery',
    tags: ['gearwork', 'astronomy'],
  });
  const peerC = makeTopicCard('peer_clepsydra', {
    title: 'Clepsydra',
    tags: ['ancient technology'],
  });
  const peerD = makeTopicCard('peer_sextant', {
    title: 'Marine sextant',
    tags: ['astronomy'],
  });
  const retiredPeer = makeTopicCard('retired_peer', {
    title: 'Retired Brass Dial',
    tags: ['ancient technology', 'gearwork', 'astronomy'],
    retiredAt: '2026-01-01T00:00:00.000Z',
  });

  const ids = computeRelatedArchiveIds(anchor, [anchor, peerA, peerB, peerC, peerD, retiredPeer], 5);
  assert.ok(ids.length >= 3 && ids.length <= 5, `expected 3-5 related IDs, got ${ids.length}`);
  assert.ok(!ids.includes('anchor_1'), 'must exclude self');
  assert.ok(!ids.includes('retired_peer'), 'must exclude retired topics');
  assert.equal(ids[0] === 'peer_astrolabe' || ids[1] === 'peer_astrolabe', true);
});

test('Phase 3 ranking: active dwellMs + hookViewed3s + related_topic boost rank; source_click/wiki_click stay neutral', () => {
  const highDwellCard = makeTopicCard('high_dwell', {
    metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON' },
  });
  const sourceClickCard = makeTopicCard('only_source_clicks', {
    metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON' },
  });
  const lowDwellCard = makeTopicCard('low_dwell', {
    metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON' },
  });
  setCardsInPoolForTesting([lowDwellCard, sourceClickCard, highDwellCard]);

  for (const id of ['high_dwell', 'only_source_clicks', 'low_dwell']) {
    for (let i = 0; i < 10; i++) recordMetricEvent(id, 'impression');
  }

  enqueueTelemetryEvent({
    deviceId: 'dev_dwell_1',
    cardId: 'high_dwell',
    eventType: 'DWELL',
    dwellMs: 42000,
    hookViewed3s: true,
    metadata: { slideIndex: 0 },
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_dwell_1',
    cardId: 'high_dwell',
    eventType: 'related_topic',
  });

  enqueueTelemetryEvent({
    deviceId: 'dev_dwell_2',
    cardId: 'low_dwell',
    eventType: 'DWELL',
    dwellMs: 1200,
    metadata: { slideIndex: 0 },
  });

  enqueueTelemetryEvent({
    deviceId: 'dev_dwell_3',
    cardId: 'only_source_clicks',
    eventType: 'source_click',
  });
  enqueueTelemetryEvent({
    deviceId: 'dev_dwell_3',
    cardId: 'only_source_clicks',
    eventType: 'wiki_click',
  });

  const fixedNow = Date.now();
  const scoreHigh = calculateBaseGlobalQuality(getMetricRecord('high_dwell'), undefined, fixedNow);
  const scoreSource = calculateBaseGlobalQuality(getMetricRecord('only_source_clicks'), undefined, fixedNow);
  const scoreLow = calculateBaseGlobalQuality(getMetricRecord('low_dwell'), undefined, fixedNow);

  assert.ok(scoreHigh > scoreSource, 'active dwell & deeper trail must boost quality score');
  assert.ok(scoreSource > scoreLow, 'low dwell scores lower than unclicked baseline');
  assert.equal(getMetricRecord('only_source_clicks').goDeeper, 0);
  assert.equal(getMetricRecord('high_dwell').hookViewed3sCount, 1);
  assert.equal(getMetricRecord('high_dwell').goDeeper, 1);
});

test('Phase 3 feed ordering: sharedTopicId at Slot 0, Today Topic next, since topics beneath, and default variety guard', () => {
  const now = 1_750_000_000_000;
  const sinceIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();

  const pool: RiffleCard[] = [
    makeTopicCard('today_topic', {
      publishedAt: new Date(now - 5 * 24 * 60 * 60 * 1000).toISOString(),
      mediaType: 'image',
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'SCIENTIFIC_PHENOMENON' },
    }),
    makeTopicCard('shared_topic', {
      publishedAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(),
      mediaType: 'video',
      videoUrl: 'https://upload.wikimedia.org/sample.webm',
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'HISTORICAL_MYSTERY' },
    }),
    makeTopicCard('new_since_1', {
      publishedAt: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      mediaType: 'text_dominant',
      imageUrl: undefined,
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'ART_ARCHITECTURE' },
    }),
    makeTopicCard('older_retired', {
      publishedAt: new Date(now - 1 * 60 * 60 * 1000).toISOString(),
      retiredAt: new Date(now - 30 * 60 * 1000).toISOString(),
      metadata: { curationType: 'automatic', slotIndex: 0, narrativeGroup: 'CULTURAL_LORE' },
    }),
    ...Array.from({ length: 8 }, (_, idx) =>
      makeTopicCard(`archive_${idx}`, {
        publishedAt: new Date(now - (12 + idx) * 24 * 60 * 60 * 1000).toISOString(),
        mediaType: idx % 2 === 0 ? 'image' : 'text_dominant',
        imageUrl: idx % 2 === 0 ? `https://upload.wikimedia.org/sample_${idx}.jpg` : undefined,
        metadata: {
          curationType: 'automatic',
          slotIndex: 0,
          narrativeGroup: idx % 3 === 0 ? 'SCIENTIFIC_PHENOMENON' : 'NATURAL_WONDERS',
        },
      })
    ),
  ];
  setCardsInPoolForTesting(pool);

  // Returning visitor without shared link: Today's topic at index 0, publishedAt > since immediately after
  const feedRes = generateFeed(
    {
      deviceId: 'dev_returning',
      since: sinceIso,
      todayFeatureCardId: 'today_topic',
      limit: 10,
      batchSeed: 'phase3-since-test',
    },
    now
  );
  assert.equal(feedRes.cards[0].id, 'today_topic');
  assert.equal(feedRes.cards[0].isTodaysTopic, true);
  assert.equal(feedRes.cards[1].id, 'new_since_1');
  assert.equal(feedRes.cards[1].isNewSinceLastVisit, true);
  assert.equal(feedRes.cards.some((c) => c.id === 'older_retired'), false, 'retired topics never appear in feed');

  // Variety cap holds across the batch by default
  for (let i = 2; i < feedRes.cards.length; i++) {
    const g0 = feedRes.cards[i - 2].metadata.narrativeGroup;
    const g1 = feedRes.cards[i - 1].metadata.narrativeGroup;
    const g2 = feedRes.cards[i].metadata.narrativeGroup;
    assert.ok(!(g0 === g1 && g1 === g2), 'variety guard prevents 3 consecutive same category');
  }

  // Deep-linked shared topic sits at Slot 0 and Today's Topic at Slot 1
  const shareFeed = generateFeed(
    {
      deviceId: 'dev_shared_visitor',
      sharedTopicId: 'shared_topic',
      todayFeatureCardId: 'today_topic',
      limit: 6,
      batchSeed: 'phase3-share-test',
    },
    now
  );
  assert.equal(shareFeed.cards[0].id, 'shared_topic');
  assert.equal(shareFeed.cards[1].id, 'today_topic');
  assert.equal(shareFeed.cards[1].isTodaysTopic, true);
});

test('Phase 3 share & telemetry: retired OG tags + full V1 funnel aggregation', () => {
  const baseHtml =
    '<html><head><title>Riffle</title><meta name="description" content="d" /><meta property="og:title" content="t" /><meta property="og:description" content="d" /><meta property="og:type" content="website" /><meta property="og:url" content="https://riffle.app" /><meta name="twitter:card" content="summary" /></head><body></body></html>';
  const retiredHtml = injectRetiredOgTags(baseHtml, 'Old Brass Orrery', 'https://riffle.app/?t=old_1');
  assert.match(retiredHtml, /Old Brass Orrery · Archived on Riffle/);
  assert.match(retiredHtml, /Explore today&#x27;s featured topic|Explore today/);

  // Emit full V1 funnel & share-landing session depth >= 3
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't1', eventType: 'impression', refShare: 't1' });
  enqueueTelemetryEvent({
    deviceId: 'dev_v1',
    cardId: 't1',
    eventType: 'DWELL',
    dwellMs: 3600,
    metadata: { slideIndex: 0 },
  });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't1', eventType: 'deck_opened' });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't1', eventType: 'deck_completed' });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't1', eventType: 'keep_reading' });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't2', eventType: 'TOPIC_VIEW' });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't3', eventType: 'TOPIC_VIEW' });
  enqueueTelemetryEvent({ deviceId: 'dev_v1', cardId: 't4', eventType: 'TOPIC_VIEW' });

  const dashboard = getAnalyticsDashboardMetrics();
  assert.equal(dashboard.funnel.impressions, 1);
  assert.equal(dashboard.funnel.hookViewed3s, 1);
  assert.equal(dashboard.funnel.deckOpened, 1);
  assert.equal(dashboard.funnel.deckCompleted, 1);
  assert.equal(dashboard.funnel.deeperActions.keepReading, 1);
  assert.equal(dashboard.rates.firstVisitDeckOpenRate, 1);
  assert.equal(dashboard.rates.shareDepth3PlusRate, 1);
});

test('Phase 4 reader: ISO visitMeta cadence, slide metadata propagation, and unlimited chapter deck expansion', () => {
  const isoVisit = '2026-10-01T12:00:00.000Z';
  const cold = evaluateIntroCadence({
    meta: { introSeenAt: null, lastVisitAt: null, repeatVisitCount: 0 },
    hasDeepLink: false,
  });
  assert.equal(cold.shouldShowIntro, true);
  assert.equal(cold.previousVisitAtIso, null);

  const returningAfter30Days = evaluateIntroCadence({
    meta: { introSeenAt: isoVisit, lastVisitAt: isoVisit, repeatVisitCount: 3 },
    hasDeepLink: false,
  });
  assert.equal(returningAfter30Days.shouldShowIntro, false);
  assert.equal(returningAfter30Days.previousVisitAtIso, isoVisit);

  const rawCard = {
    ...makeTopicCard('p4_1', {
      title: 'Subterranean Ice Caves of Romania',
      disputeLabel: 'Disputed' as const,
      isTodayFeature: false,
      hasMoreChapters: true,
    }),
    isTodaysTopic: false,
    isNewSinceLastVisit: true,
    facts: Array.from({ length: 6 }, (_, i) => ({
      id: `p4_1_fact_${i + 1}`,
      title: `Fact ${i + 1}`,
      text: `Distinct historical geological passage number ${i + 1} describing subterranean limestone chambers and frost dating evidence.`,
    })),
  };

  const topic = transformCardToTopic(rawCard as any);
  assert.equal(topic.isNewSinceLastVisit, true);
  assert.equal(topic.isTodaysTopic, false);
  assert.equal(topic.disputeLabel, 'Disputed');
  assert.equal(topic.hasMoreChapters, true);
  assert.equal(topic.sourceLabel, 'Wiki');

  // Append 10 extra chapter cards beyond the initial deck cap; none should be truncated
  const extraChapters = Array.from({ length: 10 }, (_, idx) => ({
    ...topic.cards[0],
    id: `p4_1_ch_${idx + 1}_1`,
    cardType: 'statement' as const,
    isChapterCard: true,
    sectionTitle: `Chapter ${idx + 1}`,
    chapterIndex: idx + 1,
    extractText: `Additional source chapter ${idx + 1} passage exploring ice core stratigraphy in depth.`,
  }));

  const expandedTopic = {
    ...topic,
    cards: [...topic.cards, ...extraChapters],
  };
  const deck = buildTopicDeck(expandedTopic);
  assert.ok(deck.length > DECK_CAP, `expected deck length (${deck.length}) > DECK_CAP (${DECK_CAP})`);
  assert.equal(deck[deck.length - 1].cardType, 'summary', 'summary card remains last after chapter appends');
  assert.equal(deck[deck.length - 2].id, 'p4_1_ch_10_1', 'last chapter sits immediately before summary card');
});

after(async () => {
  await pool?.end();
});
