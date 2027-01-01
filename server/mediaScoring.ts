/**
 * Unified media scoring, hard gates, and interestingness filters
 * (specs/tech-architecture/media-video-policy.md Phase 2.3, Phase 4, Phase 6.2).
 *
 * Every source adapter returns raw MediaCandidate[]; this module is the ONE
 * place that (a) applies the hard safety gates (license, kind-specific
 * resolution floor, dead/reported, commercial), (b) computes the interestingness
 * ("visual") feature, and (c) scores candidates cross-tier so a high-quality,
 * highly relevant image can beat a weak video.
 */

import { MediaCandidate, MediaRejectionReason, TopicProfile } from './types.js';
import { nameCoverage, passesDisambiguatorGate, passesVideoDisambiguatorGate, singularize, tokenizeTopic } from './mediaQuery.js';
import { isMediaReported } from './reportedMediaStore.js';
import { getFailedUrls } from './mediaFailureLog.js';
import { getAssetIndexAdjustment } from './mediaIndex.js';
import { classifyUnsafeMedia } from './mediaQualityFilters.js';

export { classifyUnsafeMedia };

// ---------------------------------------------------------------------------
// License normalization (Phase 6.0 shared)
// ---------------------------------------------------------------------------

export interface LicenseInfo {
  ok: boolean;
  spdx: string;
  attributionRequired: boolean;
  /** The license is not permissive, but the source explicitly allows
   *  embedding (e.g. a standard-licensed YouTube video). Only videos may
   *  rely on this, and only when `MEDIA_VIDEO_LICENSE_MODE` allows it. */
  embeddable: boolean;
}

/**
 * Maps a free-form license string (Commons extmetadata, Openverse
 * `license`, Internet Archive `licenseurl`, LoC rights statement, ...) to a
 * normalized verdict. Unknown licenses are rejected (allowlist policy).
 */
export function normalizeLicense(raw?: string | null): LicenseInfo {
  const s = (raw || '').trim();
  // "Embeddable" is a distinct verdict from "permissive": the source allows
  // embedding but the license is not CC/PD (the YouTube adapter labels its
  // non-CC picks this way). Videos may use it when relaxed (see
  // videoLicenseMode); images never do.
  const embeddable = /embed/i.test(s);
  if (!s) return { ok: false, spdx: 'unknown', attributionRequired: true, embeddable: false };
  if (/public domain|cc0|pdm/i.test(s)) return { ok: true, spdx: 'CC0', attributionRequired: false, embeddable };
  if (/cc by-sa|cc-by-sa/i.test(s)) return { ok: true, spdx: 'CC-BY-SA', attributionRequired: true, embeddable };
  if (/cc by|cc-by/i.test(s)) return { ok: true, spdx: 'CC-BY', attributionRequired: true, embeddable };
  if (/gfdl|gnu free/i.test(s)) return { ok: true, spdx: 'GFDL', attributionRequired: true, embeddable };
  if (/open (gl|database|data)/i.test(s)) return { ok: true, spdx: 'OGL', attributionRequired: true, embeddable };
  if (/cc by-nc|cc-by-nc|noncommercial|non-commercial/i.test(s)) {
    // Non-commercial licenses: allowed for the feed (non-commercial product)
    // but flagged so attribution can note the restriction.
    return { ok: true, spdx: s.slice(0, 40), attributionRequired: true, embeddable };
  }
  if (/(?<!non-)(?<!non)\bcc\b|creative commons/i.test(s)) {
    // Bare "CC" / "Creative Commons" (e.g. the YouTube adapter's CC label)
    // is permissive. (Previously this fell through to reject, which silently
    // killed every YouTube candidate at the gate.)
    return { ok: true, spdx: 'CC', attributionRequired: true, embeddable };
  }
  if (/pixabay/i.test(s)) {
    // The Pixabay Content License is permissive (free for commercial use,
    // attribution appreciated) — every Pixabay hit passes.
    return { ok: true, spdx: 'Pixabay', attributionRequired: true, embeddable: true };
  }
  if (/copyright|all rights reserved|fair use|fair-use/i.test(s)) {
    return { ok: false, spdx: s.slice(0, 40), attributionRequired: true, embeddable };
  }
  return { ok: false, spdx: s.slice(0, 40), attributionRequired: true, embeddable };
}

