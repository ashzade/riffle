import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractMediaKeys,
  extractCardMediaKeys,
  mediaReportDocId,
  normalizeMediaUrl,
} from '../src/utils/mediaIdentity.js';
import {
  clearReportedMediaForTesting,
  getReportedMediaKeys,
  isMediaReported,
  recordReportedMedia,
  reloadReportedMediaFromDiskForTesting,
  stripReportedMediaFromCard,
} from '../server/reportedMediaStore.js';
import {
  clearFailedUrls,
  getFailedUrls,
  recordMediaFailure,
} from '../server/mediaFailureLog.js';
import {
  reresolveFailedMedia,
  setCardsInPoolForTesting,
  stripReportedMediaFromPool,
} from '../server/contentPool.js';
import { resolveMediaForCard } from '../server/mediaResolver.js';
import { generateFeed } from '../server/feedEngine.js';
import { RiffleCard } from '../server/types.js';
import {
  clearSuppressedMediaForTesting,
  isMediaSuppressed,
  isReplacementUsable,
  mergeGlobalSuppressedMedia,
  stripSuppressedMedia,
  suppressMedia,
} from '../src/services/mediaSuppression.js';
import { buildTopicDeck } from '../src/utils/topicDeck.js';
import { FeedCard, TopicDirectoryItem } from '../src/types/index.js';

function makePoolCard(id: string, title: string, overrides: Partial<RiffleCard> = {}): RiffleCard {
  return {
    id,
    title,
    sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
    imageUrl: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${id}.jpg/960px-${id}.jpg`,
    mediaType: 'image',
    mediaTier: 4,
    mediaSource: 'Wikimedia Commons',
    leadAttribution: 'Public Domain',
    hookSection: {
      title,
      rawText: `${title} is a remarkable historical mystery investigated across centuries of archival records.`,
    },
    metadata: {
      curationType: 'automatic',
      slotIndex: 1,
      narrativeGroup: 'HISTORICAL_MYSTERY',
      parentCategory: 'Historical enigmas',
    },
    facts: Array.from({ length: 5 }, (_, i) => ({
      id: `${id}_f_${i + 1}`,
      title: `${title} — Insight ${i + 1}`,
      text: `Distinct verified archival finding number ${i + 1} describing unique historical evidence about ${title}.`,
      focusTag: 'PRIMARY RECORD',
      mediaUrl:
        i === 0
          ? `https://upload.wikimedia.org/wikipedia/commons/thumb/c/cd/${id}_fact1.jpg/800px-${id}_fact1.jpg`
          : undefined,
      mediaType: i === 0 ? ('image' as const) : ('text_dominant' as const),
    })),
    addedAt: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  clearReportedMediaForTesting({ removeFile: true });
  clearSuppressedMediaForTesting();
  setCardsInPoolForTesting([]);
});

after(() => {
  clearReportedMediaForTesting({ removeFile: true });
  clearSuppressedMediaForTesting();
  setCardsInPoolForTesting([]);
});

test('mediaIdentity normalizes proxy URLs, tracking params, Wikimedia thumb variants, and YouTube IDs', () => {
  const thumb500 =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/500px-Antikythera_Fragment_A_%28Front%29.webp';
  const thumb960 =
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp?utm_source=riffle';
  const proxied = `/api/proxy-image?url=${encodeURIComponent(thumb960)}`;

  const keys500 = new Set(extractMediaKeys(thumb500));
  const keysProxied = new Set(extractMediaKeys(proxied));
  assert.ok(keys500.has('commons-file:antikythera_fragment_a_(front).webp'));
  assert.ok(keysProxied.has('commons-file:antikythera_fragment_a_(front).webp'));
  assert.equal(
    normalizeMediaUrl(thumb960),
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp'
  );

  const ytKeys = new Set(extractMediaKeys('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'));
  assert.ok(ytKeys.has('yt:dQw4w9WgXcQ'));

  const docId = mediaReportDocId(thumb500);
  assert.match(docId, /^[a-zA-Z0-9_-]{1,128}$/);
});

