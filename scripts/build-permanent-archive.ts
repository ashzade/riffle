import fs from 'fs';
import path from 'path';
import { inArray } from 'drizzle-orm';
import { DATA_DIR } from '../server/paths.js';
import { db, pool } from '../src/db/index.js';
import { topics } from '../src/db/schema.js';
import { RiffleCard } from '../server/types.js';
import {
  cleanCard,
  isVerbatimCard,
  MIN_FACTS,
  normalizeTopicKey,
  syncCardsToDatabase,
} from '../server/contentPool.js';
import { expandVerbatimCardToDeck } from '../server/sourcing/cardBuilder.js';
import { extractMediaKeys } from '../src/utils/mediaIdentity.js';
import {
  CURRENT_QUALITY_VERSION,
  detectDisputeLabel,
  isDisallowedContemporaryTopic,
  isDisallowedViolenceOrDeathTopic,
} from '../src/utils/snippetPipeline.js';
import { buildTakeaways, estimateReadSeconds } from '../server/chronology.js';

const CONTENT_POOL_FILE = path.resolve(DATA_DIR, 'contentPool.json');

function stripDuplicateFallbackImages(card: RiffleCard): RiffleCard {
  const usedMediaKeys = new Set<string>(
    extractMediaKeys(
      card.videoUrl ||
        (card.youtubeVideoId ? `yt:${card.youtubeVideoId}` : '') ||
        card.imageUrl ||
        card.videoThumbnailUrl ||
        ''
    )
  );

  const facts = (card.facts || []).map((fact) => {
    const asset =
      fact.videoUrl ||
      (fact.youtubeVideoId ? `yt:${fact.youtubeVideoId}` : '') ||
      fact.mediaUrl ||
      '';
    if (!asset) return fact;
    const keys = extractMediaKeys(asset);
    const hasDup = keys.some((k) => usedMediaKeys.has(k));
    if (hasDup && fact.mediaUrl && !fact.videoUrl && !fact.youtubeVideoId) {
      return {
        ...fact,
        mediaUrl: undefined,
        mediaType: 'text_dominant' as const,
        mediaTier: undefined,
        mediaSource: undefined,
        mediaAttribution: undefined,
        mediaCaption: undefined,
      };
    }
    for (const k of keys) usedMediaKeys.add(k);
    return fact;
  });

  return { ...card, facts };
}

function removeLegacyRevisionFields(card: RiffleCard): RiffleCard {
  const clone = { ...card } as RiffleCard & { sourceRevisionId?: unknown };
  delete clone.sourceRevisionId;
  return clone;
}

