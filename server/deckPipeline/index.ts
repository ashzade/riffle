/**
 * The bridge from the deck pipeline to the app (docs/v2/riffle-deck-pipeline.md §8).
 *
 * `riffle-pipeline` plans, validates, judges, repairs and publishes a deck as one JSON
 * document. This module turns that document into a `RiffleCard` the pool serves, so a deck
 * can be read the way a reader reads it — which is the only place §9.5's question ("does
 * this card read with an unresolved pronoun?") can actually be answered. The JSON is a
 * contract; a slide is the thing.
 *
 * Two mapping decisions are forced by how the app renders a deck
 * (`flowingDeckToStatementCards` in src/services/feedService.ts), and are worth stating:
 *
 *  - **The document's `teaser` becomes the app's hook, and the deck is every published card,
 *    first one included.** The app caps a hook at 45 words / 260 characters, and the pipeline's
 *    `_teaser` exists precisely to satisfy that cap: it is card 1's first sentence, trimmed.
 *    Hooking card 1 instead would truncate it, and hooking the teaser while dropping card 1 from
 *    the deck would lose the sentence after it. Hooking the teaser and rendering the whole deck
 *    repeats one sentence between the hook and the first slide, and loses nothing — and E-CARD-009
 *    (card 1 introduces the entity) is a rule about the *deck*, which stays intact.
 *  - **One fact per deck card, media on a chapter's first card only.** The app carries
 *    media positionally (deck card i wears fact i's asset) and a deck's images belong to
 *    its chapters, so facts mark the chapter openings and the rest of the deck renders as
 *    text. That is what the pipeline published; it is not a degraded fallback.
 *
 * `passed: true` on every card is the pipeline's verdict rather than the app's: a card in a
 * published document survived the judge and the repair loop. `repairs` and `failReasons` are
 * left empty because §8 records the repair log per *deck*, in the pipeline's own strategy
 * names (`extend_back`, `shift_start`, `insert_intro`, `drop`), which are not the app's
 * `RepairKind` vocabulary — and inventing a translation would put a guess in the one field
 * whose job is to say what happened to a card.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { MediaCandidate, RiffleCard, RiffleFact } from '../types.js';
import { resolveChapterLabel, type CardRole, type DeckCard } from '../../src/utils/cardFlow.js';
import type { NarrativeGroup } from '../../src/data/curationConfig.js';
import { MIN_FACT_CARDS } from '../../src/utils/topicDeck.js';
import { CURRENT_QUALITY_VERSION } from '../../src/utils/snippetPipeline.js';
import { SAFETY_SIGNALS_VERSION, type EligibilityInput, type EligibilityResult } from '../eligibility.js';
import { assessTopicSafety, type SafetySignals } from '../wikiSafety.js';
import { resolveMediaForCard, type ResolveOptions } from '../mediaResolver.js';
import { extractMediaKeys } from '../../src/utils/mediaIdentity.js';
import { estimateReadSeconds } from '../chronology.js';
import { REPO_ROOT } from '../paths.js';
import { getCardsInPool, mergeCardsIntoPool, replaceCardsInPool } from '../contentPool.js';
import {
  discoverDeckDocuments,
  licenseUrlFor,
  loadArticleSentences,
  loadDeckDocument,
  type DeckDocument,
  type DeckDocumentChapter,
  type LoadedDocument,
} from './document.js';

export type { DeckDocument } from './document.js';
export {
  discoverDeckDocuments,
  loadArticleSentences,
  loadDeckDocument,
  parseDeckDocument,
} from './document.js';

/**
 * A deck needs the hook plus the app's floor of deck cards. Below that the app ignores the
 * deck and renders the fact list instead, so importing it would publish a topic that is not
 * the deck anyone reviewed.
 */
export const MIN_DECK_CARDS = MIN_FACT_CARDS + 1;

/** `isValidCard` in the pool rejects a hook shorter than this. */
const MIN_HOOK_CHARS = 50;

export interface FlatCard {
  id?: string;
  text: string;
  /** 1-indexed inclusive sentence range, as §8 spells it. */
  range: [number, number];
  sentenceIds?: string[];
  paragraphId?: number;
  sectionTitle?: string;
  chapterTitle: string;
  chapterIndex: number;
  /** First card of its chapter, which is where that chapter's image belongs. */
  opensChapter: boolean;
  isChapterStart?: boolean;
  role?: CardRole;
  passed?: boolean;
  image: DeckDocumentChapter['image'];
}

