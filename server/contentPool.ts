import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { MediaCandidate, RiffleCard, RiffleFact, MediaOutcome } from './types.js';
import { resolveMediaForCard, searchMediaCandidates, ResolvedMedia } from './mediaResolver.js';
import { classifyUnsafeMedia, isVideoDurationAllowed } from './mediaScoring.js';
import { lookupIndexedAsset } from './mediaIndex.js';
import { fetchArticleMedia, ArticleMediaItem } from './articleMedia.js';
import { getFailedUrls, clearFailedUrls } from './mediaFailureLog.js';
import { isMediaReported, stripReportedMediaFromCard } from './reportedMediaStore.js';
import {
  extractMediaKeys,
  isWikimediaUiArtifact,
  isWikimediaUiArtifactUrl,
} from '../src/utils/mediaIdentity.js';
import { normalizeMediaSlots, stripVideoToStill, type MediaSlotFields } from '../src/utils/mediaSlots.js';
import { isVideosEnabled } from './mediaConfig.js';
import {
  buildTakeaways,
  classifyArcStage,
  estimateReadSeconds,
  orderFactsChronologically,
  positionalStage,
} from './chronology.js';
import { detectDisputeLabel } from './eligibility.js';
import {
  isFictionalOrPopCultureTopic,
  isFictionalSubcategory,
} from '../src/utils/fictionalTopicFilter.js';
import {
  assessTopicSafety,
  assessTopicsSafety,
  fetchCompleteCategories,
  type SafetySignals,
} from './wikiSafety.js';
import { SAFETY_SIGNALS_VERSION, type EligibilityResult } from './eligibility.js';
import { WIKIMEDIA_USER_AGENT, fetchWikimedia, isWikiRateLimited } from './wikimediaShared.js';
import {
  getMediaUpgradeBudget,
  getMediaUpgradeMaxAttempts,
  getMediaTerminalRecheckMs,
  getMediaGapFactSlots,
  isMediaFactUpgradesEnabled,
  isMediaUpgradePassEnabled,
  isMediaUpgradePersistEnabled,
} from './mediaConfig.js';
import { invalidateServingIndex } from './servingIndex.js';
import { buildArticleChapters, deckTextsFromFacts, type BuiltChapter } from './chapterExtraction.js';
import { harvestPreNarrated, refetchPreNarratedMedia } from './preNarrated.js';
import { SEED_TOPICS } from '../src/data/seedTopics.js';
import { applyTextOnlyFallback } from '../src/utils/mediaCadence.js';
import { boundHookText } from '../src/utils/sentenceChunk.js';
// Shared text pipeline (docs/pre-narrated-sources-plan.md §7.1): the same
// sanitization/sentence rules as the Wikipedia harvest, now reusable by the
// pre-narrated source fetchers. Re-exported to preserve this module's surface.
export {
  sanitizeText,
  splitProtectedSentences,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  resolveLeadingPronouns,
  normalizeTopicKey,
  standardizeFacts,
  MIN_FACTS,
  MAX_FACTS,
  meetsMinFacts,
  isVerbatimCard,
} from './textUtils.js';
import {
  sanitizeText,
  splitProtectedSentences,
  normalizeContentFingerprint,
  hasOverviewOverlap,
  normalizeTopicKey,
  standardizeFacts,
  extractHookRemainder,
  MIN_FACTS,
  meetsMinFacts,
  isVerbatimCard,
} from './textUtils.js';
import {
  CURRENT_QUALITY_VERSION,
  RejectReason,
  extractParagraphsFromMediaWikiHtml,
  extractCandidatesFromText,
  runDeterministicPipeline,
  evaluateStructuralGate,
  resolveOpenerConservatively,
  scoreCandidate,
  assignContentLabel,
  scoreTopicQuality,
  isDisallowedContemporaryTopic,
  BOILERPLATE_PATTERNS,
  DEFAULT_MIN_FACT_SCORE,
  CandidateExtraction,
} from '../src/utils/snippetPipeline.js';
import {
  curateArticleWithAi,
  evaluateCuratedTopic,
  evaluateCuratedTopicWithAi,
  isAiCurationEnabled,
  getLocalLlmBaseUrl,
  type AiGenerateAdapter,
} from './aiCurator.js';

import { DATA_DIR } from './paths.js';

export { DATA_DIR };

const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

export { WIKIMEDIA_USER_AGENT, extractParagraphsFromMediaWikiHtml };

/**
 * LLM-only persistence gate (t_de2371da). AI_CURATION_SKIP_ON_FAILURE=true
 * means only LLM-curated cards may be persisted: when AI curation is enabled
 * and the card was not curated by the LLM (validation/anchor failure,
 * llm_error/cooldown/unavailable, too-few grounded facts, or a shortlist
 * below MIN_FACTS), the harvest returns null instead of building a
 * deterministic fallback card. Flag off (default) preserves deterministic
 * degradation. Flag on with AI disabled also falls back — the gate only
 * applies when the LLM path was available.
 */
export function isLlmOnlyPersistenceEnabled(): boolean {
  return /^(1|true|yes)$/i.test((process.env.AI_CURATION_SKIP_ON_FAILURE || '').trim());
}

export function shouldSkipNonLlmCard(opts: {
  aiEnabled: boolean;
  usedLlm: boolean;
  fallbackReason?: string;
}): boolean {
  void opts.fallbackReason; // any non-LLM reason skips; kept for logging/call-site clarity
  return isLlmOnlyPersistenceEnabled() && opts.aiEnabled && !opts.usedLlm;
}

/**
 * Seed topics are hand-written, not LLM-curated: when LLM-only persistence
 * is on and a SQL backend is configured, seed cards are served from the
 * local pool file only and never archived to the database. File-only dev
 * (no SQL_HOST) and flag-off runs keep the historical seed behaviour.
 */
export function shouldPersistSeedCards(): boolean {
  return !(isLlmOnlyPersistenceEnabled() && Boolean((process.env.SQL_HOST || '').trim()));
}

/**
 * LLM-only persist gate (t_2c3857d1): when the flag is on, only cards
 * curated by an LLM provider ('local' | 'gemini') may reach the database.
 * Seed cards (no provider), pipeline decks (deckProvenance
 * 'riffle-pipeline'), and provider-less cards are held back. Flag off →
 * the input array is returned unchanged.
 */
export function filterLlmOnlyCards<T extends { metadata?: { curationProvider?: string; deckProvenance?: string } }>(cards: T[]): T[] {
  if (!isLlmOnlyPersistenceEnabled()) return cards;
  return cards.filter(
    (card) =>
      card.metadata?.deckProvenance !== 'riffle-pipeline' &&
      (card.metadata?.curationProvider === 'local' || card.metadata?.curationProvider === 'gemini'),
  );
}

// Upstream calls here have no timeout of their own; a stalled socket once froze
// the whole harvest silently (2026-11-24, Render). Bound every request instead.
const WIKI_FETCH_TIMEOUT_MS = 30_000;
export async function fetchWiki(url: string, init: RequestInit = {}): Promise<Response> {
  // Respect caller-provided signal, apply pacing/429 cooldown, and bound timeout.
  return fetchWikimedia(url, init, { timeoutMs: WIKI_FETCH_TIMEOUT_MS });
}
/**
 * Resolve the REST summary `title` (the canonical page title after redirects
 * — e.g. "Transits of Venus" for "Transit of Venus") or fall back to the
 * requested key when the API didn't echo one. docs/v2/phase_6 task 2: the
 * requested key may carry wikimarkup ("Format=2") or non-wikitable spelling
 * ("73,000-mile"), so the authoritative title always comes from the API.
 */
export function wikiCanonicalTitle(
  requestedKey: string,
  summaryTitle: string | null | undefined
): string {
  const t = (summaryTitle || '').trim();
  if (!t || t === 'None') return requestedKey;
  return t;
}

/**
 * A distinct archival image harvested from a Wikipedia article's gallery
 * (docs/mixed-media.md §3.1), paired with a fact card.
 */
export interface GalleryImage {
  url: string;
  attribution: string;
  caption: string;
  filename?: string; // bare filename (no extension) — used for keyword relevance scoring
  section?: string; // article section the image appears under (Phase 3.4 section matching)
  /** 'video' items embed as open-licensed video cards (docs/v2/phase_2 task 4). */
  kind?: 'image' | 'video';
  /** extmetadata license + dimensions — carried so seeds survive the resolver's hard gates. */
  license?: string;
  width?: number;
  height?: number;
}

// MediaWiki interface artifacts that must never be displayed as fact media.
const GALLERY_FILENAME_BLOCKLIST =
  /(ambox|disambig|edit-|crystal_clear|icon|logo|flag|map of|commons-logo|wikipedia)/i;

const PERMISSIVE_IMAGE_LICENSE = /public domain|cc0|cc by/i;

/**
 * Harvests the page's image gallery via the MediaWiki Action API
 * (`prop=images` + `prop=imageinfo&iiprop=url|mime|extmetadata`), filtering
 * out UI icons, logos, flags, and non-permissively-licensed files. Returns up
 * to `limit` distinct images, excluding the page's lead image (which belongs
 * to the topic's hook card).
 */
export async function fetchPageGallery(
  pageTitle: string,
  excludeUrl?: string,
  limit = 10
): Promise<GalleryImage[]> {
  try {
    const imagesUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(pageTitle)}` +
      `&prop=images&imlimit=${limit * 3}&format=json&formatversion=2`;
    const res = await fetchWiki(imagesUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return [];
    const data = await res.json();

    const titles: string[] = (data?.query?.pages?.[0]?.images || [])
      .map((im: { title: string }) => im.title)
      .filter(
        (t: string) =>
          /^File:/i.test(t) &&
          !GALLERY_FILENAME_BLOCKLIST.test(t) &&
          !isWikimediaUiArtifact(t)
      )
      .slice(0, limit * 3);

    if (titles.length === 0) return [];

    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles.join('|'))}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2`;
    const infoRes = await fetchWiki(infoUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!infoRes.ok) return [];
    const infoData = await infoRes.json();

    const stripTags = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

    const results: GalleryImage[] = [];
    for (const p of infoData?.query?.pages || []) {
      const ii = p.imageinfo?.[0];
      if (!ii) continue;
      if (ii.mime && !ii.mime.startsWith('image/')) continue;

      const license = ii.extmetadata?.LicenseShortName?.value || '';
      // Keep only public-domain / Creative Commons imagery (no fair use).
      if (license && !PERMISSIVE_IMAGE_LICENSE.test(license)) continue;

      const url: string | undefined = ii.thumburl || ii.url;
      if (!url || url === excludeUrl || isMediaReported(url)) continue;

      // Quality threshold (docs/riffle-v2.md §3.1): reject assets whose
      // original dimensions fall below 800x600 (unknown dims pass through —
      // the client error shield is the final legibility backstop).
      const w = Number(ii.width) || 0;
      const h = Number(ii.height) || 0;
      if (w && h && (w < 800 || h < 600)) continue;

      const artist = stripTags(ii.extmetadata?.Artist?.value || '');
      const desc = stripTags(ii.extmetadata?.ImageDescription?.value || '');

      if (
        classifyUnsafeMedia({
          url,
          title: p.title,
          description: desc,
          topicTitle: pageTitle,
        })
      ) {
        continue;
      }

      results.push({
        url,
        attribution: artist
          ? `${artist} · ${license || 'Public Domain'} · via Wikimedia Commons`
          : `Wikimedia Commons / ${license || 'Public Domain'}`,
        caption: (desc.slice(0, 140) || p.title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '')) || undefined,
        filename: p.title.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, ''),
      });

      if (results.length >= limit) break;
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Pairs each fact with a distinct gallery image (docs/mixed-media.md §3.1),
 * with sentence-level keyword relevance mapping (docs/riffle-v2.md §3.1):
 * each fact is scored against every unused gallery image by token overlap
 * between the fact text and the image's filename + caption. A match needs
 * >= 2 overlapping tokens.
 *
 * There is NO second-pass fallback (docs/v2/phase_2 task 4): facts without
 * verified media stay `text_dominant` (Text Card). The old round-robin that
 * cycled spare in-article images onto unrelated cards was removed — no
 * unrelated fallback images, no logos/flags/icons (filtered upstream by
 * GALLERY_FILENAME_BLOCKLIST).
 */