/**
 * License policy for VIDEOS (specs/tech-architecture/media-video-policy.md):
 * CC-only video mode was removed because CC-filtered videos were consistently
 * irrelevant. Videos are judged on relevance and embeddability; images are
 * always held to the strict allowlist.
 */
export function videoLicenseMode(): 'embeddable' {
  return 'embeddable';
}

// ---------------------------------------------------------------------------
// Kind-specific resolution floors (Phase 4)
// ---------------------------------------------------------------------------

function num(key: string, dflt: number): number {
  const raw = process.env[key];
  const parsed = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : dflt;
}

/** Images: 800x600 floor (existing behavior). Videos: 640x360 (looser — the
 *  viewer renders low-res video with a blurred-fill background). */
export function meetsKindFloor(
  kind: 'video' | 'image',
  width?: number,
  height?: number
): boolean {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return true; // unknown dimensions pass; client shield is the backstop
  if (kind === 'image') {
    return w >= num('MIN_MEDIA_WIDTH', 800) && h >= num('MIN_MEDIA_HEIGHT', 600);
  }
  return w >= num('MIN_VIDEO_WIDTH', 640) && h >= num('MIN_VIDEO_HEIGHT', 360);
}

// ---------------------------------------------------------------------------
// Interestingness ("visual") feature (Phase 4)
// ---------------------------------------------------------------------------

/**
 * Filename/category blocklist for uninteresting media: logos, flags, maps,
 * coats of arms, signatures, diagrams, charts, icons, locator maps, stubs.
 */
const VISUAL_BLOCKLIST =
  /(logo|flag|coat of arms|crest|emblem|signature|diagram|chart|map|locator|icon|schematic|table|timeline|infobox|stub|placeholder|silhouette|portrait of|seal of|banner|badge)/i;

/** Commons quality signals (Phase 4 "Quality tags"). */
const QUALITY_TAG_BOOST = /(featured picture|quality image|valued image|featured article)/i;

/**
 * Computes the 0..1 "visual" interestingness feature from what we know
 * without downloading the asset: MIME type, aspect ratio, pixel count,
 * filename/category blocklist, and Commons quality tags.
 */
export function computeVisualScore(c: MediaCandidate): number {
  let score = 0.5; // neutral prior

  // MIME / extension penalties (Phase 4: penalize SVG, PNG diagrams, GIF)
  const url = c.url.toLowerCase();
  if (/\.(svg|gif)(\?|$)/.test(url) || c.categories?.some((x) => /svg/i.test(x))) score -= 0.25;
  if (c.kind === 'image' && /\.(png)(\?|$)/.test(url) && VISUAL_BLOCKLIST.test(`${c.title} ${c.description || ''}`)) score -= 0.15;

  // Aspect ratio: prefer landscape 1.2–2.0 for full-bleed cards
  const w = Number(c.width) || 0;
  const h = Number(c.height) || 0;
  if (w && h) {
    const ar = w / h;
    if (ar >= 1.2 && ar <= 2.0) score += 0.15;
    else if (ar < 0.8) score -= 0.2; // portrait fights the full-bleed frame
    else if (ar > 2.5) score -= 0.1;
    // Pixel count
    const px = w * h;
    if (px >= 4_000_000) score += 0.1;
    else if (px < 300_000) score -= 0.15;
  }

  // Blocklist: logo/flag/map/diagram etc. — the main "interestingness" failure
  if (VISUAL_BLOCKLIST.test(`${c.title} ${c.description || ''} ${(c.categories || []).join(' ')}`)) {
    score -= 0.45;
  }

  // Quality tags boost (Featured pictures / Quality images / Valued images)
  if (QUALITY_TAG_BOOST.test(`${c.description || ''} ${(c.categories || []).join(' ')}`)) score += 0.2;

  // Video: target-driven duration ladder (media-video-policy.md R2) — the
  // hard 300 s rule is gone; penalties scale with the card-friendly target
  // and the two penalty bands never stack.
  if (c.kind === 'video' && c.durationSec) {
    const target = videoCardTargetS();
    if (c.durationSec <= 90) score += 0.1;
    if (c.durationSec > target * 2) score -= 0.2;
    else if (c.durationSec > target) score -= 0.1;
  }

  return Math.max(0, Math.min(1, score));
}