/** The deck as one ordered list: chapters are reading order, not separate topics. */
export function flattenDeck(document: DeckDocument): FlatCard[] {
  const flat: FlatCard[] = [];
  document.chapters.forEach((chapter, chapterIndex) => {
    chapter.cards.forEach((card, cardIndex) => {
      flat.push({
        ...(card.id ? { id: card.id } : {}),
        text: card.text,
        range: card.sentence_range,
        ...(card.sentence_ids ? { sentenceIds: card.sentence_ids } : {}),
        ...(typeof card.paragraph_id === 'number' ? { paragraphId: card.paragraph_id } : {}),
        ...(card.section_title ? { sectionTitle: card.section_title } : {}),
        chapterTitle: card.chapter_title ?? chapter.title,
        chapterIndex: card.chapter_index ?? chapterIndex,
        opensChapter: cardIndex === 0,
        ...(typeof card.is_chapter_start === 'boolean' ? { isChapterStart: card.is_chapter_start } : {}),
        ...(card.role === 'setup' || card.role === 'turn' || card.role === 'payoff' ? { role: card.role } : {}),
        ...(typeof card.passed === 'boolean' ? { passed: card.passed } : {}),
        image: chapter.image ?? null,
      });
    });
  });
  return flat;
}

/**
 * Version-keyed, so re-cutting the same article at a new revision produces a new card rather
 * than silently colliding with the one already in the pool. Title-based dedupe is still the
 * pool's, which is why an import supersedes the card of the same title by default.
 */
export function deckCardId(document: DeckDocument): string {
  return crypto
    .createHash('sha256')
    .update(`riffle-deck:${document.source_url}:${document.revision_id}`)
    .digest('hex');
}

/**
 * The deck's content, as the pool will hold it, hashed.
 *
 * Deliberately not a hash of the file: `generated_at`, notes and prompt-version bookkeeping
 * change when a run is re-rendered without the deck changing, and an automated pass that
 * re-ran the safety gate on every one of those would spend network to prove nothing happened.
 * What a reader sees is the title, the language, the attribution, the teaser and the cards.
 */
export function deckContentHash(document: DeckDocument): string {
  const deck = document.chapters.map((chapter) => ({
    title: chapter.title,
    image: chapter.image?.url ?? null,
    cards: chapter.cards.map((card) => [card.text, card.sentence_range]),
  }));
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({
      title: document.title,
      language: document.language,
      attribution: document.attribution,
      license: document.license,
      teaser: document.teaser,
      deck,
    }))
    .digest('hex');
}

/**
 * Why this document must not be imported, or [] when it may.
 *
 * The document has already passed the pipeline's own gate (`validation.passed`), so these are
 * the app's floor — the checks that decide whether the card would actually render as a deck,
 * and whether it would survive the next pool cleanup. A refusal here is always better than a
 * card that renders as something else.
 */
export function deckImportProblems(document: DeckDocument): string[] {
  const problems: string[] = [];
  const flat = flattenDeck(document);
  if (flat.length < MIN_DECK_CARDS) {
    problems.push(
      `${flat.length} cards published; the app renders a flowing deck only past ${MIN_FACT_CARDS}, ` +
        `so this would show as fact cards instead`
    );
  }
  // The hook the app shows is the document's teaser, so that is what has to clear the floor.
  const hook = (document.teaser.trim() || flat[0]?.text || '');
  if (hook.length < MIN_HOOK_CHARS) {
    problems.push(
      `the document's teaser is ${hook.length} characters; the pool rejects a hook under ${MIN_HOOK_CHARS} ` +
        'and the app caps it at 45 words'
    );
  }
  if (!document.attribution.trim()) problems.push('no attribution line, which the article license requires');
  if (flat.some((card) => !card.text.trim())) problems.push('a published card has no text');
  return problems;
}

/** The four curation types map badly onto the app's six narrative groups, and the group only
 * drives feed diversity, so it is inferred from the text the way the sourcing pipeline infers
 * it rather than forced from a field the §8 document does not carry. */
