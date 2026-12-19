/**
 * The deck pipeline's published document (docs/v2/riffle-deck-pipeline.md §8),
 * in the app's types.
 *
 * This is the whole contract between the two codebases: `riffle-pipeline`
 * writes one JSON file per deck into `<run>/published/<slug>.json`, and this
 * module is what the app knows about it. It deliberately mirrors §8 field for
 * field — including the snake_case, which is the document's spelling, not the
 * app's — because the alternative (an adapter that accepts several shapes) is
 * how a producer silently diverges from its consumer.
 *
 * Reading is strict on purpose. `loadDeckDocument` returns a reason rather than
 * throwing, and every reason here is a document the pipeline should not have
 * published: a deck that failed validation, a document with no attribution (the
 * Wikipedia license requires it), a deck whose cards do not add up to its own
 * reported count. An importer that shrugs at those turns a pipeline bug into
 * app content.
 */
import fs from 'fs';
import path from 'path';

export interface DeckDocumentCard {
  sentence_range: [number, number];
  text: string;
  id?: string;
  sentence_ids?: string[];
  source_start?: number;
  source_end?: number;
  paragraph_id?: number | null;
  section_title?: string | null;
  chapter_index?: number;
  chapter_title?: string | null;
  is_chapter_start?: boolean;
  role?: 'setup' | 'turn' | 'payoff' | null;
  passed?: boolean;
  fail_reasons?: string[];
  repairs?: string[];
}

export interface DeckDocumentImage {
  url: string;
  caption?: string;
  attribution?: string;
}

export interface DeckDocumentChapter {
  title: string;
  image?: DeckDocumentImage | null;
  cards: DeckDocumentCard[];
}

export interface DeckDocumentTracking {
  cards_planned?: number;
  first_pass_cards?: number;
  cards_dropped?: number;
  cards_final?: number;
  outcome?: string;
  failure_codes?: Record<string, number>;
}

export interface DeckDocumentValidation {
  passed: boolean;
  errors?: string[];
  repairs?: unknown[];
  scores?: Record<string, number>;
  tracking?: DeckDocumentTracking;
}

export interface DeckDocument {
  slug: string;
  source_url: string;
  revision_id: string;
  license: string;
  language: string;
  attribution: string;
  title: string;
  teaser: string;
  chapters: DeckDocumentChapter[];
  validation: DeckDocumentValidation;
  planner?: Record<string, unknown>;
  judge?: Record<string, unknown>;
}

export type LoadedDocument =
  | { ok: true; document: DeckDocument; path: string; warnings: string[] }
  | { ok: false; error: string; path: string };

export interface ParseOptions {
  /**
   * Accept a document whose own verdict is `validation.passed: false`.
   *
   * That is what `--force` means: a developer wants to read a review-queue deck in the app. It is
   * not a publishing path, so the refusal is reported as a warning on the way through rather than
   * disappearing. Everything structural stays hard — a file with no attribution, or whose card
   * count contradicts its own `tracking.cards_final`, is not a published document, and no flag
   * makes it one.
   */
  allowUnvalidated?: boolean;
}

const LICENSE_URLS: Record<string, string> = {
  'CC BY-SA 4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
  'CC BY-SA 4.1': 'https://creativecommons.org/licenses/by-sa/4.1/',
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
};

/** The app renders English only; the pipeline plans per-language decks. */
export const SUPPORTED_LANGUAGE = 'en';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringField(raw: Record<string, unknown>, key: string): string | null {
  const value = raw[key];
  return typeof value === 'string' ? value.trim() : null;
}

/**
 * Validate one published document.
 *
 * Checks are ordered from "this file is not a deck document" to "this deck must
 * not be published", so the error a person sees names the closest true thing
 * about the file in front of them.
 */
