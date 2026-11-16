import { RiffleMediaTier, VideoTranscodeOption } from '../types.js';
import { NormalizedTopic, QueryLadderRung } from '../mediaQuery.js';
import { WikidataEntityInfo } from '../wikidataService.js';
import { TraceStepBuilder } from '../mediaTrace.js';

export type MediaCandidateKind = 'video' | 'image';

export interface MediaCandidateFeatures {
  relevance: number; // 0..1
  quality: number;   // 0..1
  visual: number;    // 0..1
  freshness?: number; // 0..1
}

export interface MediaCandidateProvenance {
  query: string;
  rung: number;
  rank: number;
}

export interface MediaCandidate {
  source: string;
  tier: RiffleMediaTier;
  kind: MediaCandidateKind;
  url: string;
  thumbnailUrl?: string;
  youtubeVideoId?: string;
  videoTranscodes?: VideoTranscodeOption[];
  clipStartSec?: number;
  clipEndSec?: number;
  width?: number;
  height?: number;
  durationSec?: number;
  mime?: string;
  title: string;
  description?: string;
  categories?: string[];
  license: string;
  spdx?: string;
  attribution: string;
  isAmbientOnly?: boolean;
  isVerifiedOverride?: boolean;
  features: MediaCandidateFeatures;
  provenance: MediaCandidateProvenance;
}

export interface TopicProfile {
  title: string;
  category: string;
  summary?: string;
  normalized: NormalizedTopic;
  ladder: QueryLadderRung[];
  entity?: WikidataEntityInfo | null;
  qid?: string;
  instanceOf: string[];
  instanceOfLabels: string[];
  commonsCategory?: string;
  tokens: string[];
  isPersonTopic: boolean;
  isSpaceTopic: boolean;
  isTaxonTopic: boolean;
  isArtTopic: boolean;
  fallbackImageUrl?: string;
  youtubePriority?: number;
}

export interface AdapterBudgetContext {
  mode: 'ingest' | 'interactive';
  budgetPool: 'ingest' | 'interactive';
  timeoutMs: number;
}

export interface AdapterSearchContext {
  signal: AbortSignal;
  budget: AdapterBudgetContext;
  deadUrls: Set<string>;
  traceStep?: TraceStepBuilder;
  fetchImpl?: typeof fetch;
}

export interface AdapterSearchResult {
  candidates: MediaCandidate[];
  status?: 'hit' | 'empty' | 'timeout' | 'error' | 'quota' | 'skipped';
}

export interface MediaSourceAdapter {
  id: string;
  displayName: string;
  tier: RiffleMediaTier;
  kinds: MediaCandidateKind[];
  rateLimit: { qps: number; dailyBudget?: number };
  requiredEnv?: string[];
  applies(topic: TopicProfile): boolean;
  search(topic: TopicProfile, ctx: AdapterSearchContext): Promise<AdapterSearchResult>;
}