export function inferDeckGroup(document: DeckDocument): NarrativeGroup {
  const text = `${document.title} ${document.teaser} ${flattenDeck(document)
    .slice(0, 6)
    .map((card) => card.text)
    .join(' ')}`.toLowerCase();
  if (/born|died|life of|she was|he was|her life|his life|biograph/.test(text)) return 'BIOGRAPHICAL_INTRIGUE';
  if (/disaster|explosion|crash|collapse|accident|fatal|victims|earthquake|fire/.test(text)) {
    return 'DISASTERS_AND_FAILURES';
  }
  if (/crime|murder|stolen|fraud|conspiracy|heist|suspect/.test(text)) return 'CRIME_AND_DECEPTION';
  if (/species|gene|physics|chemical|planet|climate|disease|evolution|research|scientist/.test(text)) {
    return 'SCIENTIFIC_PHENOMENON';
  }
  if (/culture|festival|tradition|myth|legend|folk|language|religion/.test(text)) return 'CULTURAL_LORE';
  return 'HISTORICAL_MYSTERY';
}

function sentencesOf(card: FlatCard, article: string[] | null): string[] {
  if (!article) return [card.text];
  const [start, end] = card.range;
  const slice = article.slice(Math.max(0, start - 1), end);
  // A range that runs past the article it claims to quote is a broken document,
  // not a card to be repaired here; the deck's own text stays authoritative.
  return slice.length > 0 ? slice : [card.text];
}

export interface BuildCardOptions {
  /** The source article's sentence list, when the run directory still has it. */
  articleSentences?: string[] | null;
  /** Safety signals from the gate, stamped onto the card so serving does not re-gate it. */
  safety?: EligibilityResult & { signals?: SafetySignals };
  now?: string;
}