export function parseDeckDocument(
  input: unknown,
  filePath: string,
  options: ParseOptions = {}
): LoadedDocument {
  if (!isRecord(input)) return fail(filePath, 'not a JSON object');

  for (const key of ['slug', 'source_url', 'revision_id', 'title', 'license', 'attribution'] as const) {
    const value = stringField(input, key);
    if (!value) return fail(filePath, `missing or empty "${key}"`);
  }
  const language = stringField(input, 'language') || SUPPORTED_LANGUAGE;
  if (language.toLowerCase() !== SUPPORTED_LANGUAGE) {
    return fail(filePath, `language "${language}" is not ${SUPPORTED_LANGUAGE}`);
  }
  if (!Array.isArray(input.chapters)) return fail(filePath, '"chapters" is not a list');

  const validation = input.validation;
  if (!isRecord(validation)) {
    // §8's one signal for the app. A document without a verdict was never through stage 8.
    return fail(filePath, 'missing "validation" (a published document carries stage 8\'s verdict)');
  }
  const warnings: string[] = [];
  if (validation.passed !== true) {
    // A deck that did not pass is a review-queue entry: text the pipeline itself rejected.
    if (!options.allowUnvalidated) {
      return fail(filePath, 'validation.passed is not true (a review-queue deck is not importable)');
    }
    warnings.push(
      `${filePath}: validation.passed is not true — imported by --force to be looked at, not published`
    );
  }

  const chapters: DeckDocumentChapter[] = [];
  let cardCount = 0;
  for (const [index, chapter] of input.chapters.entries()) {
    if (!isRecord(chapter)) return fail(filePath, `chapter ${index + 1} is not an object`);
    if (!Array.isArray(chapter.cards)) return fail(filePath, `chapter ${index + 1} has no card list`);
    const cards: DeckDocumentCard[] = [];
    for (const [cardIndex, card] of chapter.cards.entries()) {
      if (!isRecord(card)) return fail(filePath, `chapter ${index + 1} card ${cardIndex + 1} is not an object`);
      const text = stringField(card, 'text');
      if (!text) return fail(filePath, `chapter ${index + 1} card ${cardIndex + 1} has no text`);
      const range = card.sentence_range;
      if (
        !Array.isArray(range) ||
        range.length !== 2 ||
        !range.every((n) => typeof n === 'number' && Number.isInteger(n)) ||
        (range as number[])[0] > (range as number[])[1]
      ) {
        return fail(filePath, `chapter ${index + 1} card ${cardIndex + 1} has an invalid sentence_range`);
      }
      const roleRaw = card.role;
      const role =
        roleRaw === 'setup' || roleRaw === 'turn' || roleRaw === 'payoff' ? roleRaw : undefined;
      cards.push({
        sentence_range: range as [number, number],
        text,
        ...(typeof card.id === 'string' && card.id.trim() ? { id: card.id.trim() } : {}),
        ...(Array.isArray(card.sentence_ids) && card.sentence_ids.every((s) => typeof s === 'string')
          ? { sentence_ids: card.sentence_ids }
          : {}),
        ...(typeof card.source_start === 'number' ? { source_start: card.source_start } : {}),
        ...(typeof card.source_end === 'number' ? { source_end: card.source_end } : {}),
        ...(typeof card.paragraph_id === 'number' ? { paragraph_id: card.paragraph_id } : {}),
        ...(typeof card.section_title === 'string' && card.section_title.trim()
          ? { section_title: card.section_title.trim() }
          : {}),
        ...(typeof card.chapter_index === 'number' ? { chapter_index: card.chapter_index } : {}),
        ...(typeof card.chapter_title === 'string'
          ? { chapter_title: card.chapter_title.trim() || null }
          : card.chapter_title === null
            ? { chapter_title: null }
            : {}),
        ...(typeof card.is_chapter_start === 'boolean' ? { is_chapter_start: card.is_chapter_start } : {}),
        ...(role ? { role } : {}),
        ...(typeof card.passed === 'boolean' ? { passed: card.passed } : {}),
        ...(Array.isArray(card.fail_reasons) && card.fail_reasons.every((s) => typeof s === 'string')
          ? { fail_reasons: card.fail_reasons }
          : {}),
        ...(Array.isArray(card.repairs) && card.repairs.every((s) => typeof s === 'string')
          ? { repairs: card.repairs }
          : {}),
      });
      cardCount += 1;
    }
    const image = isRecord(chapter.image) ? (chapter.image as unknown as DeckDocumentImage) : null;
    chapters.push({
      title: stringField(chapter, 'title') || '',
      image: image && stringField(image as unknown as Record<string, unknown>, 'url') ? image : null,
      cards,
    });
  }

  if (cardCount === 0) return fail(filePath, 'the deck published no cards');

  const tracking = isRecord(validation) && isRecord(validation.tracking) ? (validation.tracking as DeckDocumentTracking) : undefined;
  if (tracking?.cards_final != null && tracking.cards_final !== cardCount) {
    // The document argues with itself: the cards here are not the cards that
    // were counted. Publishing either number would corrupt §9.3's metrics.
    return fail(filePath, `validation.tracking.cards_final is ${tracking.cards_final} but the document holds ${cardCount} cards`);
  }

  return {
    ok: true,
    path: filePath,
    warnings,
    document: {
      slug: stringField(input, 'slug')!,
      source_url: stringField(input, 'source_url')!,
      revision_id: stringField(input, 'revision_id')!,
      license: stringField(input, 'license')!,
      language,
      attribution: stringField(input, 'attribution')!,
      title: stringField(input, 'title')!,
      teaser: stringField(input, 'teaser') || '',
      chapters,
      validation: validation as unknown as DeckDocumentValidation,
      ...(isRecord(input.planner) ? { planner: input.planner } : {}),
      ...(isRecord(input.judge) ? { judge: input.judge } : {}),
    },
  };
}