function tokenizeForMatching(text: string): Set<string> {
  return new Set(
    (text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
  );
}

/**
 * Maps in-article media (with section context) to the gallery shape used by
 * assignFactMedia (Phase 3.4). Includes open-licensed video items (Phase 2
 * task 4) alongside images. Excludes the card's lead image and reported files.
 */
export function galleryFromArticleMedia(
  items: ArticleMediaItem[],
  excludeUrl?: string,
  opts: { topicTitle?: string; sensitiveSubject?: boolean } = {}
): GalleryImage[] {
  return items
    .filter(
      (it) =>
        (it.type === 'image' || it.type === 'video') &&
        it.url &&
        it.url !== excludeUrl &&
        // media-video-policy.md R1/R3: this path bypasses gateAndScore, so the
        // full duration duty is enforced here via the canonical gate — videos
        // with an unknown OR over-cap length are dropped (BUG-2026-12-10T02-29-50Z).
        (it.type !== 'video' || isVideoDurationAllowed('video', it.durationSec)) &&
        !isMediaReported(it.url) &&
        // Same artifact filtering as fetchPageGallery: in-article Wikimedia
        // project logos / UI icons are not fact media.
        !GALLERY_FILENAME_BLOCKLIST.test(it.filename || '') &&
        !classifyUnsafeMedia({
          url: it.thumbUrl || it.url,
          title: it.filename,
          description: it.caption,
          topicTitle: opts.topicTitle,
          sensitiveSubject: opts.sensitiveSubject,
        })
    )
    .map((it) => ({
      url: it.thumbUrl || it.url,
      attribution: it.artist ? `${it.artist} · ${it.license} · via Wikipedia` : `Wikipedia · ${it.license}`,
      caption: it.caption || '',
      filename: it.filename,
      section: it.section || undefined,
      kind: it.type === 'video' ? ('video' as const) : ('image' as const),
      license: it.license,
      width: it.width,
      height: it.height,
    }));
}

/**
 * Maps in-article media into resolver candidates so the intro card competes
 * over the SAME pool (same gates, same scorer, same semantic judge) that fact
 * cards are assigned from — instead of title-keyword search over external
 * libraries, which is what made intro picks more prone to same-name, different-thing
 * assets. Anything the hard gates would reject (bad license, tiny, unsafe,
 * reported) is filtered naturally downstream, not specially here.
 *
 * `features.quality` carries a modest editorial-curation prior (0.6): these
 * files were chosen by article editors to illustrate the sections they sit
 * in, which is a stronger signal than an adapter's default. Relevance is
 * recomputed from scratch by the scorer either way.
 */
export function galleryToSeedCandidates(items: ArticleMediaItem[]): MediaCandidate[] {
  return items
    .filter(
      (it) =>
        (it.type === 'image' || it.type === 'video') &&
        it.url &&
        !isMediaReported(it.url) &&
        !GALLERY_FILENAME_BLOCKLIST.test(it.filename || '') &&
        !isWikimediaUiArtifact(it.filename || '') &&
        !isWikimediaUiArtifactUrl(it.thumbUrl || it.url)
    )
    .map((it) => ({
      source: 'wikipedia',
      tier: 4 as const,
      kind: it.type === 'video' ? ('video' as const) : ('image' as const),
      url: it.url,
      thumbnailUrl: it.thumbUrl || it.url,
      width: it.width,
      height: it.height,
      // R3: carry the parsed duration so gateAndScore's shared R1 gate can
      // enforce the cap on seed videos (it rejects unknown-duration videos).
      durationSec: it.type === 'video' ? it.durationSec : undefined,
      title: (it.filename || '').replace(/_/g, ' '),
      description: it.caption || '',
      categories: it.section ? [it.section] : undefined,
      license: it.license,
      attribution: it.artist
        ? `${it.artist} · ${it.license} · via Wikipedia`
        : `Wikipedia · ${it.license}`,
      features: { relevance: 0, quality: 0.6, visual: 0 },
      provenance: { query: 'article-gallery', rung: 0, rank: 0 },
      keys: extractMediaKeys(it.thumbUrl || it.url),
    }));
}

export interface AssignFactMediaOptions {
  /** Rendered media identifier of the preceding hook card (videoUrl | yt:<id> | imageUrl). */
  hookMediaId?: string;
  /** Fallback image (typically the topic's verified lead/hook image) used only non-adjacently. */
  leadImage?: {
    url: string;
    attribution?: string;
    caption?: string;
    tier?: RiffleFact['mediaTier'];
    source?: string;
  };
}

export function assignFactMedia(
  facts: RiffleFact[],
  gallery: GalleryImage[],
  opts: AssignFactMediaOptions = {}
): RiffleFact[] {
  const keysOf = (id?: string): Set<string> => (id ? new Set(extractMediaKeys(id)) : new Set());
  const conflictsWithPrev = (url: string, prev: Set<string>): boolean =>
    prev.size > 0 && extractMediaKeys(url).some((k) => prev.has(k));

  const used = new Set<number>();
  const useCounts = new Map<number, number>();
  let prevKeys = keysOf(opts.hookMediaId);

  const assigned = facts.map((fact) => {
    const factTokens = tokenizeForMatching(`${fact.title} ${fact.text}`);

    // 1. Section match (Phase 3.4): prefer an unused item in the section the
    //    fact is about — the strongest relevance signal for per-fact media.
    let bestIdx = -1;
    let bestScore = 0;
    gallery.forEach((img, gi) => {
      if (used.has(gi) || !img.section) return;
      if (conflictsWithPrev(img.url, prevKeys)) return;
      const sectionTokens = tokenizeForMatching(img.section);
      const overlap = [...factTokens].filter((t) => sectionTokens.has(t)).length;
      if (overlap > bestScore) {
        bestScore = overlap;
        bestIdx = gi;
      }
    });

    let pickIdx = bestIdx >= 0 && bestScore >= 2 ? bestIdx : -1;

    // 2. Keyword-relevant match against unused gallery items.
    if (pickIdx < 0) {
      let kwIdx = -1;
      let kwScore = 0;
      gallery.forEach((img, gi) => {
        if (used.has(gi)) return;
        if (conflictsWithPrev(img.url, prevKeys)) return;
        const imgTokens = tokenizeForMatching(`${img.filename || ''} ${img.caption || ''}`);
        const overlap = [...factTokens].filter((t) => imgTokens.has(t)).length;
        if (overlap > kwScore) {
          kwScore = overlap;
          kwIdx = gi;
        }
      });
      if (kwIdx >= 0 && kwScore >= 2) pickIdx = kwIdx;
    }

    // 3. Non-adjacent gallery fallback (images only): prefer unused images
    //    first (count 0), then least-used images, never repeating the
    //    immediately preceding card's media (TopicRow suppresses consecutive
    //    duplicates to text-only). Videos are never cycled.
    if (pickIdx < 0) {
      let bestCount = Infinity;
      gallery.forEach((img, gi) => {
        if (img.kind === 'video') return;
        if (conflictsWithPrev(img.url, prevKeys)) return;
        const count = useCounts.get(gi) ?? 0;
        if (count < bestCount) {
          bestCount = count;
          pickIdx = gi;
        }
      });
    }

    if (pickIdx >= 0) {
      const img = gallery[pickIdx];
      used.add(pickIdx);
      useCounts.set(pickIdx, (useCounts.get(pickIdx) ?? 0) + 1);
      prevKeys = keysOf(img.url);
      const isVideo = img.kind === 'video';
      return {
        ...fact,
        mediaUrl: img.url,
        videoUrl: isVideo ? img.url : fact.videoUrl,
        mediaType: (isVideo ? 'video' : 'image') as RiffleFact['mediaType'],
        mediaTier: 4 as const,
        mediaSource: 'Wikimedia Commons',
        mediaAttribution: img.attribution,
        mediaCaption: img.caption,
      };
    }

    // 4. Final non-adjacent fallback: reuse the topic's lead/hook image when
    //    the gallery could not supply a non-adjacent image.
    const lead = opts.leadImage;
    if (lead?.url && !isMediaReported(lead.url) && !conflictsWithPrev(lead.url, prevKeys)) {
      prevKeys = keysOf(lead.url);
      return {
        ...fact,
        mediaUrl: lead.url,
        mediaType: 'image' as const,
        mediaTier: lead.tier ?? 4,
        mediaSource: lead.source ?? 'Wikimedia Commons',
        mediaAttribution: lead.attribution,
        mediaCaption: lead.caption,
      };
    }

    // No non-adjacent media available — honest Text Card (resets adjacency run).
    prevKeys = new Set<string>();
    return { ...fact, mediaType: 'text_dominant' as const };
  });

  return applyTextOnlyFallback(assigned);
}

/**
 * Restores source-document order for LLM-ordered fact cards (docs/v2/phase_2
 * task 1). The LLM may emit facts in any order; each returned fact is
 * re-anchored to the shortlisted candidate it came from by best token
 * overlap, then the facts are sorted strictly by that candidate's
 * sourceOrder (Setup -> Turn -> Consequence). Facts that match no candidate
 * keep their relative order at the end.
 */
export function reorderFactsToSourceOrder(
  facts: RiffleFact[],
  candidates: Array<{ text: string; sourceOrder?: number }>,
  candidateIndices?: Array<number | undefined>
): RiffleFact[] {
  const used = new Set<number>();
  const orderOf = (fact: RiffleFact, factIdx: number): number | null => {
    const explicitIdx = candidateIndices?.[factIdx];
    if (
      typeof explicitIdx === 'number' &&
      Number.isInteger(explicitIdx) &&
      explicitIdx >= 0 &&
      explicitIdx < candidates.length
    ) {
      used.add(explicitIdx);
      return candidates[explicitIdx].sourceOrder ?? explicitIdx;
    }
    const tokens = new Set(
      (fact.text || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 3)
    );
    if (tokens.size === 0) return null;
    let best = -1;
    let bestScore = 0;
    candidates.forEach((c, i) => {
      if (used.has(i)) return;
      const cSet = new Set(
        (c.text || '')
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length > 3)
      );
      let score = 0;
      for (const t of tokens) if (cSet.has(t)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    // Require a majority of the fact's tokens to match — otherwise the LLM
    // paraphrased; leave it in the unanchored tail.
    if (best < 0 || bestScore < Math.min(4, Math.ceil(tokens.size * 0.5))) return null;
    used.add(best);
    return candidates[best].sourceOrder ?? best;
  };

  const anchored: Array<{ fact: RiffleFact; order: number }> = [];
  const unanchored: RiffleFact[] = [];
  facts.forEach((fact, idx) => {
    const order = orderOf(fact, idx);
    if (order == null) unanchored.push(fact);
    else anchored.push({ fact, order });
  });
  anchored.sort((a, b) => a.order - b.order);
  return [...anchored.map((a) => a.fact), ...unanchored];
}

/**
 * ADR-0020: the LLM's returned fact order is the final published order on
 * the AI-curated path. Validates each fact's `sourceCandidateIndex`
 * against the shortlist (integer, in range, unique) and drops failures,
 * preserving returned order. Kept facts get `arcStage` stamped from their
 * position in the LLM order (no reordering). Callers accept the result
 * only when at least MIN_FACTS survive, else the deterministic fallback
 * (orderFactsChronologically) takes over.
 */
export function validateLlmFacts(
  aiFacts: Array<{
    text: string;
    label: string;
    labelSource: RiffleFact['labelSource'];
    score: number;
    sourceCandidateIndex: number;
    arcStage?: unknown;
  }>,
  shortlistedCount: number,
  title: string,
  options: { hookCandidateIndex?: number } = {}
): { facts: RiffleFact[]; droppedCount: number } {
  const seen = new Set<number>();
  if (Number.isInteger(options.hookCandidateIndex)) {
    seen.add(options.hookCandidateIndex as number);
  }
  const kept = aiFacts.filter((f) => {
    const idx = f.sourceCandidateIndex;
    if (!Number.isInteger(idx) || idx < 0 || idx >= shortlistedCount || seen.has(idx)) {
      return false;
    }
    seen.add(idx);
    return true;
  });
  const facts = kept.map((f, idx) => ({
    id: generateCardId(title, 100 + idx),
    title: `${title} — Insight ${idx + 1}`,
    text: f.text,
    focusTag: f.label,
    score: f.score,
    labelSource: f.labelSource,
    arcStage:
      f.arcStage === 'background' || f.arcStage === 'event' || f.arcStage === 'outcome'
        ? f.arcStage
        : classifyArcStage(f.text, positionalStage(idx, kept.length)),
  }));
  return { facts, droppedCount: aiFacts.length - kept.length };
}

// Narrative groups + discovery categories come from the shared module
// (Phase 0 of docs/v2/v2-categories.md) so the server and the client
// (`src/services/curationSources.ts`) can't drift. Re-exported for the
// existing server-side importers.
export {
  NARRATIVE_GROUPS,
  DISCOVERY_CATEGORIES,
  NARRATIVE_GROUP_DISPLAY_LABELS,
  NARRATIVE_GROUP_META,
  SECTION_HEADER_HOOKS,
} from '../src/data/curationConfig.js';
export type { NarrativeGroup, NarrativeGroupMeta } from '../src/data/curationConfig.js';

import { NARRATIVE_GROUPS, DISCOVERY_CATEGORIES, SECTION_HEADER_HOOKS, isTitleExcludedForGroup } from '../src/data/curationConfig.js';
import type { NarrativeGroup } from '../src/data/curationConfig.js';
import {
  loadSensitivityConfig,
  isTitleSensitivityExcluded,
  type SensitivityConfig,
  type SensitivityVerdict,
} from './sensitivityFilter.js';
import {
  loadGenericTopicConfig,
  isServerGenericTopicExcluded,
  type GenericTopicConfig,
} from './genericTopicFilter.js';

import { db } from '../src/db/index.ts';
import { topics, cards } from '../src/db/schema.ts';
import { getArchiveStore, retirementProvenanceMergeSql } from './archiveStore.js';
import { dedupeActiveTopics } from './archiveDedupe.js';

/**
 * Durable dedupe after an archive sync (docs/v2/phase_7): harvesters race —
 * two of them can pass the title check before either commits. Retiring
 * same-title twins right after every ingest keeps the active set clean.
 */
function dedupeArchiveAfterSync(tag: string): void {
  dedupeActiveTopics({ by: `phase_7_${tag}` }).catch((err) =>
    console.warn(`[ContentPool] archive dedupe (${tag}) notice:`, err),
  );
}

// SECTION_HEADER_HOOKS: re-exported from the shared module
// (see imports above).

// In-memory pool of cached cards. The pool is a view over the PERMANENT
// archive (docs/v2/phase_1): it is non-evicting — topics are never deleted
// or rotated out, only soft-retired (archiveStore.retireTopic), so shared
// `/?t=<id>` links keep resolving indefinitely.
let cardPool: RiffleCard[] = [];
let isRefreshing = false;

/**
 * Merges externally-sourced cards into the pool (Content Sourcing pipeline,
 * docs/content_sourcing_prd.md §4). Dedupes by card id and normalized title
 * (same guards as the harvest path) and persists. Nothing is ever evicted —
 * the archive is permanent (docs/v2/phase_1). Returns the number of cards
 * actually added.
 */
/**
 * A card whose deck came from the pipeline's published document.
 *
 * This is a write lock, not a label. Those cards were planned, rewritten, judged
 * and validated upstream; a deterministic re-harvest of the same article would
 * trade authored cards for sentence extraction, which is a silent downgrade of
 * content that is already serving. The deck bridge (`replaceCardsInPool`) is the
 * only writer allowed to supersede one, because it replaces a deck with a newer
 * deck.
 */
export function isPipelineDeck(card: RiffleCard | undefined): boolean {
  return card?.metadata?.deckProvenance === 'riffle-pipeline';
}

export function mergeCardsIntoPool(cards: RiffleCard[]): number {
  if (cards.length === 0) return 0;
  const byId = new Set(cardPool.map((c) => c.id));
  const byTitle = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
  let added = 0;
  for (const card of cards) {
    const key = normalizeTopicKey(card.title);
    if (byId.has(card.id) || byTitle.has(key)) continue;
    cardPool.push(card);
    byId.add(card.id);
    byTitle.add(key);
    added++;
  }
  if (added > 0) {
    console.log(`[ContentPool] Merged ${added} externally-sourced card(s). Pool size: ${cardPool.length}`);
    persistPoolNow();
  }
  return added;
}

/**
 * Replace-by-title variant of {@link mergeCardsIntoPool}, for re-importing the
 * same topic from a newer source revision.
 *
 * The pipeline version-keys its card ids (`…:<revision_id>`), so a re-cut of an
 * article has a different id while keeping the same title — which
 * `mergeCardsIntoPool` reports as a duplicate and skips. Re-importing then
 * silently serves the older deck. Callers that asked to replace get the newer
 * card in the older card's slot; the id/title guards still apply across the
 * rest of the pool, so two titles that differ cannot collide here.
 */
export function replaceCardsInPool(cards: RiffleCard[]): { added: number; replaced: number } {
  let added = 0;
  let replaced = 0;
  for (const card of cards) {
    const key = normalizeTopicKey(card.title);
    const index = cardPool.findIndex(
      (existing) => existing.id === card.id || normalizeTopicKey(existing.title) === key
    );
    if (index === -1) {
      cardPool.push(card);
      added++;
      continue;
    }
    cardPool[index] = card;
    replaced++;
  }
  if (added + replaced > 0) {
    console.log(
      `[ContentPool] Imported ${added} new and replaced ${replaced} card(s). Pool size: ${cardPool.length}`
    );
    persistPoolNow();
  }
  return { added, replaced };
}

/**
 * Generates card ID using SHA-256 hash of (Wikipedia Page Title + Section Index)
 */
export function generateCardId(pageTitle: string, sectionIndex: number | string): string {
  return crypto
    .createHash('sha256')
    .update(`${pageTitle.trim()}_${sectionIndex}`)
    .digest('hex');
}


/**
 * Fallback attribution for harvested cards. The lead image is the Wikipedia
 * page's own thumbnail and its license is not verified here, so the label
 * states only what is known — never an invented archive.
 */
function getAttributionForTopic(_title: string, _group: string): string {
  return 'Via Wikipedia';
}

/**
 * Builds baseline cards from the pre-curated seed topics.
 *
 * Every seed topic runs through the full media-resolution cascade
 * (resolveMediaForCard) so the Wikimedia / NASA / YouTube channels are
 * actually queried — a seed is only rendered as a static image when no
 * channel returns a relevant match. A random 15% pacing card (matching the
 * discovery pipeline) is rendered text-dominant; no specific topic is
 * hardcoded to a media type.
 */
async function buildSeedCards(persistedSeeds?: Map<string, RiffleCard>): Promise<RiffleCard[]> {
  const categoryToGroup: Record<string, NarrativeGroup> = {
    'Ancient Engineering': 'HISTORICAL_MYSTERY',
    'Historical Enigmas': 'HISTORICAL_MYSTERY',
    'Maritime Legends': 'HISTORICAL_MYSTERY',
    'Roman Imperial Crisis': 'HISTORICAL_MYSTERY',
    'Ancient Archaeology': 'HISTORICAL_MYSTERY',
    'Atmospheric Astrophysics': 'SCIENTIFIC_PHENOMENON',
    'Experimental Virology': 'SCIENTIFIC_PHENOMENON',
    'Oceanic Anomalies': 'SCIENTIFIC_PHENOMENON',
    'Extreme Earth': 'SCIENTIFIC_PHENOMENON',
    'Cosmic Anomalies': 'SCIENTIFIC_PHENOMENON',
    'Space Archaeology': 'SCIENTIFIC_PHENOMENON',
    'Theoretical Astrophysics': 'SCIENTIFIC_PHENOMENON',
    'Notable Historical Figures': 'BIOGRAPHICAL_INTRIGUE',
    'Global Exploration': 'BIOGRAPHICAL_INTRIGUE',
    'Arctic Exploration': 'BIOGRAPHICAL_INTRIGUE',
    'Medieval Economics': 'CULTURAL_LORE',
    'Historical Economics': 'CULTURAL_LORE',
    'Renaissance Cartography': 'CULTURAL_LORE',
    'Famous Crimes & Cons': 'CRIME_AND_DECEPTION',
    'Engineering Disasters': 'DISASTERS_AND_FAILURES',
  };

  return Promise.all(
    SEED_TOPICS.map(async (topic, topicIdx) => {
      const narrativeGroup = categoryToGroup[topic.category] || 'HISTORICAL_MYSTERY';
      const card0 = topic.cards[0];
      const factCards = topic.cards.slice(1);

      const cardId = generateCardId(topic.displayName, 1);

      const facts: RiffleFact[] = factCards.map((fc, idx) => {
        const factReported = isMediaReported(fc.mediaUrl);
        return {
          id: generateCardId(topic.displayName, idx + 2),
          title: fc.title || `Fact #${idx + 1}`,
          text: sanitizeText(fc.extractText),
          focusTag: fc.focusTag || 'HISTORICAL DETAIL',
          // Seed topics carry hand-curated per-fact media (docs/mixed-media.md §3.2),
          // including the text_dominant pacing cards; strip if globally reported.
          mediaUrl: factReported ? undefined : fc.mediaUrl,
          mediaType: factReported ? 'text_dominant' : fc.mediaType,
          mediaTier: factReported ? undefined : fc.mediaTier,
          mediaSource: factReported ? undefined : fc.mediaSource,
          mediaAttribution: factReported ? undefined : fc.mediaAttribution,
          mediaCaption: factReported ? undefined : fc.mediaCaption,
        };
      });

      // Phase 1.1: no random pacing — resolve real media for every seed
      // topic. Text-only is a pure fallback (applyTextOnlyFallback at serve
      // time), never a coin flip.

      const safeLeadImage = isMediaReported(topic.leadImage) ? undefined : topic.leadImage;
      const safeCard0MediaUrl = isMediaReported(card0?.mediaUrl) ? undefined : card0?.mediaUrl;

      const existingPersisted =
        persistedSeeds?.get(cardId) || persistedSeeds?.get(normalizeTopicKey(topic.displayName));

      const resolvedMedia = existingPersisted
        ? {
            mediaUrl: existingPersisted.imageUrl,
            mediaType: existingPersisted.mediaType || 'text_dominant',
            mediaTier: existingPersisted.mediaTier,
            mediaSource: existingPersisted.mediaSource,
            videoUrl: existingPersisted.videoUrl,
            videoThumbnailUrl: existingPersisted.videoThumbnailUrl,
            youtubeVideoId: existingPersisted.youtubeVideoId,
            qid: existingPersisted.qid,
            instanceOf: existingPersisted.instanceOf,
            attribution: existingPersisted.leadAttribution,
          }
        : await resolveMediaForCard(
            topic.displayName,
            topic.category,
            false,
            safeLeadImage,
            topic.cards[0]?.extractText || topic.featuredQuote,
            { mode: 'ingest' }
          );

      const fallbackImg = safeCard0MediaUrl || safeLeadImage;
      const hasResolvedMedia = Boolean(
        resolvedMedia.mediaUrl || resolvedMedia.videoUrl || resolvedMedia.youtubeVideoId
      );

      const card: RiffleCard = {
        id: cardId,
        title: topic.displayName,
        sourceUrl: card0?.sourceUrl || `https://en.wikipedia.org/wiki/${encodeURIComponent(topic.wikipediaSlug || topic.displayName)}`,
        imageUrl: resolvedMedia.mediaUrl || (resolvedMedia.mediaType !== 'text_dominant' ? fallbackImg : undefined),
        mediaType: hasResolvedMedia || fallbackImg ? resolvedMedia.mediaType : 'text_dominant',
        mediaTier: resolvedMedia.mediaTier,
        mediaSource: resolvedMedia.mediaSource,
        videoUrl: resolvedMedia.videoUrl,
        videoThumbnailUrl: resolvedMedia.videoThumbnailUrl || (resolvedMedia.videoUrl || resolvedMedia.youtubeVideoId ? fallbackImg : undefined),
        youtubeVideoId: resolvedMedia.youtubeVideoId,
        qid: resolvedMedia.qid,
        instanceOf: resolvedMedia.instanceOf,
        hookSection: {
          title: card0?.headlineHook || topic.displayName,
          rawText: boundHookText(sanitizeText(card0?.extractText || topic.featuredQuote)),
        },
        metadata: {
          curationType: 'automatic',
          slotIndex: topicIdx + 1,
          narrativeGroup,
          parentCategory: DISCOVERY_CATEGORIES[narrativeGroup]?.includes(topic.category)
            ? topic.category
            : narrativeGroup,
        },
        facts,
        leadAttribution: resolvedMedia.attribution || topic.leadAttribution || getAttributionForTopic(topic.displayName, narrativeGroup),
        focusTag: card0?.focusTag || narrativeGroup.replace('_', ' '),
        citationsCount: card0?.citationsCount || 42,
        globalDailyReaders: card0?.globalDailyReaders || 85000,
        addedAt: '2026-01-01T00:00:00.000Z',
        qualityVersion: CURRENT_QUALITY_VERSION,
      };

      // Standardized 5–10 fact structure + declared total (docs/riffle-improvements.md §3)
      const std = standardizeFacts(card);
      return { ...std, qualityVersion: CURRENT_QUALITY_VERSION };
    })
  );
}

/**
 * Parses article sections and extracts the best matching hook section
 */
/**
 * Related-topics graph (docs/riffle-improvements.md §3): the most
 * frequently linked articles in the page body.
 *
 * The parse `prop=links` endpoint is dominated by reference redlinks (source
 * names that have no article), so instead we fetch the page wikitext, strip
 * `<ref>` and `{{template}}` blocks, and count the remaining `[[...]]` body
 * links. The top-N by frequency are the genuinely related articles.
 *
 * Returns [] on any failure — related topics are a nice-to-have and must
 * never fail the harvest.
 */
async function fetchRelatedTopics(pageTitle: string, canonicalTitle: string): Promise<string[]> {
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=wikitext&format=json&origin=*`;
    const res = await fetchWiki(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return [];
    const data = await res.json();
    let wikitext: string = data?.parse?.wikitext?.['*'] || '';
    if (!wikitext) return [];

    // Strip reference markup and template/navbox expansions — their links are
    // sources & boilerplate, not related content.
    wikitext = wikitext.replace(/<ref\b[^>]*\/>/g, '').replace(/<ref\b[\s\S]*?<\/ref>/g, '').replace(/\{\{[\s\S]*?\}\}/g, '');

    const canonical = canonicalTitle.toLowerCase();
    const counts = new Map<string, { title: string; count: number }>();
    const linkRe = /\[\[([^\]|#]+)(?:\|[^\]]+)?\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = linkRe.exec(wikitext)) !== null) {
      const title = m[1].trim();
      // Skip namespace-prefixed links (File:, Category:, Template:, …) and
      // self-links. Only a specific prefix list, so legitimate "Title:
      // Subtitle" articles are kept.
      if (!title || title.toLowerCase() === canonical) continue;
      if (/^(file|image|category|template|help|wikipedia|portal|wikiuser|wikinews|wiktionary|wikisource|wikibooks|wikidata|wikivoyage|media|user|property|schema|draft):/i.test(title)) continue;
      const key = title.toLowerCase();
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { title, count: 1 });
    }

    return [...counts.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((e) => e.title);
  } catch {
    return [];
  }
}

interface BatchTopicMetadata {
  title: string;
  lengthBytes?: number;
  langLinksCount?: number;
  recentPageviews?: number;
  isFeatured?: boolean;
  isGood?: boolean;
  /** Lowercased category names (Phase 2 eligibility + dispute detection). */
  categories?: string[];
  /**
   * True when `categories` is the article's COMPLETE category set (V1 gap
   * F-03). The old `cllimit=20` truncated biographies — `Category:Living
   * people` sorts after the first 20, so the living-person gate never fired.
   */
  categoriesComplete?: boolean;
  /** Direct `Category:Living people` membership confirmation (gap F-03). */
  livingPersonConfirmed?: boolean;
}

export async function fetchBatchTopicMetadata(titles: string[]): Promise<Map<string, BatchTopicMetadata>> {
  const out = new Map<string, BatchTopicMetadata>();
  if (titles.length === 0) return out;
  try {
    const chunk = titles.slice(0, 20);
    const url =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(chunk.join('|'))}` +
      `&prop=info|langlinks|pageviews&lllimit=max&pvipdays=7&format=json&formatversion=2`;
    const res = await fetchWiki(url, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
    if (!res.ok) return out;
    const data = await res.json();
    // Categories come from their own paginated call so the set is COMPLETE
    // (V1 gap F-03) — `prop=categories` in the call above capped at one page.
    const catMap = await fetchCompleteCategories(chunk);
    for (const p of data?.query?.pages || []) {
      if (!p?.title || p.missing) continue;
      const pvObj = p.pageviews || {};
      const recentPageviews = Object.values(pvObj).reduce<number>(
        (sum, v) => sum + (typeof v === 'number' ? v : 0),
        0
      );
      const cats = catMap.get(p.title) || [];
      out.set(p.title, {
        title: p.title,
        lengthBytes: typeof p.length === 'number' ? p.length : undefined,
        langLinksCount: Array.isArray(p.langlinks) ? p.langlinks.length : 0,
        recentPageviews,
        isFeatured: cats.some((c) => c.includes('featured articles')),
        isGood: cats.some((c) => c.includes('good articles')),
        categories: cats,
        categoriesComplete: catMap.has(p.title),
        livingPersonConfirmed: cats.some((c) => /category:living people/i.test(c)),
      });
    }
  } catch {
    // Metadata pre-scoring is best-effort
  }
  return out;
}

export async function fetchArticleHtml(pageTitle: string): Promise<{ html: string; sectionTitles: string[] }> {
  let html = '';
  let sectionTitles: string[] = [];

  try {
    const restRes = await fetchWiki(
      `https://en.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(pageTitle)}`,
      { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT, Accept: 'text/html' } }
    );
    if (restRes.ok) {
      html = await restRes.text();
      for (const m of html.matchAll(/<h[2-4]\b[^>]*>([\s\S]*?)<\/h[2-4]>/gi)) {
        const s = sanitizeText(m[1]);
        if (s) sectionTitles.push(s);
      }
    }
  } catch {
    // Fall back to Action API below
  }

  if (!html) {
    try {
      const parseUrl =
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}` +
        `&redirects=1&prop=sections|text&format=json&origin=*`;
      const parseRes = await fetchWiki(parseUrl, { headers: { 'User-Agent': WIKIMEDIA_USER_AGENT } });
      if (parseRes.ok) {
        const data = await parseRes.json();
        html = data?.parse?.text?.['*'] || '';
        sectionTitles = (data?.parse?.sections || [])
          .map((s: { line?: string }) => sanitizeText(s.line || ''))
          .filter(Boolean);
      }
    } catch {
      // Fall back to summary-only
    }
  }

  return { html, sectionTitles };
}

export interface FetchWikipediaCardOptions {
  /**
   * Skip the fire-and-forget `insertChapters` write inside `fetchWikipediaCard`
   * so callers that upsert the parent `topics` row afterwards (e.g.
   * `scripts/backfillArchive.ts`) avoid a foreign-key race.
   */
  deferChapterStore?: boolean;
  /**
   * Receives the post-deck chapters built from the HTML already fetched during
   * card extraction, avoiding a duplicate `fetchArticleHtml` request.
   */
  onChaptersBuilt?: (chapters: BuiltChapter[]) => void;
  /** Optional LLM adapter seam for testing curation without external API calls. */
  aiAdapter?: AiGenerateAdapter;
  /** Optional LLM adapter seam for testing the post-curation evaluation gate. */
  evalAdapter?: AiGenerateAdapter;
}

// In-memory TTL cache for successful harvests: the same title is re-fetched
// across pool refresh, upgrades, and pre-narrated passes, and Wikipedia
// content changes slowly relative to harvest cadence. Successes only;
// callers with side-effect options (chapter store / custom adapters) bypass.
const wikiCardCache = new Map<string, { at: number; card: RiffleCard }>();
function wikiCardCacheTtlMs(): number {
  // Tests re-stub upstream fetches per case under the same title; caching
  // would serve a stale fixture. Production has no NODE_TEST_CONTEXT.
  if (process.env.NODE_TEST_CONTEXT) return 0;
  const raw = Number(process.env.WIKI_CARD_CACHE_TTL_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : 6 * 60 * 60 * 1000;
}
export function __clearWikiCardCacheForTesting(): void {
  wikiCardCache.clear();
}

export async function fetchWikipediaCard(
  pageTitle: string,
  narrativeGroup: NarrativeGroup,
  parentCategory: string,
  precomputedMeta?: BatchTopicMetadata,
  options: FetchWikipediaCardOptions = {}
): Promise<RiffleCard | null> {
  const cacheable =
    wikiCardCacheTtlMs() > 0 && !options.deferChapterStore && !options.onChaptersBuilt && !options.aiAdapter && !options.evalAdapter;
  if (cacheable) {
    const hit = wikiCardCache.get(pageTitle);
    if (hit && Date.now() - hit.at < wikiCardCacheTtlMs()) return hit.card;
  }
  try {
    // 1. Fetch Summary for image & base extract.
    // The summary endpoint resolves REDIRECTS: when `pageTitle` is a redirect
    // (e.g. "Transits of Venus" → "Transit of Venus") the summary's `title`
    // carries the canonical target, and the REST /page/html endpoint — used
    // next for full-article extraction — DOES follow redirects (it returns
    // the target article's HTML, HTTP 200, verified 2026-07). The
    // "73,000-mile"-class failure was a separate Article-HTML-blob delivery
    // anomaly, not a redirect issue; fetchArticleHtml falls back to the
    // Mobile HTML bundle on partial delivery, so redirect titles are safe.
    // Canonicalising from the summary title keeps display title, Action API
    // lookups, and the card ID honest.
    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle)}`;
    const summaryRes = await fetchWiki(summaryUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });
    if (!summaryRes.ok) return null;
    const summaryData = await summaryRes.json();

    // The REST summary's `title` is the page title AFTER redirects — the
    // authoritative source for everything downstream (display title, Action
    // API lookups, card ID). When it matches the requested key there was no
    // redirect and the canonical title equals it.
    const canonicalTitle = wikiCanonicalTitle(pageTitle, summaryData.title);
    const displayTitle = canonicalTitle;
    const rawSummaryText = summaryData.extract || '';
    if (rawSummaryText.length < 110 || /is a stub\b|may refer to:\b/i.test(rawSummaryText)) {
      return null;
    }

    // Disallow living contemporary pop celebrities and fictional/pop-culture subjects
    if (
      isDisallowedContemporaryTopic(rawSummaryText) ||
      isDisallowedContemporaryTopic(canonicalTitle) ||
      isFictionalOrPopCultureTopic({ title: canonicalTitle, text: rawSummaryText })
    ) {
      return null;
    }

    // Batched article metadata (quality scoring + Phase 2 eligibility categories).
    const meta =
      (precomputedMeta?.title === canonicalTitle ? precomputedMeta : undefined) ||
      (await fetchBatchTopicMetadata([canonicalTitle])).get(canonicalTitle);

    // Phase 2 + V1 gap F-03 hard eligibility gate: zero violence/atrocity/
    // death, zero living-person biographies, minimum depth. Categories are the
    // COMPLETE set (paginated), membership in `Category:Living people` is
    // probed directly, and person-shaped titles get Wikidata P569/P570 — a
    // biography whose vitality cannot be verified fails closed.
    const eligibility = await assessTopicSafety({
      title: canonicalTitle,
      text: rawSummaryText,
      categories: meta?.categories,
      categoriesComplete: meta?.categoriesComplete,
      livingPersonConfirmed: meta?.livingPersonConfirmed,
      lengthBytes: meta?.lengthBytes,
    });
    if (!eligibility.ok) {
      console.log(`[Eligibility] Rejected "${canonicalTitle}": ${eligibility.reasons.join(', ')}`);
      return null;
    }

    const imageUrl = summaryData.thumbnail?.source || summaryData.originalimage?.source;
    const sourceUrl =
      summaryData.content_urls?.desktop?.page ||
      `https://en.wikipedia.org/wiki/${encodeURIComponent(canonicalTitle)}`;

    // 2. Fetch full article HTML (structure-aware extraction, Decision 2)
    const { html, sectionTitles } = await fetchArticleHtml(canonicalTitle);

    const topicQuality = scoreTopicQuality({
      title: canonicalTitle,
      extract: rawSummaryText,
      isFeatured: meta?.isFeatured,
      isGood: meta?.isGood,
      lengthBytes: meta?.lengthBytes,
      langLinksCount: meta?.langLinksCount,
      recentPageviews: meta?.recentPageviews,
      sectionTitles,
    });
    if (!topicQuality.passed) {
      return null;
    }

    const summarySentences = splitProtectedSentences(rawSummaryText, canonicalTitle)
      .map((s: string) => sanitizeText(s))
      .filter((s: string) => s.length > 30 && !/cite error|is a stub/i.test(s));

    // Card 0 hook snippet takes up to ~45 words / 260 chars at strict sentence boundaries
    const hookSnippet = boundHookText(
      summarySentences.length > 0 ? summarySentences.join(' ') : rawSummaryText,
      45,
      260,
      canonicalTitle
    );

    const hookSectionTitle =
      sectionTitles.find((t) =>
        SECTION_HEADER_HOOKS.some((hook) => t.toLowerCase().includes(hook))
      ) || canonicalTitle;

    // 3. Extract paragraph candidates from article HTML + lead summary
    const isCuratedArticle = Boolean(meta?.isFeatured || meta?.isGood);
    const htmlCandidates: CandidateExtraction[] = html
      ? extractParagraphsFromMediaWikiHtml(
          html,
          canonicalTitle,
          isCuratedArticle ? 'featured' : 'wikipedia_html'
        )
      : [];
    const summaryCandidates: CandidateExtraction[] = extractCandidatesFromText(
      rawSummaryText,
      canonicalTitle,
      'Lead',
      isCuratedArticle ? 'featured' : 'wikipedia_summary',
      // Lead precedes every body section in the source document.
      -1000
    );

    // 4. Shared deterministic gate + surprise scoring + MMR selection
    const pipeline = runDeterministicPipeline([...htmlCandidates, ...summaryCandidates], {
      articleTitle: canonicalTitle,
      leadSummary: hookSnippet,
      maxFacts: 8,
    });

    if (Object.keys(pipeline.rejectCounts).length > 0) {
      console.log(`[Pipeline] "${canonicalTitle}" gated=${pipeline.gatedCount} rejects=${JSON.stringify(pipeline.rejectCounts)}`);
    }

    // 5. Optional primary LLM curation at harvest (Decision 8), with strict grounding & fallback
    let finalFacts: RiffleFact[] = [];
    let finalHookText = hookSnippet;
    let usedLlmForCard = false;
    let curationProvider: 'local' | 'gemini' | 'deterministic' = 'deterministic';
    let curationFallbackReason: string | undefined;
    let usedLlmHook = false;
    const skipOnAiFailure = isLlmOnlyPersistenceEnabled();
    const aiEnabled = isAiCurationEnabled() || Boolean(options.aiAdapter);
    if (aiEnabled && pipeline.shortlisted.length >= MIN_FACTS) {
      const aiResult = await curateArticleWithAi(
        {
          articleTitle: canonicalTitle,
          leadSummary: hookSnippet,
          candidates: pipeline.shortlisted,
        },
        options.aiAdapter ? { adapter: options.aiAdapter, forceEnable: true, maxRpm: 300 } : undefined
      );
      if (aiResult.skippedByLlm) {
        console.log(`[AiCurator] Skipped "${canonicalTitle}": ${aiResult.skipReason}`);
        return null;
      }
      if (aiResult.rejectedByGrounding.length > 0) {
        console.log(
          `[AiCurator] "${canonicalTitle}" discarded ${aiResult.rejectedByGrounding.length} ungrounded fact(s).`
        );
      }
      if (aiResult.usedLlm && aiResult.facts.length >= MIN_FACTS) {
        // ADR-0020 / ADR-0022: LLM-returned order is final. Validate anchors
        // (including curated hook uniqueness) before accepting; dropping below
        // MIN_FACTS falls through to the deterministic fallback below.
        const validated = validateLlmFacts(
          aiResult.facts,
          pipeline.shortlisted.length,
          canonicalTitle,
          { hookCandidateIndex: aiResult.hookCandidateIndex }
        );
        if (validated.droppedCount > 0) {
          console.log(`[AiCurator] "${canonicalTitle}" dropped ${validated.droppedCount} fact(s) with invalid sourceCandidateIndex anchor(s).`);
        }
        if (validated.facts.length >= MIN_FACTS) {
          usedLlmForCard = true;
          if (aiResult.hookText) {
            usedLlmHook = true;
            finalHookText = boundHookText(aiResult.hookText, 45, 260, canonicalTitle);
          }
          curationProvider = getLocalLlmBaseUrl() ? 'local' : 'gemini';
          console.log(`[AiCurator] "${canonicalTitle}" curated ${validated.facts.length} facts via LLM (${curationProvider}).`);
          finalFacts = validated.facts;
        } else {
          curationFallbackReason = `anchor_validation_failed:${validated.facts.length}`;
          console.log(
            `[AiCurator] "${canonicalTitle}" deterministic fallback: ${validated.facts.length} fact(s) survived anchor validation (< MIN_FACTS=${MIN_FACTS})`
          );
        }
      } else {
        // Every non-skip failure path in curateArticleWithAi returns
        // usedLlm=false with a fallbackReason; without this line the deck
        // silently degrades to deterministic selection and the cause is
        // undiagnosable from logs.
        curationFallbackReason =
          aiResult.fallbackReason ?? (aiResult.usedLlm ? 'too_few_grounded_facts' : 'usedLlm=false');
        console.log(
          `[AiCurator] "${canonicalTitle}" deterministic fallback: ${curationFallbackReason}`
        );
      }
    } else if (pipeline.shortlisted.length < MIN_FACTS) {
      curationFallbackReason = `shortlist_too_small:${pipeline.shortlisted.length}`;
      console.log(
        `[AiCurator] "${canonicalTitle}" AI not attempted: shortlisted=${pipeline.shortlisted.length} < MIN_FACTS=${MIN_FACTS}`
      );
    } else {
      curationFallbackReason = 'ai_curation_disabled';
      console.log(
        `[AiCurator] "${canonicalTitle}" AI disabled: ENABLE_AI_SNIPPET_CURATION=${process.env.ENABLE_AI_SNIPPET_CURATION ?? '<unset>'}, GEMINI_API_KEY=${process.env.GEMINI_API_KEY ? 'set' : '<unset>'}, AI_CURATION_LOCAL_URL=${process.env.AI_CURATION_LOCAL_URL ? 'set' : '<unset>'}`
      );
    }

    // LLM-only gate: any non-LLM outcome (validation/anchor failure,
    // llm_error/cooldown/unavailable, too-few grounded facts, shortlist
    // below MIN_FACTS) skips the card instead of persisting a deterministic
    // fallback. Applies only when the flag is on and AI curation is enabled.
    if (
      skipOnAiFailure &&
      aiEnabled &&
      !usedLlmForCard
    ) {
      console.log(
        `[AiCurator] Skipping "${canonicalTitle}" (AI_CURATION_SKIP_ON_FAILURE=true, reason=${curationFallbackReason ?? 'unknown'})`
      );
      return null;
    }

    if (finalFacts.length < MIN_FACTS) {
      // Deterministic fallback only: pipeline.selected is already in strict
      // source order (Setup -> Turn -> Consequence) — docs/v2/phase_2 —
      // then orderFactsChronologically enforces arc + forward chronological
      // flow. The LLM path (ADR-0020) is never re-sorted here.
      finalFacts = orderFactsChronologically(
        pipeline.selected.map((item, idx) => ({
          id: generateCardId(canonicalTitle, 200 + idx),
          title: `${canonicalTitle} — Insight ${idx + 1}`,
          text: item.text,
          focusTag: item.label,
          score: item.score,
          labelSource: item.labelSource,
        }))
      );
    }

    // Hard 5-fact floor: never pad with weak sentences
    if (finalFacts.length < MIN_FACTS) return null;

    // Fetch expanded article-embedded media first so both the hook resolver and
    // per-fact media assignment share a larger pool of distinct assets.
    const sensitiveSubject = Boolean(eligibility.contentNote);
    const articleMedia = await fetchArticleMedia(canonicalTitle, { limit: 24 });
    const gallery = galleryFromArticleMedia(articleMedia, imageUrl, {
      topicTitle: canonicalTitle,
      sensitiveSubject,
    });

    const relatedTopicsPromise = fetchRelatedTopics(canonicalTitle, canonicalTitle);
    const cardId = generateCardId(canonicalTitle, 1);

    // Phase 1.1 / e10.1 hook media parity: resolve real media for every
    // topic through the SAME scored pool every other card uses — the raw
    // lead image is never stamped onto the hook as an unscored fallback.
    // Intro/fact media parity: the article's own embedded media compete in
    // the resolver's single scored pool rather than the intro being picked
    // by title search alone (or falling back to the unverified lead image).
    const resolvedMedia = await resolveMediaForCard(
      canonicalTitle,
      parentCategory,
      false,
      undefined,
      rawSummaryText,
      { mode: 'ingest', sensitiveSubject, seedCandidates: galleryToSeedCandidates(articleMedia) }
    );

    // Assign per-fact archival media (section/keyword match first, then
    // non-adjacent gallery cycling, then non-adjacent verified hook image
    // fallback) using the exact resolved hook identity so fact 0 never repeats
    // the hook card.
    const hookMediaId =
      resolvedMedia.videoUrl ||
      (resolvedMedia.youtubeVideoId ? `yt:${resolvedMedia.youtubeVideoId}` : '') ||
      resolvedMedia.mediaUrl ||
      '';
    const factsWithMedia = assignFactMedia(finalFacts, gallery, {
      hookMediaId: hookMediaId || undefined,
      leadImage:
        resolvedMedia.mediaType === 'image' && resolvedMedia.mediaUrl
          ? {
              url: resolvedMedia.mediaUrl,
              attribution: resolvedMedia.attribution,
              tier: resolvedMedia.mediaTier,
              source: resolvedMedia.mediaSource,
            }
          : undefined,
    });

    const card: RiffleCard = {
      id: cardId,
      title: displayTitle,
      sourceUrl,
      imageUrl: resolvedMedia.mediaUrl,
      mediaType: resolvedMedia.mediaType,
      mediaTier: resolvedMedia.mediaTier,
      mediaSource: resolvedMedia.mediaSource,
      qid: resolvedMedia.qid,
      instanceOf: resolvedMedia.instanceOf,
      videoUrl: resolvedMedia.videoUrl,
      videoThumbnailUrl: resolvedMedia.videoThumbnailUrl,
      youtubeVideoId: resolvedMedia.youtubeVideoId,
      hookSection: {
        title:
          hookSectionTitle !== canonicalTitle
            ? `${canonicalTitle}: ${hookSectionTitle}`
            : canonicalTitle,
        rawText: finalHookText,
      },
      metadata: {
        curationType: 'automatic',
        slotIndex: 0,
        narrativeGroup,
        parentCategory,
        curationProvider,
        usedLlm: usedLlmForCard,
        ...(curationFallbackReason && !usedLlmForCard ? { curationFallbackReason } : {}),
        disputeLabel: detectDisputeLabel(displayTitle, rawSummaryText, meta?.categories) ?? undefined,
        contentNote: eligibility.contentNote ?? undefined,
        // V1 gap F-03: the archive row keeps the signals the safety gate ran
        // with, so the serving index can re-check a topic without re-fetching
        // Wikipedia and can refuse a person topic whose vitality is unknown.
        categories: eligibility.signals.categories,
        safetyVerified: eligibility.signals.categoriesComplete || eligibility.signals.vitalityVerified,
        safetySignalsVersion: SAFETY_SIGNALS_VERSION,
        birthYear: eligibility.signals.birthYear,
        deathYear: eligibility.signals.deathYear,
        personEntity: eligibility.signals.personEntity,
        vitalityVerified: eligibility.signals.vitalityVerified,
      },
      facts: factsWithMedia,
      takeaways: buildTakeaways(finalHookText, factsWithMedia),
      estimatedReadSeconds: estimateReadSeconds(finalHookText, factsWithMedia),
      leadAttribution:
        resolvedMedia.attribution || getAttributionForTopic(canonicalTitle, narrativeGroup),
      focusTag: narrativeGroup.replace('_', ' '),
      citationsCount: Math.floor(Math.random() * 45) + 15,
      globalDailyReaders: Math.floor(Math.random() * 60000) + 10000,
      addedAt: new Date().toISOString(),
      relatedTopics: await relatedTopicsPromise,
      contentNote: eligibility.contentNote ?? undefined,
      disputeLabel: detectDisputeLabel(displayTitle, rawSummaryText, meta?.categories) ?? undefined,
      qualityVersion: CURRENT_QUALITY_VERSION,
      topicQualityScore: topicQuality.score,
    };

    // Validated LLM decks (ADR-0022) already passed verbatim, hook-overlap,
    // 3-act completeness, local context, and MAX_FACTS checks atomically;
    // keep them intact without splitting or trimming.
    const standardized = standardizeFacts(card, { keepAuthoredCards: usedLlmForCard });
    if (standardized.facts.length < MIN_FACTS) return null;

    const finishedCard: RiffleCard = {
      ...standardized,
      contentNote: eligibility.contentNote ?? undefined,
      qualityVersion: CURRENT_QUALITY_VERSION,
      topicQualityScore: topicQuality.score,
      takeaways: buildTakeaways(finalHookText, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(finalHookText, standardized.facts),
    };

    // Mandatory save gate: whenever AI curation is enabled (or an eval adapter
    // is passed), every topic must pass Rule 1 (hook), Rule 2 (3-act narrative
    // arc), and Rule 3 (local context continuity) before chapters or the card
    // may be saved.
    if (aiEnabled || options.evalAdapter) {
      const evalInput = {
        articleTitle: canonicalTitle,
        hookText: finishedCard.hookSection.rawText,
        facts: finishedCard.facts,
        hookMeta: usedLlmHook
          ? undefined
          : { sectionTitle: 'Lead', sourceKind: 'wikipedia_summary' },
      };
      const topicEval = (usedLlmForCard && isAiCurationEnabled()) || options.evalAdapter
        ? await evaluateCuratedTopicWithAi(evalInput, {
            adapter: options.evalAdapter,
            failClosed: true,
          })
        : evaluateCuratedTopic(evalInput);
      if (!topicEval.passed) {
        console.log(
          `[AiCurator] Evaluation rejected "${canonicalTitle}" (by=${topicEval.evaluatedBy}, reason=${topicEval.fallbackReason ?? 'unknown'}): ${topicEval.violations.join('; ')}`
        );
        return null;
      }
    }

    // v2 Single Pipeline: Python `riffle-pipeline` is the only deck builder.
    // The TypeScript app consumes published pipeline decks render-only.

    // Dive-deeper chapters (docs/v2/phase_2 task 2): package the remaining vetted
    // article sections into ordered chapters. Idempotent upsert — fire and
    // forget so a slow DB never blocks the ingest path.
    if (htmlCandidates.length > 0) {
      const built = buildArticleChapters(htmlCandidates, deckTextsFromFacts(finishedCard.facts), {
        articleTitle: canonicalTitle,
      });
      if (built.length > 0) {
        options.onChaptersBuilt?.(built);
        if (!options.deferChapterStore) {
          getArchiveStore()
            .insertChapters(
              built.map((ch) => ({
                topicId: cardId,
                chapterIndex: ch.chapterIndex,
                sectionTitle: ch.sectionTitle,
                passages: ch.passages,
                mediaUrl: null,
                mediaType: null,
                mediaAttribution: null,
              }))
            )
            .catch((err) => console.warn(`[Chapters] store failed for "${canonicalTitle}" (deck is safe; chapters are best-effort):`, err?.message || err));
        }
      }
    }

    if (cacheable) {
      if (wikiCardCache.size >= 500) wikiCardCache.clear();
      wikiCardCache.set(pageTitle, { at: Date.now(), card: finishedCard });
    }
    return finishedCard;
  } catch {
    return null;
  }
}

function isValidCard(c: RiffleCard): boolean {
  if ((c.metadata?.sourceName as string) === 'loc' || c.id.startsWith('loc-') || c.mediaSource === 'Library of Congress') return false;
  const raw = c.hookSection.rawText.toLowerCase();
  const title = (c.hookSection.title || '').toLowerCase();
  if (/references|see also|external links|sources|notes/i.test(title)) return false;
  if (raw.includes('is a stub') || raw.includes('missing information') || raw.includes('skin-vector')) return false;
  if (c.hookSection.rawText.length < 50) return false;
  return true;
}

const GENERIC_TITLES = /^(career|characteristics|history|early history|overview|description|background|biography|early life|personal life|works|reception|legacy|etymology|origin|origins|summary|details|general|life|formation|features|classification|taxonomy|behavior|structure|distribution|development|folklore, legends, and mythology|folklore|legends|mythology)$/i;

export function cleanCard(c: RiffleCard): RiffleCard | null {
  const { card: unReported } = stripReportedMediaFromCard(c);

  // A pipeline deck's slides were authored, validated and repaired by the pipeline; the filters
  // below are for sentence extraction from article text. Run over a curated deck they drop most
  // of it (the shipped Chernobyl deck loaded as 10 of its 30 slides) while the file on disk still
  // said 30 — so every restart quietly un-curated a topic that is serving. Media and text
  // sanitizing still apply; only the *dropping* is skipped.
  const curated = isPipelineDeck(unReported);

  // V1 audit (Decision 3): the verbatim single-card bypass is retired. Old
  // single-slide verbatim entries now run the standard pipeline and are
  // rejected by the 5-fact floor (cleanCard returns null) instead of
  // surviving pool cleanup on their sourceOrigin flag.
  let hookTitle = sanitizeText(unReported.hookSection.title);
  if (!hookTitle || GENERIC_TITLES.test(hookTitle.trim()) || hookTitle.length < 5) {
    hookTitle = unReported.title;
  }

  const hasHookMedia = Boolean(
    unReported.imageUrl || unReported.videoUrl || unReported.youtubeVideoId
  );
  const mediaType =
    unReported.mediaType ||
    (unReported.videoUrl || unReported.youtubeVideoId
      ? 'video'
      : hasHookMedia
        ? 'image'
        : 'text_dominant');
  const mediaTier = unReported.mediaTier || (unReported.videoUrl ? 1 : hasHookMedia ? 4 : undefined);
  const mediaSource = unReported.mediaSource || (hasHookMedia ? 'Wikimedia Commons Archive' : undefined);
  const videoUrl = unReported.videoUrl;
  const videoThumbnailUrl = unReported.videoThumbnailUrl;

  const hookText = boundHookText(sanitizeText(unReported.hookSection.rawText), 45, 260, unReported.title);
  const seenFactFingerprints = new Set<string>();
  const keptFactTexts: string[] = [];

  // Rendered media identity (mirrors TopicRow's getMediaKey: direct video
  // wins, then YouTube id, then the image URL).
  const mediaId = (mediaUrl?: string, videoUrl?: string, ytId?: string): string =>
    videoUrl || (ytId ? `yt:${ytId}` : '') || mediaUrl || '';

  // Consecutive-repeat dedupe (docs/mixed-media.md §3.3): only an asset shown
  // by the IMMEDIATELY PRECEDING rendered card is demoted — TopicRow suppresses
  // exactly that case at render time, so demoting anything more just trades an
  // image card for a text-only one. Reusing an article's image on a
  // non-adjacent card is allowed and preferred: every card should carry an
  // image, and text-only is the last resort for cards with no usable media.
  // (The first fact follows the narrative hook in the rendered deck.)
  let prevKeptMediaKeys = new Set(
    extractMediaKeys(
      mediaId(
        unReported.imageUrl || unReported.videoThumbnailUrl,
        unReported.videoUrl,
        unReported.youtubeVideoId
      )
    )
  );

  const cleanedFacts = (unReported.facts || [])
    .map((f) => {
      // Per-fact media passes through; a fact whose asset repeats the
      // immediately preceding rendered card's asset (normalized across
      // Wikimedia thumb/original variants) or is globally reported degrades
      // to a text-dominant pacing card.
      const factId = mediaId(f.mediaUrl, f.videoUrl, f.youtubeVideoId);
      const factMediaKeys = new Set(extractMediaKeys(factId));
      const isConsecutiveDup =
        factId !== '' && Array.from(factMediaKeys).some((k) => prevKeptMediaKeys.has(k));
      const mediaUrl = f.mediaUrl && !isConsecutiveDup && !isMediaReported(f.mediaUrl) ? f.mediaUrl : undefined;
      // Track what this card actually renders: a demoted / media-less card
      // renders text-only, which resets the adjacency run (the next card may
      // repeat the earlier asset — it is no longer adjacent to its source).
      const keptId = mediaId(
        mediaUrl,
        f.videoUrl,
        f.youtubeVideoId
      );
      prevKeptMediaKeys = new Set(extractMediaKeys(keptId));
      return {
        ...f,
        title: sanitizeText(f.title),
        text: sanitizeText(f.text),
        mediaUrl,
        mediaType: mediaUrl ? (f.mediaType ?? 'image') : f.mediaType === 'video' ? 'video' : 'text_dominant',
      };
    })
    .filter((f) => curated || (f.text.length > 30 && !/cite error|is a stub|missing information|^\^|doi:\s*10\./i.test(f.text)))
    .filter((f) => {
      if (curated) return true;
      // No repetition within a topic: drop facts that restate the hook or an
      // already-kept fact (robust phrase/similarity match, not just substring).
      if (hasOverviewOverlap(f.text, hookText, c.title)) return false;

      const fingerprint = normalizeContentFingerprint(f.text).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) return false;

      if (keptFactTexts.some((kept) => hasOverviewOverlap(f.text, kept, c.title))) return false;

      seenFactFingerprints.add(fingerprint);
      keptFactTexts.push(f.text);
      return true;
    });

  // Recover valid narrative sentences from legacy takeaways when a card's
  // facts list was left sparse/empty (e.g. older APOD harvests where facts were
  // dropped against an unbounded hook), skipping reference/archive artifacts.
  if (cleanedFacts.length < MIN_FACTS && Array.isArray(c.takeaways) && c.takeaways.length > 0) {
    let recoveredIdx = 0;
    for (const rawTakeaway of c.takeaways) {
      if (cleanedFacts.length >= MIN_FACTS) break;
      const cleanT = sanitizeText(rawTakeaway);
      if (
        cleanT.length < 35 ||
        /\barchived\b|wayback machine|\^\s*[A-Z]|doi:\s*10\.|isbn\b|cite error|is a stub|missing information/i.test(cleanT)
      ) {
        continue;
      }
      const remainder = extractHookRemainder(cleanT, hookText);
      const candidate = remainder ?? cleanT;
      if (!remainder && hasOverviewOverlap(candidate, hookText, c.title)) continue;

      const opener = resolveOpenerConservatively(candidate);
      if (!opener.resolved) continue;
      const gate = evaluateStructuralGate(opener.resolved, c.title);
      if (!gate.passed) continue;
      const resolved = gate.text;
      if (hasOverviewOverlap(resolved, hookText, c.title)) continue;

      const fingerprint = normalizeContentFingerprint(resolved).slice(0, 80);
      if (!fingerprint || seenFactFingerprints.has(fingerprint)) continue;
      if (cleanedFacts.some((f) => hasOverviewOverlap(resolved, f.text, c.title))) continue;

      const labelInfo = assignContentLabel(resolved, c.hookSection?.title);
      seenFactFingerprints.add(fingerprint);
      recoveredIdx += 1;
      cleanedFacts.push({
        id: `${c.id}_fact_recovered_${recoveredIdx}`,
        title: `${c.title} — Insight ${cleanedFacts.length + 1}`,
        text: resolved,
        focusTag: labelInfo.label,
        labelSource: labelInfo.labelSource,
        mediaUrl: undefined,
        mediaType: 'text_dominant',
      });
    }
  }

  // Standardized 5–10 fact structure + declared total
  // (docs/riffle-improvements.md §3): splits over-long facts with the same
  // chunker the client uses, re-dedupes, trims to MAX_FACTS, and computes
  // declaredCardCount from the actual list.
  const standardized = standardizeFacts(
    {
      ...c,
      hookSection: { title: hookTitle, rawText: hookText },
      facts: cleanedFacts,
    },
    { keepAuthoredCards: curated }
  );

  // Hard 5-fact floor (docs/riffle-improvements.md §3): cleaning can only
  // remove facts (dedupe / hook-overlap / length), and takeaways recovery
  // above is the only additional source text available. A card that still
  // cannot reach MIN_FACTS is rejected rather than published short.
  if (standardized.facts.length < MIN_FACTS) return null;

  // Always recompute takeaways and read time from the final standardized hook +
  // facts so Key Takeaways never cites facts omitted from the card deck.
  const takeaways = buildTakeaways(hookText, standardized.facts);
  const estimatedReadSeconds = estimateReadSeconds(hookText, standardized.facts);

  return {
    ...standardized,
    mediaType,
    mediaTier,
    mediaSource,
    videoUrl,
    videoThumbnailUrl,
    hookSection: {
      title: hookTitle,
      rawText: hookText,
    },
    takeaways,
    estimatedReadSeconds,
  };
}

/**
 * Reads from data/contentPool.json or seeds and initiates background enrichment
 */
export async function initContentPool(): Promise<void> {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
    }

    let loadedCards: RiffleCard[] = [];
    const persistedByKey = new Map<string, RiffleCard>();
    if (fs.existsSync(CONTENT_POOL_FILE)) {
      const raw = await fs.promises.readFile(CONTENT_POOL_FILE, 'utf-8');
      const parsed: RiffleCard[] = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        loadedCards = parsed;
        for (const c of parsed) {
          if (c?.id) persistedByKey.set(c.id, c);
          if (c?.title) persistedByKey.set(normalizeTopicKey(c.title), c);
        }
      }
    }

    const seedCards = (await buildSeedCards(persistedByKey))
      .map(cleanCard)
      .filter((c): c is RiffleCard => c !== null);
    const existingById = new Map<string, RiffleCard>();
    const existingByTitle = new Map<string, RiffleCard>();
    seedCards.forEach((c) => {
      existingById.set(c.id, c);
      existingByTitle.set(normalizeTopicKey(c.title), c);
    });

    if (loadedCards.length > 0) {
      {
        loadedCards.forEach((c) => {
          const cleaned = cleanCard(c);
          if (!cleaned) return; // sub-5-fact card — rejected by the 5-fact floor
          const titleKey = normalizeTopicKey(cleaned.title);
          if (existingById.has(c.id) || existingByTitle.has(titleKey)) {
            // Preserve resolved/replaced/stripped media state on seed cards across restarts
            const seedCard = existingById.get(c.id) || existingByTitle.get(titleKey)!;
            const cleanedIsTextOnly =
              cleaned.mediaType === 'text_dominant' &&
              !cleaned.imageUrl &&
              !cleaned.videoUrl &&
              !cleaned.youtubeVideoId;
            if (cleanedIsTextOnly) {
              seedCard.mediaType = 'text_dominant';
              seedCard.imageUrl = undefined;
              seedCard.videoUrl = undefined;
              seedCard.videoThumbnailUrl = undefined;
              seedCard.youtubeVideoId = undefined;
              seedCard.mediaTier = undefined;
              seedCard.mediaSource = undefined;
              seedCard.leadAttribution = undefined;
            } else {
              if (cleaned.youtubeVideoId) {
                seedCard.youtubeVideoId = cleaned.youtubeVideoId;
                seedCard.mediaType = 'video';
              }
              if (cleaned.videoUrl) {
                seedCard.videoUrl = cleaned.videoUrl;
                seedCard.mediaType = 'video';
              }
              if (cleaned.imageUrl) {
                seedCard.imageUrl = cleaned.imageUrl;
              }
              if (cleaned.videoThumbnailUrl) {
                seedCard.videoThumbnailUrl = cleaned.videoThumbnailUrl;
              }
              if (cleaned.mediaType) seedCard.mediaType = cleaned.mediaType;
              if (cleaned.mediaTier) seedCard.mediaTier = cleaned.mediaTier;
              if (cleaned.mediaSource) seedCard.mediaSource = cleaned.mediaSource;
              if (cleaned.leadAttribution) seedCard.leadAttribution = cleaned.leadAttribution;
            }
            // Preserve per-fact media replacements/stripping on seed facts
            const cleanedFactById = new Map((cleaned.facts || []).map((f) => [f.id, f]));
            seedCard.facts = (seedCard.facts || []).map((sf) => {
              const savedFact = cleanedFactById.get(sf.id);
              if (!savedFact) return sf;
              return {
                ...sf,
                mediaUrl: savedFact.mediaUrl,
                mediaType: savedFact.mediaType,
                mediaTier: savedFact.mediaTier,
                mediaSource: savedFact.mediaSource,
                videoUrl: savedFact.videoUrl,
                videoThumbnailUrl: savedFact.videoThumbnailUrl,
                youtubeVideoId: savedFact.youtubeVideoId,
                mediaAttribution: savedFact.mediaAttribution,
                mediaCaption: savedFact.mediaCaption,
              };
            });
          } else if (isValidCard(cleaned) && (!cleaned.metadata?.slotIndex || cleaned.metadata.slotIndex === 0)) {
            existingById.set(c.id, cleaned);
            existingByTitle.set(titleKey, cleaned);
          }
        });
      }
    }

    cardPool = Array.from(existingByTitle.values())
      .map((c) => stripReportedMediaFromCard(c).card)
      .map(normalizeCardMediaSlots);
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    console.log(`[ContentPool] Initialized pool with ${cardPool.length} valid unique cards.`);

    // Sync cards to the permanent archive in background (never evicts).
    // LLM-only mode: seed topics are hand-written, so with a SQL backend
    // configured they stay in the local pool file and are not archived.
    const seedCardIds = new Set(seedCards.map((c) => c.id));
    const persistablePool = shouldPersistSeedCards()
      ? cardPool
      : cardPool.filter((c) => !seedCardIds.has(c.id));
    if (persistablePool.length !== cardPool.length) {
      console.log(
        `[ContentPool] Skipping seed persistence (AI_CURATION_SKIP_ON_FAILURE=true, SQL_HOST set): ${cardPool.length - persistablePool.length} seed card(s) kept local only`
      );
    }
    persistCardsToArchive(persistablePool).catch((err) => console.warn('[ContentPool] Archive sync warning:', err));

    // Re-resolve any media that failed while the server was down
    setTimeout(() => {
      reresolveFailedMedia().catch((err) => console.error('[ContentPool] Media re-resolution error:', err));
    }, 30000);

    // Versioned, asynchronous pool cleanup (Decision 11): re-validates only cards
    // below CURRENT_QUALITY_VERSION without blocking server startup.
    setImmediate(() => {
      runAsyncPoolCleanup().catch((err) => console.error('[PoolCleaner] Async cleanup error:', err));
    });

    // If pool has fewer than 40 cards, trigger a background refresh to ingest more
    if (cardPool.length < 40) {
      setTimeout(() => {
        refreshContentPool().catch((err) => console.error('[ContentPool] Background fetch error:', err));
      }, 2000);
    }
  } catch (err) {
    console.error('[ContentPool] Initialization failed:', err);
    cardPool = await buildSeedCards();
    if (shouldPersistSeedCards()) {
      persistCardsToArchive(cardPool).catch((err) => console.warn('[ContentPool] Archive fallback sync warning:', err));
    } else {
      console.log('[ContentPool] Skipping seed persistence (AI_CURATION_SKIP_ON_FAILURE=true, SQL_HOST set)');
    }
  }
}