/** A §8 document to a pool card. Pure: no I/O, no network, no pool. */
export function deckCardFromDocument(document: DeckDocument, options: BuildCardOptions = {}): RiffleCard {
  const flat = flattenDeck(document);
  if (flat.length === 0) throw new Error(`"${document.slug}" published no cards; there is nothing to import`);
  const article = options.articleSentences ?? null;
  const now = options.now ?? new Date().toISOString();
  // The pipeline's bounded hook surface; a document without one is refused by
  // deckImportProblems, so this is a fallback for a hand-built card, not a licence to publish
  // a truncated deck.
  const hookText = document.teaser.trim() || flat[0].text;

  let previousSectionTitle: string | undefined;
  let lastResolvedLabel: string | undefined;
  const deck: DeckCard[] = flat.map((card) => {
    const cleanedChapter = resolveChapterLabel({
      sectionTitle: card.sectionTitle ?? card.chapterTitle,
      previousSectionTitle,
      proposedTitle: card.chapterTitle,
      sourceText: card.text,
      articleTitle: document.title,
    });
    const isChapterStart = Boolean(
      cleanedChapter &&
        (card.isChapterStart === true ||
          (card.isChapterStart === undefined && card.opensChapter && cleanedChapter !== lastResolvedLabel))
    );
    if (card.sectionTitle) previousSectionTitle = card.sectionTitle;
    if (isChapterStart && cleanedChapter) lastResolvedLabel = cleanedChapter;
    return {
      ...(card.id ? { id: card.id } : {}),
      text: card.text,
      sentences: sentencesOf(card, article),
      ...(card.sentenceIds ? { sentenceIds: card.sentenceIds } : {}),
      // §8 numbers sentences from 1; the app's deck cards are 0-indexed array positions.
      sourceStart: card.range[0] - 1,
      sourceEnd: card.range[1] - 1,
      ...(card.paragraphId !== undefined ? { paragraphId: card.paragraphId } : {}),
      ...(card.sectionTitle ? { sectionTitle: card.sectionTitle } : {}),
      ...(cleanedChapter ? { chapterTitle: cleanedChapter } : {}),
      chapterIndex: card.chapterIndex,
      ...(isChapterStart ? { isChapterStart: true } : {}),
      ...(card.role ? { role: card.role } : {}),
      // The image belongs to the chapter, and the chapter opens on this card. Carried here
      // rather than only on the matching fact, because the app caps its fact list at 10 and a
      // 28-card deck would lose every image past the tenth slide.
    ...(card.opensChapter && card.image
      ? {
          mediaUrl: card.image.url,
          mediaType: 'image' as const,
          mediaAttribution: card.image.attribution || document.attribution,
          mediaCaption: card.image.caption || undefined,
        }
      : {}),
      passed: card.passed ?? true,
      failReasons: [],
      repairs: [],
    };
  });

  const facts: RiffleFact[] = flat.map((card, index) => {
    const image = card.opensChapter ? card.image : null;
    return {
      id: crypto.createHash('sha256').update(`${deckCardId(document)}:slide:${index + 1}`).digest('hex'),
      title: card.chapterTitle || `${document.title} — Detail ${index + 1}`,
      text: card.text,
      focusTag: 'FACT',
      ...(image
        ? {
            mediaUrl: image.url,
            mediaType: 'image' as const,
            mediaTier: 4 as const,
            mediaSource: image.attribution || 'Wikimedia Commons',
            mediaAttribution: image.attribution || undefined,
            mediaCaption: image.caption || undefined,
          }
        : { mediaType: 'text_dominant' as const }),
    };
  });

  const leadImage = document.chapters[0]?.image ?? null;
  const wordCount = flat.reduce((total, card) => total + card.text.split(/\s+/).filter(Boolean).length, 0);
  const signals = options.safety?.signals;
  const contentNote = options.safety?.contentNote ?? null;

  return {
    id: deckCardId(document),
    title: document.title,
    sourceUrl: document.source_url,
    // e10.1 hook media parity: the pure builder never stamps the document's
    // chapter-0 image onto the hook. The import path resolves hook media
    // through the same scored pool every other card uses, and a text-only
    // hook is honest until something clears the scoring floor. The chapter-0
    // image still rides on fact 0 below — media belongs to the chapter that
    // opens it.
    mediaType: 'text_dominant',
    hookSection: { title: document.title, rawText: hookText },
    facts,
    deck,
    license: document.license,
    licenseUrl: licenseUrlFor(document.license),
    // The pipeline's own attribution string, which carries the page title, the URL and the
    // license — Wikipedia's attribution requirement, not the app's "Via Wikipedia" default.
    leadAttribution: document.attribution,
    focusTag: 'FACT',
    takeaways: [],
    estimatedReadSeconds: estimateReadSeconds(hookText, facts),
    declaredCardCount: deck.length + 1,
    wordCount,
    sourcedAt: now,
    addedAt: now,
    qualityVersion: CURRENT_QUALITY_VERSION,
    ...(contentNote ? { contentNote } : {}),
    metadata: {
      curationType: 'automatic',
      // slotIndex 0 is what keeps an externally imported card through pool cleanup:
      // `initContentPool` only re-admits a loaded card whose slot is unset or 0.
      slotIndex: 0,
      narrativeGroup: inferDeckGroup(document),
      parentCategory: 'Wiki',
      sourceOrigin: 'verbatim-expanded',
      sourceName: 'en-wiki',
      // ADR-0005: the deck document's own revision id, so the pool can answer "which version of
      // the article was this cut from?" without re-deriving it from prose.
      sourceRevisionId: document.revision_id,
      // Render the deck as published: the app does not re-chunk or §C-filter it.
      deckProvenance: 'riffle-pipeline',
    deckContentHash: deckContentHash(document),
      safetySignalsVersion: SAFETY_SIGNALS_VERSION,
      ...(signals
        ? {
            categories: signals.categories,
            birthYear: signals.birthYear,
            deathYear: signals.deathYear,
            personEntity: signals.personEntity,
            vitalityVerified: signals.vitalityVerified,
            safetyVerified: true,
          }
        : {}),
      ...(contentNote ? { contentNote } : {}),
    },
  };
}

export type SafetyAssess = (
  input: EligibilityInput,
  options?: { strict?: boolean }
) => Promise<EligibilityResult & { signals: SafetySignals }>;