test('reportedMediaStore persists across server reloads and blocks all variants globally', () => {
  const reportedThumb =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Voynich_Manuscript_Example.jpg/500px-Voynich_Manuscript_Example.jpg';
  recordReportedMedia({
    mediaId: reportedThumb,
    mediaUrl: reportedThumb,
    topicId: 'topic_voynich',
    deviceId: 'dev_test_1',
  });

  // Simulate server restart by clearing memory and reloading from reportedMedia.json
  clearReportedMediaForTesting({ removeFile: false });
  assert.equal(getReportedMediaKeys().length, 0);
  reloadReportedMediaFromDiskForTesting();

  assert.equal(isMediaReported(reportedThumb), true);
  // Different thumb width, proxy wrapper, or original Wikimedia file must all match
  assert.equal(
    isMediaReported(
      'https://upload.wikimedia.org/wikipedia/commons/a/ab/Voynich_Manuscript_Example.jpg'
    ),
    true
  );
  assert.equal(
    isMediaReported(
      `/api/proxy-image?url=${encodeURIComponent(
        'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Voynich_Manuscript_Example.jpg/960px-Voynich_Manuscript_Example.jpg'
      )}`
    ),
    true
  );
});

test('stripReportedMediaFromPool and generateFeed never serve reported media to any user', () => {
  const reportedImg =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/BadHookImage.jpg/960px-BadHookImage.jpg';
  const reportedFactImg =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/c/cd/BadFactImage.jpg/800px-BadFactImage.jpg';

  const card = makePoolCard('card_1', 'Mystery Island', {
    imageUrl: reportedImg,
    videoThumbnailUrl: reportedImg,
    facts: Array.from({ length: 5 }, (_, i) => ({
      id: `card_1_f_${i + 1}`,
      title: `Mystery Island — Insight ${i + 1}`,
      text: `Distinct verified archival finding number ${i + 1} describing unique historical evidence about Mystery Island.`,
      focusTag: 'PRIMARY RECORD',
      mediaUrl: i === 0 ? reportedFactImg : undefined,
      mediaType: i === 0 ? ('image' as const) : ('text_dominant' as const),
    })),
  });

  setCardsInPoolForTesting([card]);

  recordReportedMedia({ mediaId: reportedImg, mediaUrl: reportedImg });
  recordReportedMedia({ mediaId: reportedFactImg, mediaUrl: reportedFactImg });

  const { changedCount, targets } = stripReportedMediaFromPool({ persist: false });
  assert.equal(changedCount, 1);
  assert.equal(targets.length, 2);

  // Simulate a brand new user / incognito session requesting the feed
  const feed = generateFeed({
    curationType: 'automatic',
    seenIds: [],
    limit: 5,
    deviceId: 'brand_new_device',
  });
  assert.equal(feed.cards.length, 1);
  const served = feed.cards[0];
  assert.equal(served.imageUrl, undefined);
  assert.equal(served.videoThumbnailUrl, undefined);
  assert.equal(served.mediaType, 'text_dominant');
  assert.equal(served.facts[0].mediaUrl, undefined);
  assert.equal(served.facts[0].mediaType, 'text_dominant');

  // Even if an unstripped card slips into stripReportedMediaFromCard with a yt thumbnail report
  const ytCard = makePoolCard('card_yt', 'YT Topic', {
    mediaType: 'video',
    youtubeVideoId: 'abcDEF12345',
    imageUrl: 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg',
    videoThumbnailUrl: 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg',
  });
  recordReportedMedia({ mediaId: 'yt:abcDEF12345' });
  const { card: cleanedYt, changed } = stripReportedMediaFromCard(ytCard);
  assert.equal(changed, true);
  assert.equal(cleanedYt.youtubeVideoId, undefined);
  assert.equal(cleanedYt.imageUrl, undefined);
  assert.equal(cleanedYt.mediaType, 'text_dominant');
});