export interface PoolCleanupStats {
  inspected: number;
  skippedUpToDate: number;
  upgraded: number;
  droppedTopics: number;
  prunedFacts: number;
  rejectCounts: Partial<Record<RejectReason, number>>;
}

/**
 * Versioned Asynchronous Pool Cleanup (Decision 11):
 * Re-validates only cards with qualityVersion < CURRENT_QUALITY_VERSION,
 * prunes individual bad facts via the structural quality gate, drops topics
 * falling below MIN_FACTS or failing hook checks, updates qualityVersion,
 * and persists + logs removal stats by rejectReason.
 */
export async function runAsyncPoolCleanup(options: {
  persist?: boolean;
  minScore?: number;
} = {}): Promise<PoolCleanupStats> {
  const stats: PoolCleanupStats = {
    inspected: 0,
    skippedUpToDate: 0,
    upgraded: 0,
    droppedTopics: 0,
    prunedFacts: 0,
    rejectCounts: {},
  };

  const minScore = options.minScore ?? DEFAULT_MIN_FACT_SCORE;
  const nextPool: RiffleCard[] = [];
  let mutated = false;

  for (const card of cardPool) {
    const version = card.qualityVersion ?? 0;
    if (version >= CURRENT_QUALITY_VERSION) {
      stats.skippedUpToDate += 1;
      nextPool.push(card);
      continue;
    }

    stats.inspected += 1;
    mutated = true;

    const hookText = boundHookText(sanitizeText(card.hookSection?.rawText || ''), 45, 260, card.title);
    if (hookText.length < 50 || BOILERPLATE_PATTERNS.some((re) => re.test(hookText))) {
      stats.droppedTopics += 1;
      stats.rejectCounts.boilerplate = (stats.rejectCounts.boilerplate || 0) + 1;
      continue;
    }

    const survivingFacts: RiffleFact[] = [];
    for (const fact of card.facts || []) {
      const gate = evaluateStructuralGate(fact.text, card.title);
      if (!gate.passed) {
        const reason = gate.rejectReason || 'metadata';
        stats.prunedFacts += 1;
        stats.rejectCounts[reason] = (stats.rejectCounts[reason] || 0) + 1;
        continue;
      }

      const scored = scoreCandidate(
        {
          text: gate.text,
          sectionTitle: card.hookSection?.title || '',
          paragraphIndex: 0,
          sourceKind:
            card.metadata?.sourceName === 'wiki-dyk'
              ? 'dyk'
              : card.metadata?.sourceName === 'apod'
                ? 'apod'
                : card.metadata?.sourceName === 'dpla'
                  ? 'dpla'
                  : 'wikipedia_html',
        },
        hookText,
        card.title
      );

      if (scored.score < minScore) {
        stats.prunedFacts += 1;
        continue;
      }

      const isLegacyTag =
        !fact.focusTag ||
        fact.focusTag === 'PRIMARY RECORD' ||
        fact.focusTag === 'ARCHIVAL DETAIL' ||
        fact.focusTag === 'GENESIS & BACKGROUND' ||
        fact.focusTag === 'HISTORICAL RECORD' ||
        fact.focusTag === 'OUTCOME';

      const derived = isLegacyTag
        ? assignContentLabel(gate.text, card.hookSection?.title)
        : { label: fact.focusTag!, labelSource: fact.labelSource || ('content' as const) };

      survivingFacts.push({
        ...fact,
        text: gate.text,
        focusTag: derived.label,
        labelSource: derived.labelSource,
        score: scored.score,
      });
    }

    const standardized = standardizeFacts({
      ...card,
      hookSection: { ...card.hookSection, rawText: hookText },
      facts: survivingFacts,
    });

    if (standardized.facts.length < MIN_FACTS) {
      stats.droppedTopics += 1;
      continue;
    }

    stats.upgraded += 1;
    nextPool.push({
      ...standardized,
      qualityVersion: CURRENT_QUALITY_VERSION,
      takeaways: buildTakeaways(hookText, standardized.facts),
      estimatedReadSeconds: estimateReadSeconds(hookText, standardized.facts),
    });
  }

  if (mutated) {
    cardPool = nextPool;
    if (options.persist !== false) {
      try {
        await fs.promises.mkdir(path.dirname(CONTENT_POOL_FILE), { recursive: true });
        await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      } catch (err) {
        console.warn('[PoolCleaner] Persist failed:', err);
      }
      persistCardsToArchive(cardPool).catch(() => {});
    }
    console.log(
      `[PoolCleaner] v${CURRENT_QUALITY_VERSION} cleanup: inspected=${stats.inspected}, upgraded=${stats.upgraded}, droppedTopics=${stats.droppedTopics}, prunedFacts=${stats.prunedFacts}, reasons=${JSON.stringify(stats.rejectCounts)}`
    );
  }

  return stats;
}