async function run(): Promise<void> {
  if (!fs.existsSync(CONTENT_POOL_FILE)) {
    console.log(`[BuildArchive] No content pool found at ${CONTENT_POOL_FILE}`);
    await pool?.end();
    return;
  }

  const raw = await fs.promises.readFile(CONTENT_POOL_FILE, 'utf-8');
  const loaded: RiffleCard[] = JSON.parse(raw);
  console.log(`[BuildArchive] Loaded ${loaded.length} raw records from ${CONTENT_POOL_FILE}`);

  const retiredIds = new Set<string>();
  const verbatimQueue: RiffleCard[] = [];
  const candidates: RiffleCard[] = [];

  for (const rawCard of loaded) {
    const card = removeLegacyRevisionFields(rawCard);
    const cats = card.metadata?.parentCategory ? [card.metadata.parentCategory] : [];

    if (
      (card.metadata?.sourceName as string) === 'loc' ||
      card.id.startsWith('loc-') ||
      card.mediaSource === 'Library of Congress' ||
      isDisallowedViolenceOrDeathTopic(card.title, card.hookSection?.rawText || '', cats) ||
      isDisallowedContemporaryTopic(`${card.title} ${card.hookSection?.rawText || ''}`, cats)
    ) {
      retiredIds.add(card.id);
      continue;
    }

    if (isVerbatimCard(card)) {
      verbatimQueue.push(card);
    } else {
      candidates.push(card);
    }
  }

  let expandedVerbatimCount = 0;
  const CONCURRENCY = 3;
  for (let i = 0; i < verbatimQueue.length; i += CONCURRENCY) {
    const chunk = verbatimQueue.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (vc) => {
        try {
          if (
            vc.metadata?.sourceName === 'dpla' ||
            vc.sourceUrl.includes('dp.la')
          ) {
            retiredIds.add(vc.id);
            return;
          }
          const expanded = await expandVerbatimCardToDeck(vc);
          if (expanded && (expanded.facts || []).length >= MIN_FACTS) {
            candidates.push(expanded);
            expandedVerbatimCount += 1;
          } else {
            retiredIds.add(vc.id);
          }
        } catch {
          retiredIds.add(vc.id);
        }
      })
    );
  }

  const seenTitles = new Set<string>();
  const finalPool: RiffleCard[] = [];
  let droppedIncomplete = 0;

  for (const candidate of candidates) {
    const cleaned = cleanCard(candidate);
    if (!cleaned || isVerbatimCard(cleaned) || (cleaned.facts || []).length < MIN_FACTS) {
      retiredIds.add(candidate.id);
      droppedIncomplete += 1;
      continue;
    }

    const titleKey = normalizeTopicKey(cleaned.title);
    if (!titleKey || seenTitles.has(titleKey)) {
      continue;
    }
    seenTitles.add(titleKey);

    const deduped = stripDuplicateFallbackImages(cleaned);
    const cats = deduped.metadata?.parentCategory ? [deduped.metadata.parentCategory] : [];
    const blob = `${deduped.hookSection.rawText} ${deduped.facts.map((f) => f.text).join(' ')}`;

    finalPool.push(
      removeLegacyRevisionFields({
        ...deduped,
        disputeLabel: deduped.disputeLabel ?? detectDisputeLabel(blob, cats),
        hasMoreChapters:
          typeof deduped.hasMoreChapters === 'boolean'
            ? deduped.hasMoreChapters
            : Boolean(deduped.chapters?.length) || /wikipedia\.org\/wiki\//i.test(deduped.sourceUrl),
        takeaways:
          deduped.takeaways && deduped.takeaways.length > 0
            ? deduped.takeaways
            : buildTakeaways(deduped.hookSection.rawText, deduped.facts),
        estimatedReadSeconds:
          deduped.estimatedReadSeconds ??
          estimateReadSeconds(deduped.hookSection.rawText, deduped.facts),
        qualityVersion: Math.max(deduped.qualityVersion ?? 0, CURRENT_QUALITY_VERSION),
      })
    );
  }

  await fs.promises.writeFile(CONTENT_POOL_FILE, JSON.stringify(finalPool, null, 2), 'utf-8');

  console.log(
    `[BuildArchive] Final permanent archive: ${finalPool.length} topics ` +
      `(expandedVerbatim=${expandedVerbatimCount}, droppedSafetyOrUnexpandable=${retiredIds.size}, droppedIncomplete=${droppedIncomplete})`
  );

  try {
    if (finalPool.length > 0) {
      await syncCardsToDatabase(finalPool);
    }
    const retiredList = Array.from(retiredIds);
    for (let i = 0; i < retiredList.length; i += 200) {
      const slice = retiredList.slice(i, i + 200);
      await db
        .update(topics)
        .set({ retiredAt: new Date() })
        .where(inArray(topics.id, slice));
    }
    console.log(`[BuildArchive] Synced ${finalPool.length} active + ${retiredList.length} soft-retired IDs to PostgreSQL.`);
  } catch (err) {
    console.warn('[BuildArchive] PostgreSQL sync notice (JSON updated cleanly):', err);
  }

  await pool?.end();
  process.exit(0);
}

run().catch(async (err) => {
  console.error('[BuildArchive] Fatal error:', err);
  await pool?.end().catch(() => {});
  process.exit(1);
});
