/**
 * Sourcing pipeline configuration (docs/content_sourcing_prd.md §6/§7).
 *
 * Blocklists live in `data/sourcingConfig.json` — NOT in code — so they can
 * be tuned without a release (PRD §7). The file is re-read on every pipeline
 * run; a missing or malformed file falls back to the built-in defaults below
 * (which mirror the committed data/sourcingConfig.json).
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../paths.js';
import { SourcingSourceName } from './types.js';

export type SourcingMode = 'review' | 'publish';

export interface SourcingSourceConfig {
  enabled: boolean;
  /** 'review' queues accepted items for human review; 'publish' feeds the pool directly. */
  mode: SourcingMode;
  /** Wikipedia: sample from these categories (topic-targeted sampling, PRD §6). */
  categories?: string[];
  /** Wikipedia: include random-page sampling. */
  useRandom?: boolean;
  /** Wikipedia: include the Featured article list (en-wiki only — simple-wiki does not serve it). */
  useFeatured?: boolean;
  /** Wikipedia: include the Good article list (en-wiki only). */
  useGood?: boolean;
  /** Cleveland: text fields checked in order; at most one card per artwork. */
  fields?: string[];
}

export interface SourcingConfig {
  minWords: number;
  maxWords: number;
  targetCardsPerRun: number;
  maxRounds: number;
  batchSize: number;
  /** Length rejections expire after this many days (0 = permanent). */
  lengthRejectTtlDays: number;
  requireCueWord: boolean;
  narrativeCueWords: string[];
  textBlocklist: string[];
  wikiCategoryBlocklist: string[];
  museumBlocklist: string[];
  boringOpenerPatterns: string[];
  sources: Record<SourcingSourceName, SourcingSourceConfig>;
}