export interface ImportOptions {
  /** Publish cards whose deck-level checks passed but the safety gate rejected. Preview only. */
  force?: boolean;
  /**
   * Add-only: never touch a card that is already in the pool.
   *
   * Off by default, because a deck and the mechanically sourced card for the same
   * article share an id (both derive it from the title), so add-only means the
   * curated deck loses to whatever the category harvest published first — i.e. the
   * bridge does nothing for nearly every topic. Set it only to preview an import
   * against live traffic without changing what is served.
   */
  addOnly?: boolean;
  /** Skip the pool entirely and report what would be imported. */
  dryRun?: boolean;
  /** Injectable for tests, and because `assessTopicSafety` reaches the network. */
  assess?: SafetyAssess;
  /**
   * Hook media resolution. Injectable for tests, and because the resolver
   * reaches the network; defaults to the real `resolveMediaForCard` — the
   * imported hook must source media through the same scored pool as every
   * other card (e10.1 hook media parity).
   */
  resolveHook?: typeof resolveMediaForCard;
  /** Skip the gate at all (offline tests only; publishing without it is not a real import). */
  skipSafetyGate?: boolean;
  now?: string;
}

export interface ImportRefusal {
  path: string;
  title?: string;
  reasons: string[];
}

export interface ImportReport {
  /** Truths about an imported document that are not refusals — what `--force` overlooked. */
  warnings: string[];
  added: number;
  /** Documents whose deck is already in the pool unchanged; no gate, no write, no network. */
  unchanged: number;
  replaced: number;
  imported: { path: string; title: string; cardId: string; cards: number }[];
  refused: ImportRefusal[];
  skipped: { path: string; reason: string }[];
}

function refused(loaded: LoadedDocument, reasons: string[]): ImportRefusal {
  const title = loaded.ok ? loaded.document.title : undefined;
  return { path: loaded.path, ...(title ? { title } : {}), reasons };
}

/**
 * Import published deck documents into the pool.
 *
 * Every document is checked before the safety gate (cheap, offline), and the gate runs with
 * `strict: true` — the same fail-closed call every other publication path makes
 * (`expandVerbatimItem` in server/sourcing/expand.ts). An LLM pipeline that picked a living
 * person is not a reason to skip the biography gate; the pipeline's own prefilter and the
 * app's gate ask different questions, and the app's answer is the one that governs serving.
 */