/**
 * Persists cards into the PERMANENT archive (docs/v2/phase_1): the legacy
 * `cards` content blob + `topics` row (via syncCardsToDatabase), plus the
 * archive topic row (source provenance, tags, publishedAt), the initial deck
 * slides (topic_cards), and the in-memory archive index. Idempotent.
 */
export async function persistCardsToArchive(cardsToSync: RiffleCard[]): Promise<void> {
  const filtered = filterLlmOnlyCards(cardsToSync);
  if (filtered.length !== cardsToSync.length) {
    console.log(`[ContentPool] LLM-only persist gate held back ${cardsToSync.length - filtered.length} non-LLM card(s).`);
  }
  await syncCardsToDatabase(filtered);
  await getArchiveStore().upsertCards(filtered);
  // The archive just grew — the serving index must see the new topics
  // (V1 gap F-01) instead of serving a stale candidate set for a TTL.
  invalidateServingIndex();
}

/**
 * Upserts content pool cards and topics into PostgreSQL
 */
export async function syncCardsToDatabase(cardsToSync: RiffleCard[]): Promise<void> {
  try {
    for (const card of cardsToSync) {
      const topicId = card.id;
      const slugId = card.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

      const topicValues = {
        title: card.title,
        category: card.metadata?.narrativeGroup || 'HISTORICAL_MYSTERY',
        extract: card.hookSection.rawText,
        sectionTitle: card.hookSection.title,
        wordCount: card.hookSection.rawText.split(/\s+/).length,
        sectionCount: (card.facts?.length || 0) + 1,
        mediaUrl: card.imageUrl || card.videoUrl || null,
        mediaType: card.mediaType || 'image',
        mediaSource: card.mediaSource || null,
        contentNote: card.contentNote ?? card.metadata?.contentNote ?? null,
        // relatedTopicIds / disputeLabel are owned by the archive store
        // (docs/v2/phase_2): the graph holds topic IDs computed from the
        // archive, not the LLM's related-titles — never write them here.
        metadata: card.metadata,
      };

      // Re-syncs used to overwrite `metadata` wholesale, erasing the dedupe /
      // sweep retirement stamps (BUG-2026-12-10): merge instead — the existing
      // retireReason/retiredBy/retiredReason win when the incoming metadata
      // lacks them.
      const mergedMetadata = retirementProvenanceMergeSql();

      // 1. Primary upsert with canonical card.id (used by client for bookmarks & telemetry)
      await db
        .insert(topics)
        .values({
          id: topicId,
          ...topicValues,
        })
        .onConflictDoUpdate({
          target: topics.id,
          set: { ...topicValues, metadata: mergedMetadata },
        });

      // 2. Secondary alias upsert under slugified title if distinct (supports legacy lookups)
      if (slugId && slugId !== topicId) {
        await db
          .insert(topics)
          .values({
            id: slugId,
            ...topicValues,
          })
          .onConflictDoUpdate({
            target: topics.id,
            set: { ...topicValues, metadata: mergedMetadata },
          });
      }

      await db
        .insert(cards)
        .values({
          id: card.id,
          topicId: topicId,
          cardType: 'statement_twist',
          content: card,
          totalImpressions: 0,
          totalSwipes: 0,
          engagementScore: 0.5,
          finalRankScore: 0.5,
        })
        .onConflictDoUpdate({
          target: cards.id,
          set: {
            topicId,
            content: card,
            updatedAt: new Date(),
          },
        });
    }
  } catch (err) {
    console.warn('[ContentPool] Background DB sync notice:', err);
  }
}