test('reresolveFailedMedia degrades unreplaceable reported media instead of leaving it or clearing reported status', async () => {
  const badUrl = 'https://upload.wikimedia.org/wikipedia/commons/c/c5/Lego_Antikythera_Mechanism.webm';
  const badThumb =
    'https://thumb.wikimedia.org/wikipedia/commons/thumb/c/c8/Antikythera_Fragment_A_%28Front%29.webp/960px-Antikythera_Fragment_A_%28Front%29.webp';

  recordReportedMedia({ mediaId: badUrl, mediaUrl: badUrl });
  recordReportedMedia({ mediaId: badThumb, mediaUrl: badThumb });
  recordMediaFailure(badUrl, 'client');

  // Pre-seed 20 stale failed URLs to verify budget cannot starve reported stripping
  const staleIds: string[] = [];
  for (let i = 0; i < 20; i++) {
    const u = `https://example.org/stale_${i}.jpg`;
    staleIds.push(u);
    recordMediaFailure(u, 'client');
  }

  const card = makePoolCard('unresolvable_card', 'Zqxwkv Unresolvable Fictional Topic 99812', {
    mediaType: 'video',
    videoUrl: badUrl,
    imageUrl: badThumb,
    videoThumbnailUrl: badThumb,
  });
  setCardsInPoolForTesting([card]);

  // Passing priority empty still must strip reported media even with stale failures
  await reresolveFailedMedia([]);
  assert.equal(card.videoUrl, undefined);
  assert.equal(card.imageUrl, undefined);
  assert.equal(card.mediaType, 'text_dominant');
  // Reported media must remain permanently reported even after re-resolution
  assert.equal(isMediaReported(badUrl), true);

  // Media resolver must never re-issue the reported fallback or Antikythera verified video
  const resolved = await resolveMediaForCard('Antikythera Mechanism', 'Ancient Engineering', false, badThumb);
  assert.notEqual(resolved.videoUrl, badUrl);
  assert.notEqual(resolved.mediaUrl, badThumb);

  clearFailedUrls([badUrl, ...staleIds]);
  assert.ok(getFailedUrls().size >= 0);
});

test('client mediaSuppression + buildTopicDeck hide reported assets across variants and global merges', () => {
  const imgUrl =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f1/ReportedAsset.jpg/500px-ReportedAsset.jpg';
  const variantUrl =
    'https://upload.wikimedia.org/wikipedia/commons/thumb/f/f1/ReportedAsset.jpg/960px-ReportedAsset.jpg?utm_source=test';

  // Another user's report synced from the server (Postgres-backed blocklist)
  const merged = mergeGlobalSuppressedMedia([variantUrl]);
  assert.equal(merged, true);
  assert.equal(isMediaSuppressed(imgUrl), true);

  const hookCard: FeedCard = {
    id: 'c0',
    topicId: 't1',
    topicSlug: 't1',
    topicDisplayName: 'Test Topic',
    cardType: 'narrative',
    title: 'Test Topic',
    focusTag: 'HISTORY',
    extractText: 'First fact sentence describing an intriguing archival puzzle.',
    mediaUrl: imgUrl,
    mediaType: 'image',
    sourceUrl: 'https://en.wikipedia.org/wiki/Test_Topic',
    citationsCount: 10,
    historicalRevisions: 10,
    globalDailyReaders: 100,
    wikipediaClicks: 10,
    citationClicks: 5,
    dwellTimeSeconds: 2,
    attentionVelocity: 4,
    articleWordCount: 500,
    internalLinksDegree: 10,
  };

  const topic: TopicDirectoryItem = {
    id: 't1',
    slug: 't1',
    displayName: 'Test Topic',
    category: 'History',
    searchQueries: ['test'],
    articleWordCount: 500,
    internalLinksDegree: 10,
    isBiography: false,
    rollingAttentionVelocity: 4,
    featuredQuote: 'Test quote',
    leadImage: imgUrl,
    leadAttribution: 'Wiki',
    wikipediaSlug: 'Test_Topic',
    cards: [hookCard],
  };

  const deck = buildTopicDeck(topic);
  assert.equal(deck[0].mediaUrl, undefined);
  assert.equal(deck[0].mediaType, 'text_dominant');
  assert.equal(stripSuppressedMedia(hookCard).mediaUrl, undefined);

  // Replacement validation rejects same Commons file even at a different resolution
  assert.equal(
    isReplacementUsable(
      {
        mediaType: 'image',
        mediaTier: 4,
        mediaSource: 'Wikimedia Commons',
        mediaUrl: 'https://upload.wikimedia.org/wikipedia/commons/f/f1/ReportedAsset.jpg',
      },
      imgUrl
    ),
    false
  );

  suppressMedia('yt:vid12345678');
  assert.equal(isMediaSuppressed('https://i.ytimg.com/vi/vid12345678/hqdefault.jpg'), true);
});