export async function importDeckDocuments(paths: string[], options: ImportOptions = {}): Promise<ImportReport> {
  const report: ImportReport = { warnings: [], added: 0, replaced: 0, unchanged: 0, imported: [], refused: [], skipped: [] };
  const assess = options.assess ?? assessTopicSafety;
  const resolve = options.resolveHook ?? resolveMediaForCard;
  const entries: Array<{ path: string; card: RiffleCard; document: DeckDocument }> = [];

  for (const filePath of paths) {
    const loaded = loadDeckDocument(filePath, { allowUnvalidated: options.force });
    if (!loaded.ok) {
      report.refused.push(refused(loaded, [loaded.error]));
      continue;
    }
    const { document } = loaded;
    // `--force` is the only way a document with a failing verdict gets this far, and the reason
    // it failed stays visible: an import that says nothing is an import nobody remembers.
    report.warnings.push(...loaded.warnings);
    const problems = deckImportProblems(document);
    if (problems.length > 0 && !options.force) {
      report.refused.push(refused(loaded, problems));
      continue;
    }

    // Already in the pool, the same deck? Then there is nothing to check: the gate ran when it
    // was published, and re-running it on a timer would spend a Wikidata round trip per document
    // to reach the same answer. `force` re-imports anyway, which is how you restamp a card whose
    // safety signals have gone stale.
    //
    // The hash alone is not enough. It fingerprints the *document*, so a card that this builder
    // used to make badly — a shipped pool snapshot whose Chernobyl card holds 10 of the deck's 30
    // slides — keeps matching forever, and the fast path would guard a truncated deck against
    // repair. Requiring the slide count to agree costs nothing and rebuilds exactly those cards.
    if (!options.force && !options.dryRun) {
      const published = getCardsInPool().find((card) => card.id === deckCardId(document));
      // Built here rather than assumed: asking this builder what it would produce is the only
      // comparison that cannot disagree with itself, so a future change to the mapping rebuilds
      // once instead of making every import look stale.
      const slides = deckCardFromDocument(document).facts.length;
      // ADR-0005: the content hash excludes revision_id, so cards imported before the stamp
      // existed would match forever and never get stamped. A missing (or mismatched)
      // sourceRevisionId is a fast-path miss — the card is rebuilt and stamped exactly once.
      if (
        published?.metadata?.deckContentHash === deckContentHash(document) &&
        published.metadata.sourceRevisionId === document.revision_id
      ) {
        if ((published.facts?.length ?? 0) !== slides) {
          report.warnings.push(
            `${document.title}: the deck's fingerprint matches a pool card that holds ` +
              `${published.facts?.length ?? 0} of ${slides} slides — rebuilding it.`
          );
        } else {
          report.unchanged++;
          continue;
        }
      }
    }

    let safety: (EligibilityResult & { signals?: SafetySignals }) | undefined;
    if (!options.skipSafetyGate) {
      const flat = flattenDeck(document);
      const verdict = await assess(
        {
          title: document.title,
          text: document.teaser || flat[0]?.text || '',
          candidateCount: flat.length,
          lengthBytes: flat.reduce((total, card) => total + card.text.length, 0),
        },
        { strict: true }
      );
      safety = verdict;
      if (!verdict.ok && !options.force) {
        report.refused.push(refused(loaded, [`safety gate: ${verdict.reasons.join(', ') || 'rejected'}`]));
        continue;
      }
    }

    entries.push({
      path: loaded.path,
      document,
      card: deckCardFromDocument(document, {
        articleSentences: loadArticleSentences(document, filePath),
        ...(safety ? { safety } : {}),
        ...(options.now ? { now: options.now } : {}),
      }),
    });
  }

  if (options.dryRun) {
    for (const { path: docPath, card } of entries) {
      report.imported.push({
        path: docPath,
        title: card.title,
        cardId: card.id,
        cards: (card.deck?.length ?? 0) + 1,
      });
    }
    return report;
  }

  // e10.1 hook media parity: every imported hook goes through the same scored
  // resolver as the harvest path (fetchWikipediaCard). The document's chapter-0
  // image competes as a seed candidate instead of being stamped outright. One
  // resolver call per imported document, and only here: dry runs and unchanged
  // fast-path skips never reach this loop.
  for (const { card, document } of entries) {
    const chapter0 = document.chapters[0]?.image;
    const seedCandidates: MediaCandidate[] = chapter0
      ? [
          {
            source: 'wikipedia',
            tier: 4,
            kind: 'image',
            url: chapter0.url,
            thumbnailUrl: chapter0.url,
            title: document.title,
            description: chapter0.caption || '',
            license: document.license,
            attribution: chapter0.attribution || document.attribution,
            features: { relevance: 0, quality: 0.6, visual: 0 },
            provenance: { query: 'deck-chapter-0', rung: 0, rank: 0 },
            keys: extractMediaKeys(chapter0.url),
          },
        ]
      : [];
    const resolved = await resolve(
      card.title,
      card.metadata?.parentCategory || 'Wiki',
      false,
      undefined,
      card.hookSection?.rawText,
      {
        mode: 'ingest',
        sensitiveSubject: Boolean(card.contentNote ?? card.metadata?.contentNote),
        seedCandidates,
      } satisfies ResolveOptions
    );
    card.imageUrl = resolved.mediaUrl || resolved.videoThumbnailUrl;
    card.mediaType = resolved.mediaType;
    card.mediaTier = resolved.mediaTier;
    card.mediaSource = resolved.mediaSource;
    card.videoUrl = resolved.videoUrl;
    card.videoThumbnailUrl = resolved.videoThumbnailUrl;
    card.youtubeVideoId = resolved.youtubeVideoId;
    card.youtubeStart = resolved.youtubeStart;
    if (resolved.attribution) card.leadAttribution = resolved.attribution;
  }

  const cards = entries.map((entry) => entry.card);
  const merged = options.addOnly
    ? { added: mergeCardsIntoPool(cards), replaced: 0 }
    : replaceCardsInPool(cards);
  report.added = merged.added;
  report.replaced = merged.replaced;
  for (const { path: docPath, card } of entries) {
    report.imported.push({
      path: docPath,
      title: card.title,
      cardId: card.id,
      cards: (card.deck?.length ?? 0) + 1,
    });
  }
  return report;
}

/** Convenience: discover and import everything under a pipeline output directory. */
/**
 * Where a published deck waits for the app. The pipeline's own contract (`paths.published_dir`
 * in its config) is `out/published/<slug>.json`; `RIFFLE_DECK_DIR` overrides it for a checkout
 * that keeps its output somewhere else.
 */