function fail(filePath: string, error: string): LoadedDocument {
  return { ok: false, error, path: filePath };
}

export function loadDeckDocument(filePath: string, options: ParseOptions = {}): LoadedDocument {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    return fail(filePath, `unreadable: ${(err as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return fail(filePath, `not valid JSON: ${(err as Error).message}`);
  }
  return parseDeckDocument(parsed, filePath, options);
}

/** Every published document under a pipeline output directory. */
export function isDeckDocument(filePath: string): boolean {
  return /\.json$/i.test(filePath) && path.basename(filePath) !== 'review-queue.json';
}

/**
 * Resolve the argument to a list of candidate document paths.
 *
 * Three shapes, most-specific first: one file; a run directory (`<out>/published/`);
 * a `published/` directory itself. A directory is walked one level rather than
 * recursively so pointing at `out/` does not also pull in every per-deck
 * `deck.json` / `article.json` intermediate, which are internal shapes, not §8.
 */
export function discoverDeckDocuments(target: string): string[] {
  const resolved = path.resolve(target);
  if (!fs.existsSync(resolved)) return [];
  if (fs.statSync(resolved).isFile()) return [resolved];

  const published = path.join(resolved, 'published');
  const roots = fs.existsSync(published) ? [published] : [resolved];
  const found: string[] = [];
  for (const root of roots) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && isDeckDocument(entry.name)) found.push(path.join(root, entry.name));
    }
  }
  return found.sort();
}

/**
 * The article's sentences, for `DeckCard.sentences`.
 *
 * The pipeline writes `<run>/decks/<slug>/article.json` beside the deck, and the
 * app's own deck card carries the source sentences next to its text so the chunk
 * can be traced back. When that file is not there — a copied-out document, a
 * published-only directory — the sentence list is the card text itself rather
 * than a guess at the article.
 */
export function loadArticleSentences(document: DeckDocument, documentPath: string): string[] | null {
  const runRoot = path.dirname(path.dirname(path.dirname(documentPath))); // <run>/published/x.json
  const candidates = [
    path.join(runRoot, 'decks', document.slug, 'article.json'),
    path.join(path.dirname(documentPath), `${document.slug}.article.json`),
  ];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as { sentences?: unknown };
      const sentences = Array.isArray(parsed.sentences) ? parsed.sentences : null;
      if (!sentences) continue;
      const texts = sentences
        .map((sentence) =>
          isRecord(sentence as Record<string, unknown>)
            ? stringField(sentence as Record<string, unknown>, 'text') ||
              stringField(sentence as Record<string, unknown>, 'source_text')
            : typeof sentence === 'string'
              ? sentence
              : null
        )
        .filter((text): text is string => Boolean(text));
      if (texts.length > 0) return texts;
    } catch {
      // A malformed article sidecar is not a reason to lose the deck.
    }
  }
  return null;
}

export function licenseUrlFor(license: string): string | undefined {
  return LICENSE_URLS[license.trim()];
}
