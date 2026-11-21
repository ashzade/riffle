/**
 * "Dive deeper" (docs/v2/phase_4 task 4): convert ordered post-deck
 * chapters (docs/v2/phase_2 task 2 ingestion) into the same slide format as
 * the initial deck's fact cards, so chapter slides drop straight into the
 * existing horizontal carousel ahead of the End-of-Deck summary card.
 */

import { FeedCard } from '../types';
import { TopicChapterDTO } from '../services/feedService';
import { ensureTerminalPunctuation } from './sentenceChunk';
import { normalizeMediaSlots } from './mediaSlots';

export function chapterCardId(topicId: string, chapterIndex: number, passageIndex: number): string {
  return `${topicId}::chapter-${chapterIndex}-${passageIndex}`;
}

/**
 * One passage = one slide (micro-content modularization: 160–260 chars).
 * The chapter's media (if any) rides on the chapter's first slide only.
 */
export function chaptersToFeedCards(
  chapters: TopicChapterDTO[],
  topicId: string,
  topicTitle: string,
  sourceUrl: string
): FeedCard[] {
  const cards: FeedCard[] = [];
  for (const ch of chapters) {
    const passages = ch.passages || [];
    for (let i = 0; i < passages.length; i += 1) {
      const passage = (passages[i] || '').trim();
      if (!passage) continue;
      const isFirstOfChapter = i === 0;
      const isVideoChapter = isFirstOfChapter && ch.mediaType === 'video' && Boolean(ch.mediaUrl);
      // A chapter row has ONE media column, so a `video` chapter can carry a
      // still (or a `yt:<id>` identity). Slot invariants keep it out of <video>
      // and, when it names a YouTube clip, turn it back into the embed.
      cards.push(normalizeMediaSlots({
        id: chapterCardId(topicId, ch.chapterIndex, i),
        topicId,
        topicSlug: '',
        topicDisplayName: topicTitle,
        cardType: 'statement',
        title: ch.sectionTitle || topicTitle,
        focusTag: ch.sectionTitle?.trim() || 'CHAPTER',
        labelSource: 'section',
        extractText: ensureTerminalPunctuation(passage),
        mediaUrl: isFirstOfChapter ? ch.mediaUrl ?? undefined : undefined,
        videoUrl: isVideoChapter ? ch.mediaUrl ?? undefined : undefined,
        mediaType: isFirstOfChapter ? ch.mediaType ?? undefined : undefined,
        mediaAttribution: ch.mediaAttribution ?? undefined,
        sourceUrl,
        citationsCount: 0,
        historicalRevisions: 0,
        globalDailyReaders: 0,
        wikipediaClicks: 0,
        citationClicks: 0,
        dwellTimeSeconds: 0,
        attentionVelocity: 0,
        articleWordCount: passage.split(/\s+/).filter(Boolean).length,
        internalLinksDegree: 0,
      }));
    }
  }
  return cards;
}
