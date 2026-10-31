import {
  fetchDiscoveryTopics,
  fetchAdditionalFacts,
} from '/Users/ashzade/Desktop/smartscroll/smartscroll/src/services/wikipediaService';
import {
  resetDiscoveryCursor,
  DISCOVERY_TARGETS,
} from '/Users/ashzade/Desktop/smartscroll/smartscroll/src/services/curationSources';
import { parseHTML } from 'linkedom';
import * as https from 'https';
import * as fs from 'fs';

// --- Real Wikipedia fetch via Node https (works here; undici fetch does not due to Zscaler CA)
function httpsGet(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'SmartScroll/1.0 (research; contact@smartscroll.local)' } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve(data));
      }
    );
    req.on('error', reject);
  });
}

// Pre-fetched categorymembers data (curl-fetched earlier)
const cmFiles: Record<string, string> = {
  'Category:Historical mysteries': '/tmp/ss_test/cm_0.json',
  'Category:Anomalies': '/tmp/ss_test/cm_1.json',
  'Category:Lost cities and towns': '/tmp/ss_test/cm_2.json',
  'Category:Ghost ships': '/tmp/ss_test/cm_3.json',
  'Category:Fringe science': '/tmp/ss_test/cm_4.json',
  'Category:Accidental discoveries': '/tmp/ss_test/cm_5.json',
  'Category:Unexplained phenomena': '/tmp/ss_test/cm_6.json',
  'Category:Cryptids': '/tmp/ss_test/cm_7.json',
};
const emptyCm = { query: { categorymembers: [] } };
const findCmData = (category: string) =>
  cmFiles[category] ? JSON.parse(fs.readFileSync(cmFiles[category], 'utf8')) : emptyCm;

// Mock the proxy fetch path used by the service
function mockResponse(payload: any): any {
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    body: { cancel: async () => {} },
  };
}

let probeCount = 0;
(globalThis as any).fetch = async (input: any) => {
  const url: string = typeof input === 'string' ? input : input.url;
  if (url.startsWith('/api/wikimedia?url=')) {
    const inner = decodeURIComponent(url.replace('/api/wikimedia?url=', ''));
    const obj = new URL(inner);
    if (obj.searchParams.get('list') === 'categorymembers') {
      const cat = obj.searchParams.get('cmtitle') || '';
      const r = mockResponse(findCmData(cat));
      if (probeCount++ < 3) console.log(`[mock] proxy categorymembers ${cat} -> status=${r.status} ct=${r.headers.get('content-type')}`);
      return r;
    }
    // summary + parse endpoints: fetch real data via https
    const raw = await httpsGet(inner);
    return mockResponse(JSON.parse(raw));
  }
  throw new Error('unexpected direct fetch: ' + url);
};

// DOMParser for fetchAdditionalFacts
class FakeDOMParser {
  parseFromString(html: string) {
    return parseHTML(html).document;
  }
}
(globalThis as any).DOMParser = FakeDOMParser;

async function main() {
  console.log('DISCOVERY_TARGETS order (first 8):');
  DISCOVERY_TARGETS.slice(0, 8).forEach((t, i) =>
    console.log(`  ${i}. [${t.group}] ${t.category}`)
  );

  // ---- TEST 1: discovery cursor hops past empty categories ----
  resetDiscoveryCursor();
  const batch1 = await fetchDiscoveryTopics(4);
  console.log('\n=== TEST 1: fetchDiscoveryTopics(4) after reset ===');
  console.log(`  count=${batch1.length}`);
  batch1.forEach((t) =>
    console.log(`  [${t.category}] ${t.displayName} -> ${t.cards.length} cards`)
  );
  const groups1 = new Set(batch1.map((t) => t.category));
  console.log(`  narrative groups used: ${[...groups1].join(', ')}`);

  // Second batch should continue the cursor (from index 4 -> Fringe science, etc.)
  const batch2 = await fetchDiscoveryTopics(4);
  console.log('\n=== TEST 1b: second batch (cursor should have advanced) ===');
  console.log(`  count=${batch2.length}`);
  batch2.forEach((t) =>
    console.log(`  [${t.category}] ${t.displayName}`)
  );

  const allTitles = new Set([...batch1, ...batch2].map((t) => t.slug));
  console.log(`\n  total unique slugs across 2 batches: ${allTitles.size}`);

  // ---- TEST 2: section header hook selection ----
  console.log('\n=== TEST 2: fetchAdditionalFacts section-hook selection ===');
  // Build a topic pointing at a real article with a "Controversy" section
  const topic = {
    id: 'topic_test',
    slug: 'mandela-effect',
    displayName: 'Mandela effect',
    category: 'SCIENTIFIC_PHENOMENON',
    searchQueries: [],
    articleWordCount: 3800,
    internalLinksDegree: 48,
    isBiography: false,
    rollingAttentionVelocity: 4.4,
    featuredQuote: '',
    leadImage: '',
    leadAttribution: '',
    wikipediaSlug: 'Mandela_effect',
    cards: [{ id: 'c0' } as any, { id: 'c1' } as any],
  };
  const facts = await fetchAdditionalFacts(topic as any);
  console.log(`  returned ${facts.length} cards; focusTags: ${facts.map((f) => f.focusTag).join(' | ')}`);
  if (facts[0]) {
    console.log(`  first extract (120 chars): ${facts[0].extractText.slice(0, 120)}`);
  }
  const usedHook = facts.length > 0 && facts.every((f) => f.focusTag === 'NARRATIVE HOOK');
  const usedFallback = facts.length > 0 && facts.every((f) => f.focusTag === 'ARCHIVAL DETAIL');
  console.log(`  -> ${usedHook ? 'NARRATIVE HOOK sections selected ✓' : usedFallback ? 'fell back to body paragraphs (no hook section matched)' : 'mixed (unexpected)'}`);
}

main().catch((e) => {
  console.error('TEST HARNESS ERROR:', e);
  process.exit(1);
});