// Track MediaWiki cmcontinue tokens per category so repeated refreshes walk
// deeper into each category instead of re-fetching the same first 8 pages.
const serverCategoryContinue = new Map<string, string | null>();

// Harvest skip (ADR-0010): candidate titles must be article-namespace pages —
// Category:Meteorites, for one, carries "Template:Infobox meteorite" entries.
const NON_ARTICLE_NAMESPACE_RE = /^(Template|File|Category|Help|Portal|Wikipedia):/i;

/**
 * ADR-0011 harvest gate logging: title + rule only — never article text or
 * secrets. Info level, matching the harvest's console-log style.
 */
function logSensitivityExclusion(title: string, verdict: SensitivityVerdict): void {
  console.log(`[Sensitivity] Excluded "${title}" (${verdict.reason}: ${verdict.rule})`);
}

/** True when the sensitivity verdict lets the title through (logs exclusions). */
function sensitivityGate(
  title: string,
  categories: string[],
  config: SensitivityConfig,
  currentYear: number
): boolean {
  const verdict = isTitleSensitivityExcluded(title, categories, config, currentYear);
  if (verdict.excluded) {
    logSensitivityExclusion(title, verdict);
    return false;
  }
  return true;
}

/**
 * ADR-0009 gap #1 — how many subcategories of one top-level discovery
 * category are walked per refresh. Policy source docs/v2/v2-categories.md
 * line 9: "walk one level of subcategories … more yield without new
 * categories". Depth is exactly one level: subcategories of subcategories
 * are never walked.
 */
export const SUBCATS_PER_CATEGORY_PER_REFRESH = 2;

/** Cache discovered subcategory lists so refreshes stop re-fetching stable trees. */
const SUBCAT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const serverSubcatCache = new Map<string, { titles: string[]; cachedAt: number }>();

/** Minimum interval between completed background refresh runs. */
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000;
let lastRefreshCompletedAt = 0;

/** Test helper — clear cached subcategory discovery lists between tests. */
export function resetSubcatCacheForTesting(): void {
  serverSubcatCache.clear();
  lastRefreshCompletedAt = 0;
}

/** Every top-level discovery category across all groups (subcat dedupe set). */
const ALL_DISCOVERY_CATEGORIES: string[] = Object.values(DISCOVERY_CATEGORIES).flat();

/** Mutable harvest-run state shared by the direct and subcat walk phases. */
export interface HarvestRunState {
  newCards: RiffleCard[];
  existingIds: Set<string>;
  existingTitles: Set<string>;
  sensitivityConfig: SensitivityConfig;
  genericTopicConfig?: GenericTopicConfig;
  currentYear: number;
  targetNewCards: number;
  perGroupCap: number;
  /** Fresh cards added within the current top-level category; reset per category. */
  groupAdded: number;
  /** Optional incremental sink so harvested cards persist as soon as they're curated. */
  onCardAccepted?: (card: RiffleCard) => Promise<void>;
}

/**
 * Pure selection for the one-level subcat phase. Preserves API order,
 * deletes and skips exhausted subcats (null token in the continue map —
 * their pages were already harvested in a previous refresh), skips subcats
 * that duplicate a top-level DISCOVERY_CATEGORIES entry in ANY group (the
 * direct phase owns those), and caps the result at
 * SUBCATS_PER_CATEGORY_PER_REFRESH.
 */
export function selectSubcatsForWalk(
  foundTitles: string[],
  tokens: Map<string, string | null>
): string[] {
  const topLevel = new Set(ALL_DISCOVERY_CATEGORIES);
  const eligible: string[] = [];
  for (const t of foundTitles) {
    if (tokens.get(t) === null) {
      // Already walked to exhaustion — drop the token so the map only
      // carries live subcats.
      tokens.delete(t);
      continue;
    }
    if (topLevel.has(t)) continue;
    if (isFictionalSubcategory(t)) continue;
    eligible.push(t);
  }
  return eligible.slice(0, SUBCATS_PER_CATEGORY_PER_REFRESH);
}

/**
 * Walks one category's member pages through the full harvest gate chain —
 * List-of / namespace / group-exclusion / ADR-0011 gates A+B / quality
 * ranking / dedupe / caps — stamping parentCategory = the canonical top-level
 * discovery category (passed explicitly for subcategory walks so refined
 * topic filters can match them). Shared by the direct phase (top-level
 * categories) and the one-level subcat phase (ADR-0009 gap #1). Mutates
 * state in place.
 */
async function walkCategoryMemberPages(
  cat: string,
  group: NarrativeGroup,
  state: HarvestRunState,
  parentCategory: string = cat
): Promise<void> {
  let pagesWalked = 0;
  while (pagesWalked < 5 && state.newCards.length < state.targetNewCards && state.groupAdded < state.perGroupCap) {
    if (isWikiRateLimited()) break;
    const continueToken = serverCategoryContinue.get(cat);
    if (continueToken === null) {
      // Category reached the end; wrap around next refresh
      serverCategoryContinue.delete(cat);
      break;
    }

    const membersUrl =
      `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
      `&cmtitle=${encodeURIComponent(cat)}` +
      `&cmlimit=50&cmtype=page&format=json` +
      (continueToken ? `&cmcontinue=${encodeURIComponent(continueToken)}` : '');

    const res = await fetchWiki(membersUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
    });

    if (!res.ok) break;
    const data = await res.json();
    const members: Array<{ title?: string }> = data?.query?.categorymembers || [];
    const nextContinue: string | null = data?.continue?.cmcontinue || null;
    serverCategoryContinue.set(cat, nextContinue);
    pagesWalked += 1;

    // Rank candidates by Topic Quality Score before fetching HTML/media
    const candidateTitles = members
      .map((m) => m.title)
      .filter((t): t is string => typeof t === 'string' && t.length > 0 && !t.startsWith('List of'))
      .filter((t) => !NON_ARTICLE_NAMESPACE_RE.test(t))
      .filter((t) => !isTitleExcludedForGroup(group, t))
      .filter((t) => !isServerGenericTopicExcluded(t, state.genericTopicConfig))
      // ADR-0011 Gate A (title-only, no categories yet): the
      // fetch-saving gate — excluded titles never reach batch
      // metadata or the per-title fetch.
      .filter((t) => sensitivityGate(t, [], state.sensitivityConfig, state.currentYear))
      .filter((t) => !state.existingTitles.has(normalizeTopicKey(t)));
    const metaMap = await fetchBatchTopicMetadata(candidateTitles);
    // ADR-0011 Gate B: complete categories exist now — re-apply the
    // verdict before quality ranking and the per-title fetch spend an
    // API call on an excluded title.
    const fetchableTitles = candidateTitles.filter((t) =>
      sensitivityGate(t, metaMap.get(t)?.categories ?? [], state.sensitivityConfig, state.currentYear)
    );
    const rankedTitles = fetchableTitles
      .map((t) => {
        const meta = metaMap.get(t);
        const tq = scoreTopicQuality({
          title: t,
          lengthBytes: meta?.lengthBytes,
          langLinksCount: meta?.langLinksCount,
          recentPageviews: meta?.recentPageviews,
          isFeatured: meta?.isFeatured,
          isGood: meta?.isGood,
          skipGenericFilter: true,
        });
        return { title: t, meta, tq };
      })
      .filter((x) => x.tq.passed)
      .sort((a, b) => b.tq.score - a.tq.score);

    let addedFromPage = 0;
    for (const { title: mTitle, meta } of rankedTitles) {
      if (isWikiRateLimited()) break;
      const titleKey = normalizeTopicKey(mTitle);
      if (state.existingTitles.has(titleKey)) continue;

      const card = await fetchWikipediaCard(mTitle, group, parentCategory, meta);
      if (card && !state.existingIds.has(card.id) && !state.existingTitles.has(normalizeTopicKey(card.title))) {
        state.existingIds.add(card.id);
        state.existingTitles.add(normalizeTopicKey(card.title));
        state.newCards.push(card);
        state.groupAdded += 1;
        addedFromPage += 1;
        if (state.onCardAccepted) {
          await state.onCardAccepted(card);
        }
        if (state.newCards.length >= state.targetNewCards || state.groupAdded >= state.perGroupCap || addedFromPage >= 8) break;
      }
    }

    // Stop paging this category once we harvested fresh cards from it
    if (addedFromPage > 0 || !nextContinue) break;
  }
}

/**
 * ADR-0009 gap #1 — the one-level subcat phase for one top-level discovery
 * category. One discovery call (cmtype=subcat, cmlimit=500, no pagination),
 * then up to SUBCATS_PER_CATEGORY_PER_REFRESH subcats walked through the
 * shared page-walk gate chain. Additive: the direct phase runs first and is
 * unchanged; this only adds fresh cards within the same caps. Discovery
 * failure warns and skips the phase for this category (never silent); walk
 * failures propagate to the caller's per-category catch.
 */
export async function walkSubcategoriesOf(
  cat: string,
  group: NarrativeGroup,
  state: HarvestRunState
): Promise<void> {
  if (state.newCards.length >= state.targetNewCards || state.groupAdded >= state.perGroupCap) return;
  if (isWikiRateLimited()) return;

  let discoveredTitles: string[];
  const cached = serverSubcatCache.get(cat);
  if (cached && Date.now() - cached.cachedAt < SUBCAT_CACHE_TTL_MS) {
    discoveredTitles = cached.titles;
  } else {
    const subcatsUrl =
      `https://en.wikipedia.org/w/api.php?action=query&list=categorymembers` +
      `&cmtitle=${encodeURIComponent(cat)}` +
      `&cmlimit=500&cmtype=subcat&format=json`;

    try {
      const res = await fetchWiki(subcatsUrl, {
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      });
      if (!res.ok) {
        if (res.status !== 429) {
          console.warn(`[ContentPool] Subcategory discovery failed for ${cat}: HTTP ${res.status}`);
        }
        return;
      }
      const data = await res.json();
      const members: Array<{ title?: string }> = data?.query?.categorymembers || [];
      discoveredTitles = members
        .map((m) => m.title)
        .filter((t): t is string => typeof t === 'string' && t.length > 0);
      serverSubcatCache.set(cat, { titles: discoveredTitles, cachedAt: Date.now() });
    } catch (err) {
      console.warn(`[ContentPool] Subcategory discovery failed for ${cat}:`, err);
      return;
    }
  }

  const selected = selectSubcatsForWalk(discoveredTitles, serverCategoryContinue);

  for (const subcat of selected) {
    if (state.newCards.length >= state.targetNewCards || state.groupAdded >= state.perGroupCap) break;
    if (isWikiRateLimited()) break;
    await walkCategoryMemberPages(subcat, group, state, cat);
  }
}

/**
 * Background auto-refresh: walks categories across all narrative groups,
 * pulls new member articles, and merges them into the pool
 */