// ---------------------------------------------------------------------------
// Hard gates (Phase 6.2: applied identically to every adapter)
// ---------------------------------------------------------------------------

export interface GateResult {
  ok: boolean;
  reason?: MediaRejectionReason;
}

/**
 * The canonical video duration cap (media-video-policy.md R1, §3A):
 * MEDIA_VIDEO_MAX_DURATION_S is canonical; YOUTUBE_MAX_DURATION_S is a
 * deprecated fallback alias kept so existing deployments keep working. One
 * helper owns the alias semantics so no module drifts (e.g. an adapter
 * pre-filter reading a different cap than the choke point enforces).
 */
export function videoMaxDurationS(): number {
  const canonical = process.env.MEDIA_VIDEO_MAX_DURATION_S;
  if (canonical !== undefined && canonical !== '') {
    const parsed = Number(canonical);
    if (Number.isFinite(parsed)) return parsed;
  }
  return num('YOUTUBE_MAX_DURATION_S', 600);
}

/**
 * The card-friendly target window (media-video-policy.md R2): videos longer
 * than this are eligible but score-penalized, and YouTube embeds get a trim
 * window. Default 120 s.
 */
export function videoCardTargetS(): number {
  return num('MEDIA_VIDEO_CARD_TARGET_S', 120);
}

/**
 * Shared video-duration verdict used by passHardGates AND the asset-index read
 * path (lookupIndexedAsset). Strict (media-video-policy.md R1, decided
 * 2026-12-09): a video is allowed only with a KNOWN duration at or below the
 * cap. Non-video kinds fail open — images rarely carry durationSec, and
 * legacy index rows may lack `kind`, so only kind === 'video' is gated.
 */
export function isVideoDurationAllowed(kind: MediaCandidate['kind'], durationSec?: number): boolean {
  if (kind !== 'video') return true;
  return durationSec !== undefined && durationSec <= videoMaxDurationS();
}

/**
 * The card-friendly embed start window (media-video-policy.md R2): videos
 * over 2 minutes play a 10%-in slice, leaving at least 90 s of runway.
 * Shared so the YouTube adapter and the resolver's winner path (which may
 * pick a curated/cheap video the adapter never saw) agree on one rule.
 */
export function cardFriendlyStartSec(durationSec?: number): number | undefined {
  if (durationSec === undefined || !Number.isFinite(durationSec) || durationSec <= 120) return undefined;
  return Math.min(Math.round(durationSec * 0.1), durationSec - 90);
}

/**
 * Minimum pixel floor for harvested media (preNarrated's historical check).
 * Both dimensions must meet the floor; unknown dimensions pass (the client
 * shield is the backstop). Kept at its historical semantics.
 */
export function meetsQualityThreshold(info: { width?: number; height?: number }): boolean {
  const w = Number(info?.width) || 0;
  const h = Number(info?.height) || 0;
  if (!w || !h) return true;
  return w >= num('MIN_MEDIA_WIDTH', 800) && h >= num('MIN_MEDIA_HEIGHT', 600);
}

/**
 * Candidates whose provenance ties them directly to the subject's own
 * Wikipedia article or Wikidata entity (P18/P10). Exempt from open-search
 * disambiguator filtering and allowed to retain their higher relevance prior.
 */
export function isTrustedCandidate(c: MediaCandidate): boolean {
  return (
    c.source === 'wikipedia' ||
    c.provenance?.query === 'entity' ||
    c.provenance?.query === 'article-gallery'
  );
}