export function defaultDeckDirectory(): string {
  return process.env.RIFFLE_DECK_DIR
    ? path.resolve(process.env.RIFFLE_DECK_DIR)
    : path.resolve(REPO_ROOT, 'riffle-pipeline', 'out', 'published');
}

export interface AutoImportOptions extends ImportOptions {
  /** Directory to scan; defaults to `defaultDeckDirectory()`. */
  root?: string;
  /** Documents to consider in one pass, newest first. Bounds the network one pass can spend. */
  limit?: number;
  log?: (message: string) => void;
}

/**
 * Deck documents, newest first.
 *
 * The second sort key is not decoration. A filesystem hands back directory entries in whatever
 * order it likes — APFS in creation order, ext4 in hash order — and a capped pass keeps only the
 * first `limit` documents, so with a single-key sort "which decks get imported on a boot" would
 * differ between a laptop and a production container whenever two documents share an mtime. That
 * is not hypothetical: three decks written back to back in one test loop land inside the same
 * mtime tick on a fast runner, and the pass then imported an arbitrary two of the three. Ties go
 * to the lower path, so a pass is a function of what is in the directory, not of how it happens to
 * be laid out on disk.
 */
export function orderDeckDocumentsByRecency(
  files: string[],
  modifiedAt: (file: string) => number = (file) => fs.statSync(file).mtimeMs
): string[] {
  return [...files]
    .map((file) => ({ file, modified: modifiedAt(file) }))
    .sort((a, b) => b.modified - a.modified || (a.file > b.file ? 1 : a.file < b.file ? -1 : 0))
    .map((entry) => entry.file);
}

/**
 * The import that runs by itself: at server start, and on a timer after that.
 *
 * Calling it repeatedly is what makes it automatic, and it is cheap because a document whose
 * deck the pool already holds is skipped before the safety gate (`importDeckDocuments`) — so a
 * steady-state pass is a directory read and a handful of hashes. Only a genuinely new or changed
 * deck costs a gate call, which is why a pass is capped: a golden run that publishes twelve
 * decks at once should not spend twelve Wikidata round trips in front of a developer's first
 * request. That is also why this runs in the background rather than as a boot step.
 *
 * It decides nothing about whether a deck *should have* been published: a document with
 * `validation.passed: false` is refused here exactly as it is at the CLI. The automatic pass has
 * no `force` — only a person running the CLI can look at a review-queue deck.
 */
export async function autoImportDeckDocuments(options: AutoImportOptions = {}): Promise<ImportReport> {
  const root = options.root ? path.resolve(options.root) : defaultDeckDirectory();
  const log = options.log ?? ((message: string) => console.log(`[DeckImport] ${message}`));
  if (!fs.existsSync(root)) {
    log(`no deck directory at ${root}; nothing to import`);
    return { warnings: [], added: 0, replaced: 0, unchanged: 0, imported: [], refused: [], skipped: [] };
  }

  // Same discovery the CLI uses, so a run directory and a published directory both work;
  // newest first, because a cap that kept the oldest decks would never get round to the one
  // that was just published.
  const files = orderDeckDocumentsByRecency(discoverDeckDocuments(root)).slice(0, options.limit ?? 10);

  if (files.length === 0) {
    log(`no published deck documents under ${root}`);
    return { warnings: [], added: 0, replaced: 0, unchanged: 0, imported: [], refused: [], skipped: [] };
  }

  const report = await importDeckDocuments(files, options);
  log(
    `${report.added} added, ${report.replaced} replaced, ${report.unchanged} unchanged, ` +
      `${report.refused.length} refused — ${root}`
  );
  for (const entry of report.refused) log(`refused ${entry.path}: ${entry.reasons.join('; ')}`);
  return report;
}

export async function importDeckDirectory(target: string, options: ImportOptions = {}): Promise<ImportReport> {
  const found = discoverDeckDocuments(target);
  const report = await importDeckDocuments(found, options);
  for (const filePath of found) {
    const loaded = loadDeckDocument(filePath);
    if (!loaded.ok && !report.refused.some((entry) => entry.path === filePath)) {
      report.refused.push(refused(loaded, [loaded.error]));
    }
  }
  if (found.length === 0) {
    report.skipped.push({ path: target, reason: 'no published deck documents found (looked in <dir>/published)' });
  }
  return report;
}