export async function refreshContentPool(): Promise<void> {
  if (isRefreshing) return;
  if (isWikiRateLimited()) {
    console.log('[ContentPool] Skipping pool refresh: Wikipedia rate-limit cooldown active.');
    return;
  }
  if (lastRefreshCompletedAt > 0 && Date.now() - lastRefreshCompletedAt < REFRESH_COOLDOWN_MS) {
    const elapsedSec = Math.round((Date.now() - lastRefreshCompletedAt) / 1000);
    const cooldownSec = Math.round(REFRESH_COOLDOWN_MS / 1000);
    console.log(`[ContentPool] Skipping pool refresh: last run finished ${elapsedSec}s ago (cooldown ${cooldownSec}s).`);
    return;
  }
  isRefreshing = true;
  console.log('[ContentPool] Starting background Wikipedia category harvest...');

  try {
    // Non-evicting archive (docs/v2/phase_1): refreshes only ADD topics —
    // the oldest are never rotated out to make room.
    const existingIds = new Set(cardPool.map((c) => c.id));
    const existingTitles = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
    // Dedupe must also see the POSTGRES archive (docs/v2/phase_6): the
    // pre-narrated DYK/APOD/DPLA harvests run on a 6h cadence independent of
    // the 24h pool refresh, and id-scheme clashes (same article harvested
    // twice under different id prefixes) would otherwise mint duplicate
    // topic rows. Archived titles are never in the live pool, so this is
    // the only place they are seen.
    for (const t of getArchiveStore().getActiveTopics()) {
      existingTitles.add(normalizeTopicKey(t.title));
    }
    // ADR-0011: platform-wide sensitivity filter. Config is re-read once per
    // run; currentYear is injected so the filter itself never reads the clock.
    const sensitivityConfig = loadSensitivityConfig();
    const genericTopicConfig = loadGenericTopicConfig();
    const currentYear = new Date().getUTCFullYear();
    const newCards: RiffleCard[] = [];
    const rawTarget = Number(process.env.POOL_TARGET_NEW_CARDS);
    const TARGET_NEW_CARDS = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.min(200, Math.round(rawTarget)) : 60;
    const rawGroupCap = Number(process.env.POOL_PER_GROUP_CAP);
    const PER_GROUP_CAP = Number.isFinite(rawGroupCap) && rawGroupCap > 0 ? Math.min(60, Math.round(rawGroupCap)) : 15;
    const persistIncremental = async (card: RiffleCard): Promise<void> => {
      cardPool = [...cardPool, card];
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      await persistCardsToArchive([card]).catch((err) =>
        console.warn(`[ContentPool] Archive sync failed for "${card.title}":`, err)
      );
      console.log(
        `[ContentPool] Saved "${card.title}" (${card.metadata?.curationProvider ?? 'unknown'}) to pool & DB (${newCards.length}/${TARGET_NEW_CARDS}).`
      );
    };
    const harvest: HarvestRunState = {
      newCards,
      existingIds,
      existingTitles,
      sensitivityConfig,
      genericTopicConfig,
      currentYear,
      targetNewCards: TARGET_NEW_CARDS,
      perGroupCap: PER_GROUP_CAP,
      groupAdded: 0,
      onCardAccepted: persistIncremental,
    };

    for (const group of NARRATIVE_GROUPS) {
      if (newCards.length >= TARGET_NEW_CARDS || isWikiRateLimited()) break;
      harvest.groupAdded = 0;
      const categories = DISCOVERY_CATEGORIES[group];
      for (const cat of categories) {
        if (newCards.length >= TARGET_NEW_CARDS || harvest.groupAdded >= PER_GROUP_CAP || isWikiRateLimited()) break;
        try {
          // Direct phase: the top-level category's own member pages — the
          // unchanged harvest path (ADR-0009 gap #1 is additive only).
          await walkCategoryMemberPages(cat, group, harvest);
          if (isWikiRateLimited()) break;
          // Subcat phase: exactly one level of subcategories, walked through
          // the same gate chain within the same caps and dedupe.
          await walkSubcategoriesOf(cat, group, harvest);
        } catch (catErr) {
          console.warn(`[ContentPool] Category fetch failed for ${cat}:`, catErr);
        }
      }
    }
    if (isWikiRateLimited()) {
      console.warn('[ContentPool] Stopping Wikipedia harvest early due to rate limit (429).');
    }

    // Pre-narrated sources (docs/pre-narrated-sources-plan.md §3): top the
    // refresh up to 36 new cards with APOD / Wikipedia-DYK / DPLA items when the
    // Wikipedia harvest came up short. The pool is non-evicting (docs/v2/phase_1).
    if (newCards.length < TARGET_NEW_CARDS) {
      const preNarrated = await harvestPreNarrated(existingIds, TARGET_NEW_CARDS - newCards.length);
      for (const c of preNarrated) {
        const titleKey = normalizeTopicKey(c.title);
        if (!existingIds.has(c.id) && !existingTitles.has(titleKey)) {
          existingIds.add(c.id);
          existingTitles.add(titleKey);
          newCards.push(c);
          await persistIncremental(c);
        }
      }
    }

    if (newCards.length > 0) {
      console.log(`[ContentPool] Harvest complete. Ingested ${newCards.length} new cards. Total pool: ${cardPool.length}`);
      dedupeArchiveAfterSync('harvest');
    }

    // Replace any pool media that died since the last pass (failure log).
    await reresolveFailedMedia();
  } catch (err) {
    console.error('[ContentPool] Error during background refresh:', err);
  } finally {
    lastRefreshCompletedAt = Date.now();
    isRefreshing = false;
  }
}

/**
 * Media re-resolution pass: walks the pool for cards/facts whose media URLs
 * are in the failure log (definitively dead — upstream 404/410 or client
 * reported both proxied + direct failing) and re-runs the media cascade so
 * they get a live replacement (Commons -> NASA -> YouTube -> Smithsonian ->
 * Wikipedia) instead of degrading to text-only until eviction.
 *
 * Bounded per pass (REPLACE_BUDGET) so a large dead batch can't burst the
 * YouTube/Smithsonian APIs. What isn't replaced this pass stays queued — the
 * failure log persists across restarts and the next pass picks it up.
 */
const MEDIA_REPLACE_BUDGET = 12;

let isReresolvingMedia = false;

export interface MediaReplacementTarget {
  cardId: string;
  factId?: string;
}

/**
 * Synchronously strips any globally reported media from every card/fact in
 * `cardPool` and persists `contentPool.json` immediately so no subsequent
 * feed request or refresh can serve the reported asset, even while async
 * replacement resolution is still running.
 */