export const DEFAULT_SOURCING_CONFIG: SourcingConfig = {
  minWords: 40,
  maxWords: 70,
  targetCardsPerRun: 12,
  maxRounds: 8,
  batchSize: 50,
  lengthRejectTtlDays: 90,
  requireCueWord: true,
  narrativeCueWords: [
    'because', 'however', 'despite', 'until', 'first', 'only', 'discovered',
    'invented', 'unusual', 'led to', 'accidentally', 'never', 'finally',
    'eventually', 'originally', 'mistaken', 'believed', 'unknown', 'rare',
    'ancient', 'built', 'created', 'developed', 'founded', 'established',
    'named', 'famous', 'notable', 'unique', 'single', 'sole', 'last',
    'great', 'deep', 'old', 'early', 'late', 'modern', 'surprising',
    'problem', 'failed', 'succeeded', 'proved', 'showed', 'revealed',
    'remained', 'survived', 'destroyed', 'lost', 'found', 'used', 'worked',
    'function', 'purpose', 'influence', 'impact', 'change', 'develop',
    'war', 'battle', 'expedition', 'voyage', 'journey', 'mission',
    'theory', 'model', 'system', 'method', 'tool', 'device', 'machine',
    'instrument', 'structure', 'building', 'city', 'temple', 'palace',
    'monument', 'art', 'music', 'dance', 'story', 'legend', 'myth',
    'tradition', 'custom', 'ceremony', 'festival', 'language', 'writing',
    'script', 'religion', 'belief', 'culture', 'society', 'economy',
    'trade', 'route', 'empire', 'kingdom', 'republic', 'revolution',
    'reform', 'independence', 'treaty', 'law', 'court', 'prison',
    'prisoner', 'puzzle', 'mystery', 'enigma', 'curious', 'odd', 'strange',
    'weird', 'extraordinary', 'remarkable', 'significant', 'important',
    'key', 'central', 'major', 'large', 'small', 'big', 'tiny', 'huge',
    'tall', 'short', 'heavy', 'light', 'fast', 'slow', 'quick', 'rapid',
    'sudden', 'gradual', 'long', 'less', 'more', 'most', 'least', 'very',
    'extremely', 'particularly', 'especially', 'notably', 'interestingly',
    'curiously', 'surprisingly', 'unexpectedly', 'unexpected', 'uncommon',
    'unlike',
  ],
  textBlocklist: [
    'murder', 'killing', 'kill', 'slaughter', 'massacre', 'genocide',
    'suicide', 'torture', 'execution', 'executed', 'behead', 'dismember',
    'flay', 'crucifix', 'martyr', 'stabbing', 'stabbed', 'drown',
    'corpse', 'overdose', 'self-harm', 'self harm', 'selfharm',
    'sexual', 'sexually', 'pornograph', 'erotic', 'nude', 'nudity',
    'naked', 'masturbat', 'raped', 'abuse', 'incest', 'prostitut', 'orgy',
    'terror', 'bombing', 'bombed', 'bombard', 'assassin', 'war crime',
    'atrocity', 'brutal', 'bloodbath', 'gore', 'gory', 'wounded',
    'disfigur', 'scarring', 'strangl', 'asphyx', 'suffocat',
    'homicide', 'manslaughter', 'lynch', 'hostage',
  ],
  wikiCategoryBlocklist: [
    'living people', 'living politicians', 'living actors', 'living musicians',
    'living writers', 'living athletes', 'living scientists', 'living',
    'death', 'deaths', 'deaths by', 'deaths in', 'unusual deaths',
    'deaths by violence', 'deaths by suicide', 'suicides', 'suicide',
    'massacres', 'massacre', 'murders', 'murder', 'homicides', 'homicide',
    'war crimes', 'war crime', 'terrorism', 'terrorist', 'atrocity', 'atrocities',
    'violence', 'violent', 'assassination', 'assassinations', 'genocide',
    'abuse', 'child abuse', 'sexual abuse',
    'epidemics', 'outbreaks', 'pandemics', 'plagues',
    'executions', 'execution', 'executed', 'torture',
    'slavery', 'slaves', 'enslavement', 'holocaust',
    'criminals', 'prisoners', 'prison', 'imprisoned',
    'disasters', 'disaster', 'accidents', 'crashes',
    'pornography', 'erotica', 'erotic',
    'list of', 'lists of', 'stubs', 'stub',
  ],
  museumBlocklist: [
    'martyr', 'martyrdom', 'crucifix', 'flay', 'nude', 'nudity', 'naked',
    'skeleton', 'skull', 'skeletal', 'corpse', 'shroud', 'coffin',
    'torture', 'execution', 'behead', 'dismember', 'mutilat', 'wound',
    'blood', 'gore', 'gory', 'sacrific', 'dying', 'death', 'dead',
    'funeral', 'funerary',
  ],
  boringOpenerPatterns: [
    'may refer to',
    'could refer to',
    'is the name of',
    'is a disambiguation',
    'is a village in',
    'is a town in',
    'is a city in',
    'is a commune in',
    'is a municipality in',
    'is a suburb of',
    'is a neighborhood in',
    'is a borough in',
    'is a parish in',
    'is a district in',
    'is a county in',
    'is a (former )?(professional )?(footballer|soccer player|cricketer|basketball player|baseball player|tennis player|gymnast|swimmer|cyclist|runner|jockey|boxer|wrestler|golfer|chess player|chess grandmaster|skater|skier|climber|surfer|kayaker|rower|sailor|darter|snooker player|equestrian)',
    'is an? (American|British|Irish|Australian|Canadian|German|French|Spanish|Italian|Dutch|Swedish|Norwegian|Danish|Polish|Russian|Japanese|Chinese|Korean|Brazilian|Mexican|Indian|South African|New Zealand) (singer|actor|actress|musician|comedian|television presenter|television host|politician|diplomat|judge|lawyer|businessman|businesswoman|entrepreneur|journalist|painter|sculptor|photographer|poet|novelist|playwright|bishop|priest|monk|nun|rabbi|imam)',
    'was a (former )?(professional )?(footballer|soccer player|cricketer|basketball player|baseball player|tennis player|gymnast|swimmer|cyclist|runner|jockey|boxer|wrestler|golfer|chess player|chess grandmaster|skater|skier|climber|surfer|kayaker|rower|sailor|darter|snooker player|equestrian)',
    'was an? (American|British|Irish|Australian|Canadian|German|French|Spanish|Italian|Dutch|Swedish|Norwegian|Danish|Polish|Russian|Japanese|Chinese|Korean|Brazilian|Mexican|Indian|South African|New Zealand) (singer|actor|actress|musician|comedian|television presenter|television host|politician|diplomat|judge|lawyer|businessman|businesswoman|entrepreneur|journalist|painter|sculptor|photographer|poet|novelist|playwright|bishop|priest|monk|nun|rabbi|imam)',
  ],
  sources: {
    'simple-wiki': {
      enabled: true,
      mode: 'review',
      useRandom: true,
      useFeatured: false,
      useGood: false,
      categories: [
        'Category:Inventions', 'Category:Architecture', 'Category:Folklore',
        'Category:Mythology', 'Category:Art', 'Category:Music',
        'Category:Science', 'Category:Technology', 'Category:History',
        'Category:Geography', 'Category:Animals', 'Category:Plants',
        'Category:Food', 'Category:Games', 'Category:Sports',
        'Category:Transport', 'Category:Philosophy', 'Category:Languages',
      ],
    },
    'en-wiki': {
      enabled: true,
      mode: 'publish',
      useRandom: false,
      useFeatured: true,
      useGood: true,
      categories: [
        'Category:Inventions', 'Category:Scientific discoveries',
        'Category:Natural phenomena', 'Category:Ancient history',
        'Category:Expeditions', 'Category:Scientific instruments',
        'Category:Folklore', 'Category:Architecture',
      ],
    },
    cleveland: {
      enabled: true,
      mode: 'review',
      fields: ['didYouKnow', 'funFact', 'description'],
    },
  },
};