/**
 * True when a topic is inherently ambiguous for open video search: either it
 * carries a meaningful parenthetical disambiguator ("Aurora (aircraft)") or its
 * clean name reduces to a single token ("Aurora").
 */
export function isAmbiguousVideoTopic(topic: { tokens: string[]; disambiguator?: string }): boolean {
  const hasDisamb = Boolean(topic.disambiguator && tokenizeTopic(topic.disambiguator).length > 0);
  return hasDisamb || topic.tokens.length <= 1;
}

/**
 * Detects a competing multi-word phrase in a non-trusted video's title for a
 * single-token clean title (e.g. "Aurora Borealis from an aircraft" for topic
 * "Aurora (aircraft)"): returns true when `<clean>` is immediately followed
 * by a non-stopword token absent from both the disambiguator and the summary.
 */
export function hasAdjacentSenseConflict(
  candidateTitle: string,
  topic: { tokens: string[]; disambiguator?: string; summary?: string }
): boolean {
  if (topic.tokens.length !== 1 || !topic.summary) return false;
  const summaryTokens = tokenizeTopic(topic.summary);
  if (summaryTokens.length < 3) return false;
  const allowed = new Set<string>([
    ...summaryTokens,
    ...summaryTokens.map(singularize),
    ...topic.tokens,
    ...(topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []),
    ...(topic.disambiguator ? tokenizeTopic(topic.disambiguator).map(singularize) : []),
  ]);
  const cleanTok = topic.tokens[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalizedTitle = candidateTitle
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const re = new RegExp(`\\b${cleanTok}\\s+([a-z0-9]+)\\b`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalizedTitle)) !== null) {
    const nextTokens = tokenizeTopic(m[1]);
    if (nextTokens.length === 0) continue; // stopword or short glue word
    const next = nextTokens[0];
    if (!allowed.has(next) && !allowed.has(singularize(next))) {
      return true;
    }
  }
  return false;
}

/**
 * Applies the shared hard gates to a candidate. `deadUrls` may be passed in
 * to reuse a single snapshot per resolution (the in-memory failure log).
 */