export function stripReportedMediaFromPool(opts: { persist?: boolean } = {}): {
  changedCount: number;
  targets: MediaReplacementTarget[];
} {
  let changedCount = 0;
  const targets: MediaReplacementTarget[] = [];

  cardPool = cardPool.map((card) => {
    const { card: stripped, changed } = stripReportedMediaFromCard(card);
    if (!changed) return card;
    changedCount += 1;

    // Identify which slots just lost their media so background re-resolution can
    // attempt a fresh, unrelated replacement asset.
    if (
      (card.imageUrl || card.videoUrl || card.youtubeVideoId) &&
      !stripped.imageUrl &&
      !stripped.videoUrl &&
      !stripped.youtubeVideoId
    ) {
      targets.push({ cardId: card.id });
    }
    const strippedFactById = new Map(stripped.facts.map((f) => [f.id, f]));
    for (const origFact of card.facts || []) {
      const nextFact = strippedFactById.get(origFact.id);
      if (
        (origFact.mediaUrl || origFact.videoUrl || origFact.youtubeVideoId) &&
        nextFact &&
        !nextFact.mediaUrl &&
        !nextFact.videoUrl &&
        !nextFact.youtubeVideoId
      ) {
        targets.push({ cardId: card.id, factId: origFact.id });
      }
    }
    return stripped;
  });

  if (changedCount > 0 && opts.persist !== false) {
    try {
      fs.mkdirSync(path.dirname(CONTENT_POOL_FILE), { recursive: true });
      fs.writeFileSync(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    } catch (err) {
      console.warn('[ContentPool] Persist after reported-media strip failed:', err);
    }
  }

  return { changedCount, targets };
}

/**
 * Synchronous persist of the in-memory pool (used by the Phase 7.5 fast path
 * so an applied indexed replacement survives a restart before the next save).
 */
export function persistPoolNow(): void {
  try {
    fs.mkdirSync(path.dirname(CONTENT_POOL_FILE), { recursive: true });
    fs.writeFileSync(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ContentPool] persistPoolNow failed:', err);
  }
}

/**
 * Phase 7.5 fast path: when a client reports a dead asset, apply a verified
 * replacement from the asset index immediately (no full re-resolution cascade)
 * so the card swaps to live media on the next fetch. Returns the applied
 * ResolvedMedia, or null when the index has no verified, non-dead alternative.
 */
export function applyIndexedReplacementToCard(card: RiffleCard, deadUrl: string): ResolvedMedia | null {
  if (!deadUrl) return null;
  const exclude = new Set<string>([deadUrl, ...extractMediaKeys(deadUrl)]);
  const asset = lookupIndexedAsset(
    { qid: card.qid, title: card.title, instanceOf: card.instanceOf },
    exclude
  );
  if (!asset) return null;
  if (!isVideosEnabled() && asset.kind === 'video') return null;

  const isVideo = asset.kind === 'video';
  const resolved: ResolvedMedia = normalizeMediaSlots<MediaSlotFields & ResolvedMedia>({
    mediaType: isVideo ? 'video' : 'image',
    mediaTier: asset.tier,
    mediaSource: asset.source,
    mediaUrl: isVideo ? asset.thumbnailUrl || asset.url : asset.url,
    // A YouTube asset is indexed by its thumbnail, so `asset.url` can be a
    // JPEG. `normalizeMediaSlots` turns that back into poster + embed id
    // instead of a clip the viewer cannot play.
    videoUrl: isVideo ? asset.url : undefined,
    videoThumbnailUrl: asset.thumbnailUrl || asset.url,
    youtubeVideoId: asset.youtubeVideoId,
    attribution: asset.attribution,
    caption: asset.title,
  });

  card.mediaType = resolved.mediaType;
  card.mediaTier = resolved.mediaTier;
  card.mediaSource = resolved.mediaSource;
  card.videoUrl = resolved.videoUrl;
  card.videoThumbnailUrl = resolved.videoThumbnailUrl;
  card.youtubeVideoId = resolved.youtubeVideoId;
  card.youtubeStart = resolved.youtubeStart;
  card.imageUrl = resolved.mediaUrl;
  card.leadAttribution = resolved.attribution || card.leadAttribution;
  return resolved;
}

export async function reresolveFailedMedia(
  priorityTargets: MediaReplacementTarget[] = []
): Promise<void> {
  if (isReresolvingMedia) return;
  isReresolvingMedia = true;
  try {
    const failedUrls = getFailedUrls();
    const isDeadOrReported = (u?: string | null): boolean => {
      if (!u || typeof u !== 'string') return false;
      if (isMediaReported(u) || failedUrls.has(u)) return true;
      for (const k of extractMediaKeys(u)) {
        if (isMediaReported(k) || failedUrls.has(k)) return true;
      }
      return false;
    };

    if (failedUrls.size === 0 && priorityTargets.length === 0) {
      const { changedCount } = stripReportedMediaFromPool();
      if (changedCount === 0) return;
    }

    const replacedUrls = new Set<string>();
    let budget = MEDIA_REPLACE_BUDGET;
    let cardsTouched = 0;

    const isSameDeadMedia = (r: ResolvedMedia, old: string[]): boolean => {
      const candidates = [
        r.mediaUrl,
        r.videoUrl,
        r.videoThumbnailUrl,
        r.youtubeVideoId ? `yt:${r.youtubeVideoId}` : undefined,
      ].filter((u): u is string => Boolean(u));
      if (candidates.length === 0) return false;
      const oldKeys = new Set(old.flatMap((u) => extractMediaKeys(u)));
      return candidates.some(
        (u) =>
          isDeadOrReported(u) ||
          extractMediaKeys(u).some((k) => oldKeys.has(k))
      );
    };

    const clearCardMedia = (card: RiffleCard): void => {
      card.mediaType = 'text_dominant';
      card.mediaTier = undefined;
      card.mediaSource = undefined;
      card.imageUrl = undefined;
      card.videoUrl = undefined;
      card.videoThumbnailUrl = undefined;
      card.youtubeVideoId = undefined;
      card.leadAttribution = undefined;
    };

    const clearFactMedia = (fact: RiffleFact): void => {
      fact.mediaType = 'text_dominant';
      fact.mediaTier = undefined;
      fact.mediaSource = undefined;
      fact.mediaUrl = undefined;
      fact.videoUrl = undefined;
      fact.videoThumbnailUrl = undefined;
      fact.youtubeVideoId = undefined;
      fact.mediaAttribution = undefined;
      fact.mediaCaption = undefined;
    };

    const applyToCard = (card: RiffleCard, r: ResolvedMedia, old: string[]): void => {
      card.mediaType = r.mediaType;
      card.mediaTier = r.mediaTier;
      card.mediaSource = r.mediaSource;
      card.videoUrl = r.videoUrl;
      card.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      card.youtubeVideoId = r.youtubeVideoId;
      card.imageUrl = r.mediaUrl || r.videoThumbnailUrl;
      card.leadAttribution = r.attribution || card.leadAttribution;
      old.forEach((u) => {
        if (!isMediaReported(u)) replacedUrls.add(u);
      });
    };

    const applyToFact = (fact: RiffleFact, r: ResolvedMedia, old: string[]): void => {
      fact.mediaType = r.mediaType;
      fact.mediaTier = r.mediaTier;
      fact.mediaSource = r.mediaSource;
      fact.mediaUrl = r.mediaUrl || r.videoThumbnailUrl;
      fact.videoUrl = r.videoUrl;
      fact.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
      fact.youtubeVideoId = r.youtubeVideoId;
      fact.mediaAttribution = r.attribution;
      fact.mediaCaption = r.caption;
      old.forEach((u) => {
        if (!isMediaReported(u)) replacedUrls.add(u);
      });
    };

    // 1. Handle priority targets (newly user-reported slots) first so stale
    // failures can never starve fresh reports of replacement budget.
    for (const target of priorityTargets) {
      if (budget <= 0) break;
      const card = cardPool.find((c) => c.id === target.cardId);
      if (!card) continue;
      const category = card.metadata?.parentCategory || '';
      if (!target.factId) {
        if (card.imageUrl || card.videoUrl || card.youtubeVideoId) continue;
        budget -= 1;
        const r =
          card.metadata?.sourceOrigin === 'pre_narrated'
            ? null
            : await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText, {
                mode: 'ingest',
                sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
              });
        if (r && (r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, [])) {
          applyToCard(card, r, []);
          cardsTouched += 1;
        }
      } else {
        const fact = (card.facts || []).find((f) => f.id === target.factId);
        if (!fact || fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId) continue;
        budget -= 1;
        const r = await resolveMediaForCard(fact.title, category, false, undefined, fact.text, {
          mode: 'ingest',
          sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
        });
        if (r && (r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, [])) {
          applyToFact(fact, r, []);
          cardsTouched += 1;
        }
      }
    }

    // 2. Walk the pool for any remaining failed or reported media slots.
    for (const card of cardPool) {
      const category = card.metadata?.parentCategory || '';
      const sensitiveSubject = Boolean(card.contentNote ?? card.metadata?.contentNote);

      // --- Card-level (hook) media ---
      const cardOld = [
        card.imageUrl,
        card.videoUrl,
        card.videoThumbnailUrl,
        card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : undefined,
      ].filter((u): u is string => isDeadOrReported(u));
      if (cardOld.length > 0) {
        if (budget <= 0) {
          // Always strip globally reported media immediately even when replacement budget is exhausted.
          if (cardOld.some((u) => isMediaReported(u))) {
            clearCardMedia(card);
            cardsTouched += 1;
          }
        } else {
          budget -= 1;
          if (card.metadata?.sourceOrigin === 'pre_narrated') {
            const refetched = await refetchPreNarratedMedia(card);
            if (refetched && !isDeadOrReported(refetched.mediaUrl)) {
              const r: ResolvedMedia = {
                mediaType: 'image',
                mediaTier: 4,
                mediaSource: card.mediaSource || 'Pre-Narrated Archive',
                mediaUrl: refetched.mediaUrl,
                attribution: refetched.attribution,
              };
              applyToCard(card, r, cardOld);
            } else {
              clearCardMedia(card);
              cardOld.forEach((u) => {
                if (!isMediaReported(u)) replacedUrls.add(u);
              });
            }
            cardsTouched += 1;
          } else {
            const r = await resolveMediaForCard(card.title, category, false, undefined, card.hookSection?.rawText, {
              mode: 'ingest',
              sensitiveSubject,
            });
            if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, cardOld)) {
              applyToCard(card, r, cardOld);
            } else {
              clearCardMedia(card);
              cardOld.forEach((u) => {
                if (!isMediaReported(u)) replacedUrls.add(u);
              });
            }
            cardsTouched += 1;
          }
        }
      }

      // --- Per-fact media ---
      for (const fact of card.facts || []) {
        const factOld = [
          fact.mediaUrl,
          fact.videoUrl,
          fact.videoThumbnailUrl,
          fact.youtubeVideoId ? `yt:${fact.youtubeVideoId}` : undefined,
        ].filter((u): u is string => isDeadOrReported(u));
        if (factOld.length === 0) continue;

        if (budget <= 0) {
          if (factOld.some((u) => isMediaReported(u))) {
            clearFactMedia(fact);
            cardsTouched += 1;
          }
          continue;
        }
        budget -= 1;
        const r = await resolveMediaForCard(fact.title, category, false, undefined, fact.text, {
          mode: 'ingest',
          sensitiveSubject,
        });
        if ((r.mediaUrl || r.videoUrl || r.youtubeVideoId) && !isSameDeadMedia(r, factOld)) {
          applyToFact(fact, r, factOld);
        } else {
          clearFactMedia(fact);
          factOld.forEach((u) => {
            if (!isMediaReported(u)) replacedUrls.add(u);
          });
        }
        cardsTouched += 1;
      }
    }

    if (replacedUrls.size > 0 || cardsTouched > 0) {
      if (replacedUrls.size > 0) clearFailedUrls(replacedUrls);
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Media re-resolution: updated ${cardsTouched} card/fact slot(s); ${getFailedUrls().size} failed URL(s) still queued.`);
    }
  } catch (err) {
    console.error('[ContentPool] Media re-resolution failed:', err);
  } finally {
    isReresolvingMedia = false;
  }
}

// ---------------------------------------------------------------------------
// Weak-media upgrade pass (docs/media-improvements.md Phase 1.2).
//
// Tier-4 (lead-image-only) and text-dominant cards are re-resolved on a
// bounded, backoff-scheduled pass so a topic that had no video at ingest gets
// another shot as sources / the cascade improve. Distinct from
// reresolveFailedMedia, which only reacts to dead / reported URLs.
// ---------------------------------------------------------------------------

const MEDIA_UPGRADE_CONCURRENCY = Math.max(1, Number(process.env.MEDIA_UPGRADE_CONCURRENCY || 3));
const UPGRADE_BACKOFF_CAP_DAYS = 30;

let isUpgradingWeakMedia = false;

/** Exponential backoff: 2^attempts days, capped. */
function upgradeBackoffMs(attempts: number): number {
  const days = Math.min(Math.pow(2, Math.max(0, attempts)), UPGRADE_BACKOFF_CAP_DAYS);
  return days * 24 * 60 * 60 * 1000;
}

/**
 * Terminal status of a resolution, derived from the result + trace steps.
 * 'hit' if media was found; otherwise the last non-skipped step's status
 * (so flaky infra — timeout/error/quota — is distinguished from a genuine
 * 'empty' and can retry sooner).
 */
function resolutionOutcome(r: ResolvedMedia): MediaOutcome {
  if (r.mediaUrl || r.videoUrl || r.youtubeVideoId) return 'hit';
  if (r.pacingReason === 'cadence') return 'skipped';
  const ran = (r.trace?.steps || []).filter((s) => s.status !== 'skipped');
  if (ran.length === 0) return 'skipped';
  const last = ran[ran.length - 1];
  if (last.status === 'timeout' || last.status === 'error' || last.status === 'quota') return last.status;
  return 'empty';
}

/** Is this card a valid upgrade candidate right now? */
// Exported for e10.1 characterization: legacy deck-imported hooks (tier-4 lead
// image stamps) must stay upgrade-eligible so the migration to resolved hook
// media happens through this pass instead of a one-off data rewrite.
export function isUpgradeCandidate(card: RiffleCard, now: number): boolean {
  // Text-only / tier-4 cards are exactly what the upgrade loop exists to fix
  // (every card should end up with at least an image). Legacy cadence cards
  // are included, not excluded.
  const isWeak = card.mediaTier === 4 || card.mediaType === 'text_dominant';
  if (!isWeak) {
    // ADR-0019: already-served cards are re-evaluated on the cooldown clock
    // so a better video that appears later can replace the incumbent — but
    // only via isStrictlyBetter, and never while nextUpgradeAt is in future.
    // A card never evaluated (no clock) is due once.
    return !(card.nextUpgradeAt && card.nextUpgradeAt > now);
  }
  const attempts = card.mediaAttempts ?? 0;
  // V2 (docs/media-fetching.md): an exhausted backoff used to drop a card from
  // the upgrade pool for ever, so 'text_dominant' stuck even though sources
  // improve (Commons uploads, new YouTube CC, an entity gains a P18) and the
  // resolver gains rungs. Past the attempt cap the card rejoins on a slow
  // terminal clock instead of being forgotten.
  if (attempts >= getMediaUpgradeMaxAttempts()) {
    return !(card.nextUpgradeAt && card.nextUpgradeAt > now);
  }
  if (card.nextUpgradeAt && card.nextUpgradeAt > now) return false;
  return true;
}

/** A new resolution is "strictly better" than the card's current media. */
// Exported for e10.1 characterization: replacement in the upgrade pass must
// apply only under this predicate.
export function isStrictlyBetter(card: RiffleCard, r: ResolvedMedia): boolean {
  if (!r.mediaUrl && !r.videoUrl && !r.youtubeVideoId) return false;
  const newTier = r.mediaTier ?? 4;
  const oldTier = card.mediaTier ?? 4;
  if (newTier < oldTier) return true; // lower tier number = stronger
  // Same tier: an image upgrading to a video is strictly better.
  if (newTier === oldTier && r.mediaType === 'video' && card.mediaType !== 'video') return true;
  return false;
}

/**
 * Re-resolves weak cards (tier-4 / text-dominant) on a bounded, backoff-
 * scheduled pass. Replacement applies only when strictly better. Only a
 * genuine 'empty' outcome extends the backoff fully; timeouts / errors /
 * quota retry sooner so flaky infra doesn't waste attempts.
 */
export async function upgradeWeakMedia(): Promise<{ attempted: number; upgraded: number }> {
  if (isUpgradingWeakMedia) return { attempted: 0, upgraded: 0 };
  // Kill switch (docs/media-fetching.md): the gap engine covers these same slots
  // and the archive, so this pass is optional — and when it is off, nothing is
  // written either.
  if (!isMediaUpgradePassEnabled()) return { attempted: 0, upgraded: 0 };
  const persist = isMediaUpgradePersistEnabled();
  isUpgradingWeakMedia = true;
  try {
    const now = Date.now();
    const candidates = cardPool
      .filter((c) => isUpgradeCandidate(c, now))
      // Expected impressions first (high-value topics), then oldest added.
      .sort(
        (a, b) =>
          (b.youtubePriority ?? 0) - (a.youtubePriority ?? 0) ||
          (a.addedAt || '').localeCompare(b.addedAt || '')
      );

    const batch = candidates.slice(0, getMediaUpgradeBudget());
    if (batch.length === 0) return { attempted: 0, upgraded: 0 };

    let upgraded = 0;
    // A shadow run must not leak into the pool: the pass mutates attempt counts
    // and backoff clocks on the live card objects, so snapshot them and put them
    // back when persisting is off.
    const snapshot = batch.map((c) => ({
      card: c,
      mediaAttempts: c.mediaAttempts,
      mediaLastOutcome: c.mediaLastOutcome,
      mediaResolvedAt: c.mediaResolvedAt,
      mediaTrace: c.mediaTrace,
      nextUpgradeAt: c.nextUpgradeAt,
      mediaType: c.mediaType,
      mediaTier: c.mediaTier,
      mediaSource: c.mediaSource,
      videoUrl: c.videoUrl,
      videoThumbnailUrl: c.videoThumbnailUrl,
      youtubeVideoId: c.youtubeVideoId,
      imageUrl: c.imageUrl,
      leadAttribution: c.leadAttribution,
      pacingReason: c.pacingReason,
    }));

    // Bounded concurrency so we don't burst the upstream APIs.
    for (let i = 0; i < batch.length; i += MEDIA_UPGRADE_CONCURRENCY) {
      const chunk = batch.slice(i, i + MEDIA_UPGRADE_CONCURRENCY);
      await Promise.all(
        chunk.map(async (card) => {
          const category = card.metadata?.parentCategory || '';
          const wasMediaBearing = card.mediaTier !== 4 && card.mediaType !== 'text_dominant';
          const attempts = (card.mediaAttempts ?? 0) + 1;
          let cardUpgraded = false;
          const r = await resolveMediaForCard(
            card.title,
            category,
            false,
            card.imageUrl,
            card.hookSection?.rawText,
            {
              mode: 'ingest',
              qid: card.qid,
              instanceOf: card.instanceOf,
              sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
            }
          );

          const outcome = resolutionOutcome(r);
          card.mediaAttempts = attempts;
          card.mediaLastOutcome = outcome;
          card.mediaResolvedAt = new Date().toISOString();
          card.mediaTrace = r.trace;

          if (isStrictlyBetter(card, r)) {
            card.mediaType = r.mediaType;
            card.mediaTier = r.mediaTier;
            card.mediaSource = r.mediaSource;
            card.videoUrl = r.videoUrl;
            card.videoThumbnailUrl = r.videoThumbnailUrl || r.mediaUrl;
            card.youtubeVideoId = r.youtubeVideoId;
            card.imageUrl = r.mediaUrl || r.videoThumbnailUrl;
            card.leadAttribution = r.attribution || card.leadAttribution;
            card.pacingReason = undefined;
            cardUpgraded = true;
            upgraded++;
          }

          // Only a genuine 'empty' extends the backoff fully; flaky infra
          // (timeout / error / quota) retries sooner. A card that has used up
          // its attempts comes back on the slow terminal clock, not never.
          const fullBackoff = outcome === 'empty';
          const capped = attempts >= getMediaUpgradeMaxAttempts();
          // ADR-0019: a media-bearing incumbent that was not beaten returns
          // on the terminal recheck clock, so re-evaluation is periodic.
          const keptIncumbent = wasMediaBearing && !cardUpgraded;
          card.nextUpgradeAt =
            Date.now() +
            (capped || keptIncumbent
              ? getMediaTerminalRecheckMs()
              : upgradeBackoffMs(fullBackoff ? attempts : Math.max(0, attempts - 1)));
        })
      );
    }

    if (persist) {
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      persistCardsToArchive(batch).catch(() => {});
    } else {
      // Shadow run: the resolves happened (that is what we wanted to measure),
      // the cards go back exactly as they were.
      for (const snap of snapshot) Object.assign(snap.card, snap);
    }
    console.log(
      `[UpgradeWeakMedia] attempted ${batch.length}, upgraded ${upgraded}${persist ? '' : ' (shadow: nothing persisted)'}`
    );
    return { attempted: batch.length, upgraded };
  } catch (err) {
    console.error('[UpgradeWeakMedia] failed:', err);
    return { attempted: 0, upgraded: 0 };
  } finally {
    isUpgradingWeakMedia = false;
  }
}

/**
 * Fact-media backfill (docs/mixed-media.md §3.3 migration): pool cards
 * harvested before the consecutive-repeat dedupe rule shipped had every
 * gallery image stripped from all but the first fact (the old rule demoted
 * any repeat across the whole topic). This pass re-assigns archival images
 * to media-less facts from the article's in-article gallery — section/
 * keyword relevance first, then least-used cycling — while honoring the
 * consecutive-repeat rule against the rendered deck (hook, then facts).
 * Facts that already carry media are untouched. One action=parse request per
 * card, throttled; reports topics with no gallery (correct text-only).
 */
let isBackfillingFactMedia = false;

export async function backfillFactMedia(
  opts: { budget?: number; quiet?: boolean } = {}
): Promise<{ attempted: number; imagedFacts: number }> {
  if (isBackfillingFactMedia) return { attempted: 0, imagedFacts: 0 };
  // Separate switch from the hook upgrade pass (docs/media-fetching.md §7):
  // per-fact media is a different cost profile (one article parse per card) and
  // the gap engine does NOT cover pool cards, so this must be killable alone.
  if (!isMediaFactUpgradesEnabled()) return { attempted: 0, imagedFacts: 0 };
  isBackfillingFactMedia = true;
  try {
    const budget = opts.budget ?? 200; // full pool in one pass (archive is unbounded, docs/v2/phase_1)
    const log = (m: string) => {
      if (!opts.quiet) console.log(m);
    };

    // Media-less facts (image-less AND video-less), oldest cards first.
    const candidates = cardPool
      .filter(
        (c) =>
          (c.facts || []).some(
            (f) => !f.mediaUrl && !f.videoUrl && !f.youtubeVideoId
          )
      )
      .sort((a, b) => (a.addedAt || '').localeCompare(b.addedAt || ''))
      .slice(0, budget);

    if (candidates.length === 0) return { attempted: 0, imagedFacts: 0 };

    // Rendered media identity — mirrors TopicRow's getMediaKey (videoUrl >
    // yt: > mediaUrl) expanded into normalized variant keys.
    const keysOf = (mediaUrl?: string, videoUrl?: string, ytId?: string): Set<string> => {
      const id = videoUrl || (ytId ? `yt:${ytId}` : '') || mediaUrl || '';
      return new Set(extractMediaKeys(id));
    };

    let imagedFacts = 0;
    let cardsTouched = 0;
    // Cards whose article gallery came up short get ONE candidate search
    // (budgeted) instead of staying text-only for ever.
    let resolverBudget = Math.max(0, getMediaGapFactSlots() * 10);

    for (const card of candidates) {
      const cardCategory = card.metadata?.parentCategory || '';
      const articleMedia = await fetchArticleMedia(card.title, { limit: 24 });
      const gallery = galleryFromArticleMedia(articleMedia, card.imageUrl, {
        topicTitle: card.title,
        sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
      });
      // An empty in-article gallery is no longer "text-only is correct": the
      // candidate-search fallback below still gets a shot at the gaps.

      const facts = card.facts || [];
      let prevKeys = keysOf(
        card.imageUrl || card.videoThumbnailUrl,
        card.videoUrl,
        card.youtubeVideoId
      );
      const uses = new Map<number, number>();
      let changed = false;

      for (const fact of facts) {
        if (fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId) {
          prevKeys = keysOf(fact.mediaUrl, fact.videoUrl, fact.youtubeVideoId);
          continue;
        }

        const factTokens = tokenizeForMatching(`${fact.title} ${fact.text}`);
        let pick = -1;
        let pickScore = 0;

        // 1) Section match — the strongest relevance signal (same gate as
        //    assignFactMedia: ≥2 token overlap).
        gallery.forEach((img, gi) => {
          if (!img.section) return;
          const sectionTokens = tokenizeForMatching(img.section);
          const overlap = [...factTokens].filter((t) => sectionTokens.has(t)).length;
          if (overlap >= 2 && overlap > pickScore) {
            pickScore = overlap;
            pick = gi;
          }
        });

        // 2) Keyword match against filename/caption.
        if (pick < 0) {
          gallery.forEach((img, gi) => {
            const imgTokens = tokenizeForMatching(`${img.filename || ''} ${img.caption || ''}`);
            const overlap = [...factTokens].filter((t) => imgTokens.has(t)).length;
            if (overlap >= 2 && overlap > pickScore) {
              pickScore = overlap;
              pick = gi;
            }
          });
        }

        // A relevance match on the previous card's asset would be suppressed
        // at render time — fall through to cycling instead.
        if (pick >= 0 && extractMediaKeys(gallery[pick].url).some((k) => prevKeys.has(k))) {
          pick = -1;
        }

        // 3) Cycle the gallery (images only): least-used image, never the
        //    previous card's asset (TopicRow suppresses consecutive duplicates
        //    to text-only). Videos are never repeated across slides.
        if (pick < 0) {
          let bestCount = Infinity;
          gallery.forEach((img, gi) => {
            if (img.kind === 'video') return;
            if (extractMediaKeys(img.url).some((k) => prevKeys.has(k))) return;
            const n = uses.get(gi) ?? 0;
            if (n < bestCount) {
              bestCount = n;
              pick = gi;
            }
          });
        }

        if (pick >= 0) {
          const img = gallery[pick];
          fact.mediaUrl = img.url;
          fact.mediaType = 'image';
          fact.mediaTier = 4;
          fact.mediaSource = 'Wikimedia Commons';
          fact.mediaAttribution = img.attribution;
          fact.mediaCaption = img.caption;
          uses.set(pick, (uses.get(pick) ?? 0) + 1);
          imagedFacts++;
          changed = true;
        }
        // Assigned facts carry the picked image; unassigned facts render
        // text-only, which resets the adjacency run for the next fact.
        prevKeys = pick >= 0 ? new Set(extractMediaKeys(gallery[pick].url)) : new Set<string>();
      }

      if (changed) cardsTouched++;

      // V2 (docs/media-fetching.md): the article gallery is the cheapest
      // source, but it is frequently empty (short articles, every image
      // already spent on the hook, gated uploads). The old behaviour was
      // `continue` — a fact slide with no gallery image stayed text-only for
      // the life of the card. One ranked candidate search covers all of the
      // card's remaining gaps, and each pick is distinct from the deck.
      const stillEmpty = facts.filter((f) => !f.mediaUrl && !f.videoUrl && !f.youtubeVideoId);
      if (stillEmpty.length > 0 && resolverBudget > 0) {
        resolverBudget--;
        try {
          const used = new Set<string>();
          for (const u of [card.imageUrl, card.videoThumbnailUrl, card.videoUrl]) {
            if (u) for (const k of extractMediaKeys(u)) used.add(k);
          }
          for (const f of facts) {
            if (f.mediaUrl) for (const k of extractMediaKeys(f.mediaUrl)) used.add(k);
          }
          const { candidates: found } = await searchMediaCandidates(
            card.title,
            cardCategory,
            {
              mode: 'ingest',
              qid: card.qid,
              instanceOf: card.instanceOf,
              sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
              excludeKeys: [...used],
              contextText: stillEmpty
                .map((f) => `${f.title}. ${f.text}`)
                .join(' ')
                .slice(0, 2000),
            },
            stillEmpty.length + 2
          );
          let next = 0;
          for (const fact of stillEmpty) {
            const pick = found[next++];
            if (!pick) break;
            if (pick.kind === 'video') {
              fact.videoUrl = pick.url;
              fact.videoThumbnailUrl = pick.thumbnailUrl;
              fact.youtubeVideoId = pick.youtubeVideoId;
              fact.mediaType = 'video';
            } else {
              fact.mediaUrl = pick.thumbnailUrl || pick.url;
              fact.mediaType = 'image';
            }
            fact.mediaTier = pick.tier;
            fact.mediaSource = pick.source;
            fact.mediaAttribution = pick.attribution;
            imagedFacts++;
            changed = true;
          }
        } catch (err) {
          console.warn(
            `[FactMediaBackfill] candidate search failed for "${card.title}":`,
            (err as Error)?.message
          );
        }
      }

      // Final non-adjacent fallback: after distinct gallery images and the
      // multi-source candidate search, reuse the card's own hook/lead image on
      // non-adjacent empty slides so image-poor topics avoid long text-only runs.
      const fallbackLeadUrl =
        card.mediaType !== 'video' && card.imageUrl && !isMediaReported(card.imageUrl)
          ? card.imageUrl
          : undefined;
      if (fallbackLeadUrl) {
        let fbPrevKeys = keysOf(
          card.imageUrl || card.videoThumbnailUrl,
          card.videoUrl,
          card.youtubeVideoId
        );
        const leadKeys = extractMediaKeys(fallbackLeadUrl);
        for (const fact of facts) {
          if (fact.mediaUrl || fact.videoUrl || fact.youtubeVideoId) {
            fbPrevKeys = keysOf(fact.mediaUrl, fact.videoUrl, fact.youtubeVideoId);
            continue;
          }
          if (!leadKeys.some((k) => fbPrevKeys.has(k))) {
            fact.mediaUrl = fallbackLeadUrl;
            fact.mediaType = 'image';
            fact.mediaTier = card.mediaTier ?? 4;
            fact.mediaSource = card.mediaSource || 'Wikimedia Commons';
            fact.mediaAttribution = card.leadAttribution;
            imagedFacts++;
            changed = true;
            fbPrevKeys = new Set(leadKeys);
          } else {
            fbPrevKeys = new Set<string>();
          }
        }
      }

      if (changed) {
        log(
          `[FactMediaBackfill] ${card.title}: ${facts.filter((f) => f.mediaUrl || f.videoUrl || f.youtubeVideoId).length}/${facts.length} facts imaged`
        );
      }

      // Throttle action=parse calls (one per card) to stay well under
      // Wikimedia's burst limits.
      await new Promise((r) => setTimeout(r, 400));
    }

    if (cardsTouched > 0) {
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      // Mirror the filled deck into the permanent archive: an archive-served
      // copy of the same topic otherwise keeps rendering its old text-only
      // slides (docs/media-fetching.md).
      await persistCardsToArchive(candidates).catch((err) =>
        console.warn('[FactMediaBackfill] archive sync failed:', (err as Error)?.message)
      );
    }
    log(
      `[FactMediaBackfill] done: ${imagedFacts} facts imaged across ${cardsTouched}/${candidates.length} cards`
    );
    return { attempted: candidates.length, imagedFacts };
  } catch (err) {
    console.error('[FactMediaBackfill] failed:', err);
    return { attempted: 0, imagedFacts: 0 };
  } finally {
    isBackfillingFactMedia = false;
  }
}

/**
 * Pre-narrated-only refresh (docs/pre-narrated-sources-plan.md §5): the 6h
 * timer in server.ts calls this so APOD / DYK content rotates on the
 * PRD's cadence without re-running the full Wikipedia harvest. Dedupes
 * against the pool and persists. The pool is non-evicting (docs/v2/phase_1).
 */
let isRefreshingPreNarrated = false;

export async function refreshPreNarrated(): Promise<void> {
  if (isRefreshingPreNarrated) return;
  isRefreshingPreNarrated = true;
  try {
    const existingIds = new Set(cardPool.map((c) => c.id));
    const existingTitles = new Set(cardPool.map((c) => normalizeTopicKey(c.title)));
    // See the archive (docs/v2/phase_6) — same reason as refreshContentPool.
    for (const t of getArchiveStore().getActiveTopics()) {
      existingTitles.add(normalizeTopicKey(t.title));
    }
    const fresh = (await harvestPreNarrated(existingIds)).filter((c) => {
      const key = normalizeTopicKey(c.title);
      if (existingTitles.has(key)) return false;
      existingTitles.add(key);
      return true;
    });
    if (fresh.length > 0) {
      cardPool = [...cardPool, ...fresh];
      await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
      console.log(`[ContentPool] Pre-narrated refresh: +${fresh.length}. Total pool: ${cardPool.length}`);
      persistCardsToArchive(fresh)
        .then(() => dedupeArchiveAfterSync('pre_narrated'))
        .catch((err) => console.warn('[ContentPool] Archive pre-narrated sync notice:', err));
    }
  } catch (err) {
    console.error('[ContentPool] Pre-narrated refresh failed:', err);
  } finally {
    isRefreshingPreNarrated = false;
  }
}

/** The batch gate, injectable because the real one reads Wikidata and Wikipedia categories. */
export type TopicsSafetyAssess = (
  items: Array<{ title: string; text?: string; categories?: string[] }>,
  options: { strict: boolean }
) => Promise<Map<string, EligibilityResult & { signals: SafetySignals }>>;

/**
 * Whether a card's stored verdict was produced by the rules that are in force now.
 *
 * `SAFETY_SIGNALS_VERSION` exists so that changing the gate invalidates the verdicts the old
 * gate reached — the version is stamped on every card the app verifies. Comparing it here is
 * what makes a bump mean anything: without it, a card verified under a rule that no longer
 * exists is skipped by every later sweep, forever.
 */
export function isSafetyVerdictCurrent(card: RiffleCard): boolean {
  return (card.metadata?.safetySignalsVersion ?? 0) >= SAFETY_SIGNALS_VERSION;
}

/**
 * Pool safety sweep (V1 vision gap F-03).
 *
 * The pool predates the category probes, so its cards carry no safety signals
 * and a living-person biography ("Maher al-Assad") reached the feed from it.
 * This re-runs the SAME hydrated gate over every card the signals are missing
 * for, stamps what it learns back onto the card (so the feed can gate cheaply
 * afterwards), and drops the cards that fail — from the pool, the archive row
 * (soft-retired, so shared links still resolve to the retired landing) and the
 * JSON snapshot.
 *
 * A card is only skipped when its verdict is complete *and* current; a missing
 * verdict is never treated as a failure, so an outage leaves content alone rather
 * than deleting it.
 *
 * Network-bound and batched (20 titles per category call); runs in the
 * background at boot and from `npm run archive:safety`.
 */
export async function sweepPoolSafety(
  opts: { persist?: boolean; titles?: string[]; assess?: TopicsSafetyAssess } = {}
): Promise<{ inspected: number; verified: number; dropped: string[] }> {
  const wanted = opts.titles?.length ? new Set(opts.titles.map((t) => normalizeTopicKey(t))) : null;
  const stale = cardPool.filter(
    (c) =>
      (!wanted || wanted.has(normalizeTopicKey(c.title))) &&
      !(isSafetyVerdictCurrent(c) && c.metadata?.safetyVerified === true && (c.metadata?.categories?.length ?? 0) > 0)
  );
  if (stale.length === 0) return { inspected: 0, verified: 0, dropped: [] };

  const assess = opts.assess ?? assessTopicsSafety;
  const verdicts = await assess(
    stale.map((c) => ({
      title: c.title,
      text: c.hookSection?.rawText || '',
      categories: c.metadata?.categories,
    })),
    { strict: true }
  );

  const droppedKeys = new Set<string>();
  const droppedTitles: string[] = [];
  const stamped: RiffleCard[] = [];
  const verifiedCards = new Set<string>();
  for (const card of stale) {
    const v = verdicts.get(card.title.trim());
    if (!v) continue;
    if (!v.ok) {
      droppedKeys.add(normalizeTopicKey(card.title));
      droppedTitles.push(card.title.trim());
      console.warn(`[SafetySweep] Pool drop "${card.title}": ${v.reasons.join(', ')}`);
      continue;
    }
    card.metadata = {
      ...card.metadata,
      categories: v.signals.categories,
      safetyVerified: v.signals.categoriesComplete || v.signals.vitalityVerified,
      safetySignalsVersion: SAFETY_SIGNALS_VERSION,
      birthYear: v.signals.birthYear,
      deathYear: v.signals.deathYear,
      personEntity: v.signals.personEntity,
      vitalityVerified: v.signals.vitalityVerified,
    };
    if (v.contentNote) {
      card.contentNote = v.contentNote;
      card.metadata.contentNote = v.contentNote;
    }
    verifiedCards.add(normalizeTopicKey(card.title));
    stamped.push(card);
  }

  if (droppedKeys.size > 0) {
    cardPool = cardPool.filter((c) => !droppedKeys.has(normalizeTopicKey(c.title)));
    // Soft-retire the same titles in the archive: shared links keep working
    // (retired landing) but nothing is served from them again.
    const archive = getArchiveStore();
    for (const row of archive.getActiveTopics()) {
      if (droppedKeys.has(normalizeTopicKey(row.title))) {
        await archive.retireTopic(row.id).catch(() => {});
      }
    }
    invalidateServingIndex();
  }
  const verified = verifiedCards.size;
  if (opts.persist !== false && (droppedKeys.size > 0 || verified > 0)) {
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    // Only the cards whose signals just changed go back to the archive.
    if (stamped.length > 0) {
      await getArchiveStore()
        .upsertCards(stamped, { preserveDeck: true })
        .catch(() => {});
    }
  }
  console.log(
    `[SafetySweep] pool: inspected=${stale.length} verified=${verified} dropped=${droppedKeys.size}`
  );
  // Titles, not the pool's normalized keys: whoever reads this line is trying to work out
  // what stopped serving.
  return { inspected: stale.length, verified, dropped: droppedTitles };
}

/**
 * Returns all cards currently in the content pool
 */
export function getCardsInPool(): RiffleCard[] {
  return cardPool;
}

/** Exposed for unit tests to inject synthetic card pools safely. */
export function setCardsInPoolForTesting(cards: RiffleCard[]): void {
  cardPool = cards;
}

/**
 * Stored pool rows predate the media-slot rules and can carry a still in the
 * clip slot (`videoUrl: '…hqdefault.jpg'`). Cards are handed to the feed, the
 * share endpoint and the archive ingest from here, so clean the slots once at
 * the boundary instead of teaching every consumer about the bad shape.
 */
export function normalizeCardMediaSlots(card: RiffleCard): RiffleCard {
  const clean = (slot: RiffleCard | RiffleFact) =>
    isVideosEnabled() ? normalizeMediaSlots(slot) : stripVideoToStill(normalizeMediaSlots(slot));
  return {
    ...(clean(card) as RiffleCard),
    facts: (card.facts || []).map((fact) => clean(fact) as RiffleFact),
  };
}

/**
 * Look up a single card by its canonical id (docs/riffle-improvements.md
 * §4). Used to resolve shared deep-links (`/?t=<cardId>`) back to content and
 * to build link previews. Returns undefined if the card is not (currently) in
 * the pool — e.g. it was evicted by rotation.
 */
export function getCardById(cardId: string): RiffleCard | undefined {
  if (!cardId) return undefined;
  return cardPool.find((c) => c.id === cardId);
}

/**
 * Look up a current-version curated card by normalized title so live-topic
 * subsequent views can receive server-upgraded v2/AI decks.
 */
export function getCuratedCardByTitle(title: string): RiffleCard | undefined {
  const key = normalizeTopicKey(title);
  if (!key) return undefined;
  return cardPool.find(
    (c) =>
      normalizeTopicKey(c.title) === key &&
      (c.qualityVersion ?? 0) >= CURRENT_QUALITY_VERSION &&
      meetsMinFacts(c)
  );
}
/**
 * Background Live Topic Upgrade Queue (Decision 8 / §2.2.8):
 * Live client discovery uses the fast deterministic pipeline and signals the
 * server via POST /api/topics/curate. The server queues the article for full
 * HTML + optional AI curation in the background so future views get an
 * upgraded v2/AI-curated deck without blocking the browser or exposing keys.
 *
 * The queue is persisted to disk (like the media-gap queue): a free-plan
 * instance that sleeps or redeploys mid-upgrade would otherwise drop every
 * pending job silently, and a topic the reader never revisits would never be
 * re-signalled.
 */
interface LiveUpgradeJob {
  key: string;
  title: string;
  group: NarrativeGroup;
  category: string;
  attempts: number;
}

const MAX_LIVE_UPGRADE_ATTEMPTS = 3;
const LIVE_UPGRADE_QUEUE_FILE = path.resolve(DATA_DIR, 'liveTopicUpgrades.json');
const queuedLiveUpgrades = new Map<string, LiveUpgradeJob>();
/** Terminal for this process: upgraded OK, or attempts exhausted. */
const attemptedLiveUpgrades = new Set<string>();
let liveUpgradeDrainScheduled = false;
let liveUpgradePersistTimer: ReturnType<typeof setTimeout> | null = null;

export function persistLiveUpgradeQueue(): void {
  try {
    const queued = [...queuedLiveUpgrades.values()].slice(0, 200);
    fs.mkdirSync(path.dirname(LIVE_UPGRADE_QUEUE_FILE), { recursive: true });
    fs.writeFileSync(
      LIVE_UPGRADE_QUEUE_FILE,
      JSON.stringify({ savedAt: new Date().toISOString(), queued }, null, 2),
      'utf-8'
    );
  } catch {
    // Best-effort: a lost job is re-signalled by the next client visit.
  }
}

function scheduleLiveUpgradePersist(): void {
  if (liveUpgradePersistTimer) return;
  liveUpgradePersistTimer = setTimeout(() => {
    liveUpgradePersistTimer = null;
    persistLiveUpgradeQueue();
  }, 1000);
  liveUpgradePersistTimer.unref?.();
}

function scheduleLiveUpgradeDrain(delayMs = 2000): void {
  if (liveUpgradeDrainScheduled || queuedLiveUpgrades.size === 0) return;
  if (process.env.LIVE_UPGRADE_DRAIN === '0') return; // test seam: no network from queue
  liveUpgradeDrainScheduled = true;
  setTimeout(() => {
    liveUpgradeDrainScheduled = false;
    void drainLiveUpgradeQueue();
  }, delayMs).unref?.();
}

/** Sequential on purpose: parallel drains would burst the Gemini RPM limiter. */
async function drainLiveUpgradeQueue(): Promise<void> {
  for (const job of [...queuedLiveUpgrades.values()]) {
    await runLiveUpgradeJob(job);
  }
}

function markLiveUpgradeFailed(job: LiveUpgradeJob, why: string): void {
  if (job.attempts + 1 >= MAX_LIVE_UPGRADE_ATTEMPTS) {
    if (attemptedLiveUpgrades.size > 2000) attemptedLiveUpgrades.clear();
    attemptedLiveUpgrades.add(job.key);
    queuedLiveUpgrades.delete(job.key);
    console.warn(`[LiveUpgrade] Gave up on "${job.title}" after ${job.attempts + 1} attempts (${why}).`);
  } else {
    job.attempts += 1;
    queuedLiveUpgrades.set(job.key, job);
    // A 429 usually means daily quota, not a transient blip: wait long enough
    // for a reset window instead of burning the remaining attempts in minutes.
    scheduleLiveUpgradeDrain(30 * 60_000);
  }
  scheduleLiveUpgradePersist();
}

async function runLiveUpgradeJob(job: LiveUpgradeJob): Promise<void> {
  try {
    const upgraded = await fetchWikipediaCard(job.title, job.group, job.category);
    if (!upgraded || upgraded.facts.length < MIN_FACTS) {
      markLiveUpgradeFailed(job, upgraded ? 'too_few_facts' : 'harvest_failed');
      return;
    }
    const idx = cardPool.findIndex((c) => normalizeTopicKey(c.title) === job.key);
    // The pool can change between queueing and writing; the lock is re-checked
    // at the write itself rather than trusted from the decision above.
    if (idx >= 0 && isPipelineDeck(cardPool[idx])) {
      console.log(`[LiveUpgrade] Discarded harvest for "${job.title}": a deck took its place while we were fetching`);
      if (attemptedLiveUpgrades.size > 2000) attemptedLiveUpgrades.clear();
      attemptedLiveUpgrades.add(job.key);
      queuedLiveUpgrades.delete(job.key);
      scheduleLiveUpgradePersist();
      return;
    }
    if (idx >= 0) {
      cardPool[idx] = upgraded;
    } else {
      cardPool = [...cardPool, upgraded];
    }
    await fs.promises.mkdir(path.dirname(CONTENT_POOL_FILE), { recursive: true });
    await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(cardPool, null, 2), 'utf-8');
    persistCardsToArchive([upgraded]).catch(() => {});
    if (attemptedLiveUpgrades.size > 2000) attemptedLiveUpgrades.clear();
    attemptedLiveUpgrades.add(job.key);
    queuedLiveUpgrades.delete(job.key);
    console.log(`[LiveUpgrade] Upgraded "${upgraded.title}" to qualityVersion=${upgraded.qualityVersion}`);
  } catch (err) {
    console.warn(`[LiveUpgrade] Failed upgrading "${job.title}":`, (err as Error)?.message || err);
    markLiveUpgradeFailed(job, 'error');
    return;
  }
  scheduleLiveUpgradePersist();
}

/**
 * Boot restore (called from server.ts): re-arm pending upgrades lost to a
 * sleep/redeploy. Returns the number of jobs restored.
 */
export function restoreLiveTopicUpgradeQueue(): number {
  let jobs: LiveUpgradeJob[];
  try {
    const raw = JSON.parse(fs.readFileSync(LIVE_UPGRADE_QUEUE_FILE, 'utf-8')) as { queued?: LiveUpgradeJob[] };
    if (!Array.isArray(raw.queued)) return 0;
    jobs = raw.queued;
  } catch {
    return 0; // fresh install or corrupt file
  }
  let n = 0;
  for (const job of jobs) {
    if (!job?.title || !job.key) continue;
    if (queuedLiveUpgrades.has(job.key) || attemptedLiveUpgrades.has(job.key)) continue;
    if (job.attempts >= MAX_LIVE_UPGRADE_ATTEMPTS) {
      attemptedLiveUpgrades.add(job.key);
      continue;
    }
    queuedLiveUpgrades.set(job.key, { ...job, attempts: job.attempts || 0 });
    n += 1;
    if (queuedLiveUpgrades.size >= 200) break;
  }
  if (n > 0) {
    console.log(`[LiveUpgrade] restored ${n} queued upgrade(s) from disk.`);
    scheduleLiveUpgradeDrain(5000);
  }
  return n;
}

/** Test/ops seam: how many upgrades are pending right now. */
export function getLiveUpgradeQueueDepth(): number {
  return queuedLiveUpgrades.size;
}

export function queueLiveTopicUpgrade(
  title: string,
  category?: string
): { queued: boolean; reason?: string } {
  const cleanTitle = (title || '').trim();
  const key = normalizeTopicKey(cleanTitle);
  if (!key) return { queued: false, reason: 'invalid_title' };

  const existing = cardPool.find((c) => normalizeTopicKey(c.title) === key);
  // Checked before anything else, so a deck-owned topic never spends a Wikipedia
  // harvest on a card that is not allowed to land.
  if (isPipelineDeck(existing)) {
    console.log(`[LiveUpgrade] Skipped "${cleanTitle}": a pipeline deck serves it`);
    return { queued: false, reason: 'pipeline_deck' };
  }
  if (
    existing &&
    (existing.qualityVersion ?? 0) >= CURRENT_QUALITY_VERSION &&
    existing.facts.length >= MIN_FACTS
  ) {
    return { queued: false, reason: 'already_current' };
  }

  if (queuedLiveUpgrades.has(key)) return { queued: false, reason: 'already_queued' };
  if (attemptedLiveUpgrades.has(key)) return { queued: false, reason: 'already_attempted' };

  const group = resolveNarrativeGroup(category);
  queuedLiveUpgrades.set(key, { key, title: cleanTitle, group, category: category || group, attempts: 0 });
  scheduleLiveUpgradePersist();
  scheduleLiveUpgradeDrain();

  return { queued: true };
}

function resolveNarrativeGroup(category?: string): NarrativeGroup {
  if (!category) return 'HISTORICAL_MYSTERY';
  const normalized = category.trim().toUpperCase().replace(/\s+/g, '_');
  if ((NARRATIVE_GROUPS as readonly string[]).includes(normalized)) {
    return normalized as NarrativeGroup;
  }
  if (/bio|person|people|death|impostor|hermit/i.test(category)) return 'BIOGRAPHICAL_INTRIGUE';
  if (/scien|astronom|physic|biolog|chem|space|phenomenon/i.test(category)) return 'SCIENTIFIC_PHENOMENON';
  if (/cultur|lore|myth|art|folklore|misconception/i.test(category)) return 'CULTURAL_LORE';
  return 'HISTORICAL_MYSTERY';
}


/**
 * Chapter hydration for pool topics (docs/v2/phase_4 task 4):
 * Extracts and persists post-deck Wikipedia chapters for any English Wikipedia
 * pool card missing rows in `topic_chapters`, both in background after boot
 * and on-demand if requested before background hydration reaches that card.
 */
const attemptedChapterHydrationIds = new Set<string>();
const inFlightChapterHydrations = new Map<string, Promise<number>>();
let isHydratingChapters = false;

function wikipediaTitleFromCard(card: RiffleCard): string | null {
  if (isVerbatimCard(card)) return null;
  const sourceUrl = card.sourceUrl || '';
  if (sourceUrl) {
    const match = sourceUrl.match(/^https?:\/\/en\.wikipedia\.org\/wiki\/([^#?]+)/i);
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]).replace(/_/g, ' ');
    } catch {
      return match[1].replace(/_/g, ' ');
    }
  }
  return card.metadata?.sourceName === 'en-wiki' || !card.metadata?.sourceName
    ? card.title
    : null;
}

async function extractAndStoreChaptersForCard(card: RiffleCard): Promise<number> {
  const existing = inFlightChapterHydrations.get(card.id);
  if (existing) return existing;

  const task = (async () => {
    try {
      const archive = getArchiveStore();
      const count = archive.getTopicChapterCount(card.id);
      if (count > 0) return count;

      const pageTitle = wikipediaTitleFromCard(card);
      if (!pageTitle) return 0;

      if (attemptedChapterHydrationIds.size > 5000) attemptedChapterHydrationIds.clear();
      attemptedChapterHydrationIds.add(card.id);

      const { html } = await fetchArticleHtml(pageTitle);
      if (!html) return 0;

      const htmlCandidates = extractParagraphsFromMediaWikiHtml(html, card.title, 'wikipedia_html');
      if (htmlCandidates.length === 0) return 0;

      const built = buildArticleChapters(htmlCandidates, deckTextsFromFacts(card.facts || []), {
        articleTitle: card.title,
      });
      if (built.length === 0) return 0;

      if (!archive.getTopic(card.id)) {
        await persistCardsToArchive([card]);
      }

      return await archive.insertChapters(
        built.map((ch) => ({
          topicId: card.id,
          chapterIndex: ch.chapterIndex,
          sectionTitle: ch.sectionTitle,
          passages: ch.passages,
          mediaUrl: null,
          mediaType: null,
          mediaAttribution: null,
        }))
      );
    } catch (err) {
      console.warn(
        `[Chapters] Hydration failed for "${card.title}":`,
        err instanceof Error ? err.message : String(err)
      );
      return 0;
    } finally {
      inFlightChapterHydrations.delete(card.id);
    }
  })();

  inFlightChapterHydrations.set(card.id, task);
  return task;
}

export async function ensureChaptersForTopic(topicId: string): Promise<number> {
  if (!topicId || attemptedChapterHydrationIds.has(topicId)) return 0;
  const archive = getArchiveStore();
  const count = archive.getTopicChapterCount(topicId);
  if (count > 0) return count;

  const card = getCardById(topicId) || (await archive.getTopicCardPayload(topicId));
  if (!card) return 0;
  return extractAndStoreChaptersForCard(card);
}

export async function hydratePoolChapters(limitPerPass = 60): Promise<{ hydrated: number; attempted: number }> {
  if (isHydratingChapters) return { hydrated: 0, attempted: 0 };
  isHydratingChapters = true;
  let hydrated = 0;
  let attempted = 0;

  try {
    const archive = getArchiveStore();
    for (const card of cardPool) {
      if (attempted >= limitPerPass) break;
      if (archive.getTopicChapterCount(card.id) > 0) continue;
      if (attemptedChapterHydrationIds.has(card.id)) continue;
      if (!wikipediaTitleFromCard(card)) continue;

      attempted += 1;
      const inserted = await extractAndStoreChaptersForCard(card);
      if (inserted > 0) hydrated += 1;

      await new Promise((r) => setTimeout(r, 250));
    }

    if (attempted > 0) {
      console.log(`[Chapters] Pool hydration finished: ${hydrated}/${attempted} topic(s) yielded chapters.`);
    }
  } finally {
    isHydratingChapters = false;
  }

  return { hydrated, attempted };
}

/**
 * Get pool statistics
 */
export function getPoolStats(): {
  totalCards: number;
  byNarrativeGroup: Record<string, number>;
  byQualityVersion: Record<string, number>;
  isRefreshing: boolean;
} {
  const byNarrativeGroup: Record<string, number> = {};
  const byQualityVersion: Record<string, number> = {};
  for (const card of cardPool) {
    const group = card.metadata.narrativeGroup || 'UNKNOWN';
    byNarrativeGroup[group] = (byNarrativeGroup[group] || 0) + 1;
    const vKey = `v${card.qualityVersion ?? 1}`;
    byQualityVersion[vKey] = (byQualityVersion[vKey] || 0) + 1;
  }
  return {
    totalCards: cardPool.length,
    byNarrativeGroup,
    byQualityVersion,
    isRefreshing,
  };
}