const CONFIG_FILE = path.join(DATA_DIR, 'sourcingConfig.json');

function strArray(v: unknown, fallback: string[]): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Loads the sourcing config, re-reading the JSON file on every call so edits
 * apply on the next pipeline run without a restart or release. Unknown/missing
 * keys fall back to the built-in defaults.
 */
export function loadSourcingConfig(): SourcingConfig {
  let file: Record<string, unknown> = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      file = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) as Record<string, unknown>;
    }
  } catch (err) {
    console.warn('[Sourcing] Could not parse sourcing config, using defaults:', err);
  }

  const d = DEFAULT_SOURCING_CONFIG;
  const sources = (file.sources as Record<string, Partial<SourcingSourceConfig>> | undefined) || {};

  const source = (name: SourcingSourceName): SourcingSourceConfig => {
    const def = d.sources[name];
    const f = sources[name] || {};
    return {
      enabled: typeof f.enabled === 'boolean' ? f.enabled : def.enabled,
      mode: f.mode === 'publish' || f.mode === 'review' ? f.mode : def.mode,
      categories: f.categories !== undefined ? strArray(f.categories, def.categories || []) : def.categories,
      useRandom: typeof f.useRandom === 'boolean' ? f.useRandom : def.useRandom,
      useFeatured: typeof f.useFeatured === 'boolean' ? f.useFeatured : def.useFeatured,
      useGood: typeof f.useGood === 'boolean' ? f.useGood : def.useGood,
      fields: f.fields !== undefined ? strArray(f.fields, def.fields || []) : def.fields,
    };
  };

  return {
    minWords: Math.max(1, num(file.minWords, d.minWords)),
    maxWords: Math.max(1, num(file.maxWords, d.maxWords)),
    targetCardsPerRun: Math.max(0, num(file.targetCardsPerRun, d.targetCardsPerRun)),
    maxRounds: Math.max(1, num(file.maxRounds, d.maxRounds)),
    batchSize: Math.max(1, Math.min(200, num(file.batchSize, d.batchSize))),
    lengthRejectTtlDays: Math.max(0, num(file.lengthRejectTtlDays, d.lengthRejectTtlDays)),
    requireCueWord: typeof file.requireCueWord === 'boolean' ? file.requireCueWord : d.requireCueWord,
    narrativeCueWords: strArray(file.narrativeCueWords, d.narrativeCueWords),
    textBlocklist: strArray(file.textBlocklist, d.textBlocklist),
    wikiCategoryBlocklist: strArray(file.wikiCategoryBlocklist, d.wikiCategoryBlocklist),
    museumBlocklist: strArray(file.museumBlocklist, d.museumBlocklist),
    boringOpenerPatterns: strArray(file.boringOpenerPatterns, d.boringOpenerPatterns),
    sources: {
      'simple-wiki': source('simple-wiki'),
      'en-wiki': source('en-wiki'),
      cleveland: source('cleveland'),
    },
  };
}