export function passHardGates(
  c: MediaCandidate,
  opts: {
    deadUrls?: Set<string>;
    blockCommercial?: boolean;
    topicTitle?: string;
    topicTokens?: string[];
    disambiguator?: string;
    topicSummary?: string;
    sensitiveSubject?: boolean;
  } = {}
): GateResult {
  const dead = opts.deadUrls ?? getFailedUrls();
  for (const key of c.keys) {
    if (dead.has(key) || isMediaReported(key)) {
      return { ok: false, reason: isMediaReported(key) ? 'reported' : 'dead' };
    }
  }
  const unsafe = classifyUnsafeMedia({
    url: c.url,
    title: c.title,
    description: c.description,
    categories: c.categories,
    topicTitle: opts.topicTitle,
    sensitiveSubject: opts.sensitiveSubject,
  });
  if (unsafe === 'graphic') return { ok: false, reason: 'blocked' };
  if (unsafe === 'non_subject') return { ok: false, reason: 'visual' };
  const lic = normalizeLicense(c.license);
  const embeddableVideoOk =
    c.kind === 'video' && lic.embeddable && videoLicenseMode() === 'embeddable';
  if (!lic.ok && !embeddableVideoOk) return { ok: false, reason: 'license' };
  if (!meetsKindFloor(c.kind, c.width, c.height)) return { ok: false, reason: 'resolution' };
  if (!isVideoDurationAllowed(c.kind, c.durationSec)) {
    return { ok: false, reason: 'duration' };
  }
  // Enforce parenthetical disambiguator (e.g. "The Chase (Doctor Who)") on
  // all non-trusted search candidates at the single choke point so bare-name
  // collisions ("Abergavenny Steeple Chase") cannot slip through any adapter.
  if (!isTrustedCandidate(c)) {
    const titleAndCats = `${c.title} ${(c.categories || []).join(' ')}`;
    const text = `${titleAndCats} ${c.description || ''}`;
    if (opts.disambiguator) {
      if (c.kind === 'video') {
        // For videos, require the disambiguator strictly in title/categories
        // rather than free-form descriptions (where phrases like "shot from an
        // aircraft" let Aurora Borealis clips pass as "Aurora (aircraft)") or
        // partial 1-of-2 matches (where "Doctor's Stabbing" matched "Doctor Who").
        if (!passesVideoDisambiguatorGate(opts.disambiguator, titleAndCats)) {
          return { ok: false, reason: 'relevance_name' };
        }
      } else {
        const disambTokens = tokenizeTopic(opts.disambiguator);
        if (disambTokens.length > 0) {
          const { matchedDisamb } = nameCoverage(text, [], disambTokens);
          if (!passesDisambiguatorGate(disambTokens, matchedDisamb)) {
            return { ok: false, reason: 'relevance_name' };
          }
        }
      }
    }
    // For non-trusted videos, require topic-name coverage against title and
    // categories rather than sprawling description essays where unrelated words
    // scattered paragraphs apart hit 100% coverage (e.g. "Limbo of the Lost"
    // matching a Mumbai slum demolition essay containing "limbo" and "lost").
    if (c.kind === 'video' && opts.topicTokens && opts.topicTokens.length >= 2 && opts.topicTokens.length <= 4) {
      const { coverage } = nameCoverage(titleAndCats, opts.topicTokens);
      if (coverage < 0.75) {
        return { ok: false, reason: 'relevance_name' };
      }
    }
    if (c.kind === 'video' && opts.topicTokens && opts.topicTokens.length >= 5) {
      const { coverage } = nameCoverage(titleAndCats, opts.topicTokens);
      if (coverage < 0.5) {
        return { ok: false, reason: 'relevance_name' };
      }
    }
    // For single-token titles (e.g. "Aurora", "Aurora (aircraft)"), matching the
    // single noun is trivially satisfied by unrelated homographs. Require full
    // coverage of that token in title/categories AND at least one context word
    // from the summary (excluding the clean title token itself) when a summary
    // is available.
    if (c.kind === 'video' && opts.topicTokens && opts.topicTokens.length === 1) {
      const { coverage } = nameCoverage(titleAndCats, opts.topicTokens);
      if (coverage < 1) {
        return { ok: false, reason: 'relevance_name' };
      }
      if (opts.topicSummary) {
        const cleanSet = new Set([...opts.topicTokens, ...opts.topicTokens.map(singularize)]);
        const contextTokens = tokenizeTopic(opts.topicSummary).filter(
          (t) => !cleanSet.has(t) && !cleanSet.has(singularize(t))
        );
        if (contextTokens.length >= 2) {
          const candSet = new Set(tokenizeTopic(text));
          const hasContext = contextTokens.some((t) => candSet.has(t) || candSet.has(singularize(t)));
          if (!hasContext) {
            return { ok: false, reason: 'relevance_name' };
          }
        }
      }
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Cross-tier scoring (Phase 2.3)
// ---------------------------------------------------------------------------

export interface ScoringWeights {
  relevance: number;
  quality: number;
  visual: number;
  kindBonus: number; // mild video preference
}

export function getScoringWeights(): ScoringWeights {
  const num2 = (k: string, d: number) => {
    const raw = process.env[k];
    const p = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(p) ? p : d;
  };
  return {
    relevance: num2('MEDIA_WEIGHT_RELEVANCE', 0.5),
    quality: num2('MEDIA_WEIGHT_QUALITY', 0.2),
    visual: num2('MEDIA_WEIGHT_VISUAL', 0.2),
    kindBonus: num2('MEDIA_WEIGHT_KIND_BONUS', 0.1),
  };
}

/**
 * `scoreCandidate(c, topic)` = wR·relevance + wQ·quality + wV·visual +
 * wK·kindBonus. A video gets the kind bonus, but a high-relevance,
 * high-visual image can still beat a weak video (the weights are tuned on
 * the regression set, not hardcoded to "video always wins").
 */
export function scoreCandidate(c: MediaCandidate, topic: TopicProfile, weights?: ScoringWeights): number {
  const w = weights ?? getScoringWeights();
  const relevanceText =
    c.kind === 'video' && !isTrustedCandidate(c)
      ? `${c.title} ${(c.categories || []).join(' ')}`
      : `${c.title} ${c.description || ''} ${(c.categories || []).join(' ')}`;
  const { coverage, bonus } = nameCoverage(
    relevanceText,
    topic.tokens,
    topic.disambiguator ? tokenizeTopic(topic.disambiguator) : []
  );
  const computedRelevance = Math.min(1, coverage + bonus);
  const relevance = isTrustedCandidate(c)
    ? Math.max(c.features.relevance ?? 0, computedRelevance)
    : computedRelevance;
  const visual = c.features.visual ?? computeVisualScore(c);
  const kind = c.kind === 'video' ? w.kindBonus : 0;
  // Generic stock-footage clips (Pixabay) should lose to real subject photos
  // or archival media when both exist, while still filling otherwise barren slots.
  const stockPenalty = c.source === 'pixabay' && c.kind === 'video' ? 0.25 : 0;
  return Math.max(
    0,
    w.relevance * relevance + w.quality * (c.features.quality ?? 0) + w.visual * visual + kind - stockPenalty
  );
}

/**
 * Semantic relevance judge (Phase 2.4, flagged via MEDIA_FLAG_SEMANTIC_JUDGE):
 * cheap embedding-style similarity between the candidate text and the article
 * summary using a bag-of-tokens cosine. No network, no LLM — the LLM
 * borderline check is a later extension. Cached by (topic, assetKey).
 */
const judgeCache = new Map<string, number>();

export function semanticRelevance(candidate: MediaCandidate, topic: TopicProfile): number {
  const text = `${candidate.title} ${candidate.description || ''} ${(candidate.categories || []).join(' ')}`;
  const cacheKey = `${topic.title}\u0000${candidate.keys[0] || candidate.url}`;
  const cached = judgeCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (judgeCache.size > 4000) judgeCache.clear();

  const summary = topic.summary || '';
  const allSummaryTokens = tokenizeTopic(summary);
  const titleSet = new Set([...topic.tokens, ...topic.tokens.map(singularize)]);
  const contextOnlyTokens = allSummaryTokens.filter(
    (t) => !titleSet.has(t) && !titleSet.has(singularize(t))
  );
  // Exclude the bare clean title tokens when context words exist so echoing a
  // homograph like "aurora" does not fake summary similarity.
  const summaryTokens = contextOnlyTokens.length >= 3 ? contextOnlyTokens : allSummaryTokens;
  if (summaryTokens.length < 3) {
    judgeCache.set(cacheKey, 0);
    return 0; // not enough context to judge
  }
  const candTokens = tokenizeTopic(text);
  if (candTokens.length === 0) {
    judgeCache.set(cacheKey, 0);
    return 0;
  }
  let dot = 0;
  const a = new Map<string, number>();
  const b = new Map<string, number>();
  for (const t of summaryTokens) a.set(t, (a.get(t) || 0) + 1);
  for (const t of candTokens) b.set(t, (b.get(t) || 0) + 1);
  for (const [t, n] of a) {
    const m = b.get(singularize(t)) ?? b.get(t);
    if (m) dot += n * m;
  }
  const mag = (m: Map<string, number>) => Math.sqrt([...m.values()].reduce((s, n) => s + n * n, 0));
  const sim = dot / (mag(a) * mag(b) || 1);
  judgeCache.set(cacheKey, sim);
  return sim;
}

export function isSemanticJudgeEnabled(): boolean {
  return (process.env.MEDIA_FLAG_SEMANTIC_JUDGE ?? 'false').toLowerCase() !== 'false';
}

function semanticSimFloor(): number {
  return num('MEDIA_SEMANTIC_SIM_FLOOR', 0.08);
}

/**
 * Applies the semantic judge to the top K candidates: demotes (does not hard-
 * reject) candidates whose summary similarity is either below the absolute
 * similarity floor (so an all-off-topic pool like 5 aurora borealis clips is
 * still penalized) or far below the median, so a same-name-different-thing
 * asset with a good name match loses its ranking.
 */
export function applySemanticJudge(
  candidates: GatedCandidate[],
  topic: TopicProfile,
  k = 5
): GatedCandidate[] {
  if (!isSemanticJudgeEnabled() || !topic.summary) return candidates;
  if (tokenizeTopic(topic.summary).length < 3) return candidates;
  const top = [...candidates].sort((a, b) => b.score - a.score).slice(0, k);
  const sims = top.map((c) => semanticRelevance(c, topic));
  const median = [...sims].sort((a, b) => a - b)[Math.floor(sims.length / 2)] ?? 0;
  const absFloor = semanticSimFloor();
  return candidates.map((c) => {
    const idx = top.indexOf(c);
    if (idx === -1) return c;
    if (isTrustedCandidate(c)) return c;
    const sim = sims[idx];
    // Absolute floor catches homogeneous off-topic pools where median is also ~0.
    let penalty = sim < absFloor ? (c.kind === 'video' ? 0.35 : 0.25) : 0;
    // Relative check demotes outliers far below a topical median.
    if (penalty === 0) {
      penalty = sim < median * 0.5 ? 0.25 : sim < median * 0.75 ? 0.1 : 0;
    }
    return penalty > 0 ? { ...c, score: c.score - penalty } : c;
  });
}

// ---------------------------------------------------------------------------
// Convenience: gate + score a raw candidate list
// ---------------------------------------------------------------------------

export interface GatedCandidate extends MediaCandidate {
  score: number;
}

/**
 * The single choke point for every adapter's output: hard gates, visual
 * feature fill-in, cross-tier scoring, and the (flagged) semantic judge.
 * Returns candidates sorted best-first.
 */
export function gateAndScore(
  candidates: MediaCandidate[],
  topic: TopicProfile,
  opts: { deadUrls?: Set<string>; blockCommercial?: boolean; judge?: boolean; topicTitle?: string; sensitiveSubject?: boolean } = {}
): GatedCandidate[] {
  const dead = opts.deadUrls ?? getFailedUrls();
  const weights = getScoringWeights();
  const gated: GatedCandidate[] = [];
  for (const c of candidates) {
    const gate = passHardGates(c, {
      deadUrls: dead,
      blockCommercial: opts.blockCommercial,
      topicTitle: opts.topicTitle ?? topic.title,
      topicTokens: topic.tokens,
      disambiguator: topic.disambiguator,
      topicSummary: topic.summary,
      sensitiveSubject: opts.sensitiveSubject,
    });
    if (!gate.ok) continue;
    // Adapters set visual: 0 as a "please compute" sentinel; ?? can't detect
    // 0, so always compute the canonical interestingness here.
    const withVisual: GatedCandidate = { ...c, features: { ...c.features, visual: computeVisualScore(c) }, score: 0 };
    withVisual.score = scoreCandidate(withVisual, topic, weights);
    // Penalize single-token videos whose title immediately pairs the clean name
    // with an unrelated modifier absent from both the disambiguator and summary
    // (e.g. "Aurora Borealis from an aircraft" for "Aurora (aircraft)").
    if (c.kind === 'video' && !isTrustedCandidate(c) && hasAdjacentSenseConflict(c.title, topic)) {
      withVisual.score -= 0.35;
    }
    // Phase 8.2: fold in the asset's accumulated index history (demote failing,
    // promote strong-dwell) so the learning loop shapes live picks too.
    withVisual.score += getAssetIndexAdjustment(c.keys);
    // R10: bounded boost/penalty from the video judge's 0..1 relevance/quality rating.
    if (typeof c.judgeScore === 'number' && Number.isFinite(c.judgeScore)) {
      withVisual.score += (c.judgeScore - 0.5) * 0.25;
    }
    gated.push(withVisual);
  }
  const judged = (opts.judge ?? isSemanticJudgeEnabled()) ? applySemanticJudge(gated, topic) : gated;
  return judged.sort((a, b) => b.score - a.score);
}
