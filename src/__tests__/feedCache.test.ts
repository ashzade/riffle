import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveFeedBatch,
  loadFeedBatch,
  evictFeedTopics,
  clearFeedCache,
  _resetFeedCache,
} from '../services/feedCache';
import { TopicDirectoryItem } from '../types';

function fakeTopic(id: string): TopicDirectoryItem {
  return {
    id,
    slug: id.toLowerCase(),
    displayName: id,
    category: 'Test',
    searchQueries: [],
    cards: [],
  } as unknown as TopicDirectoryItem;
}

describe('feedCache — fresh-feed cache (W1.3)', () => {
  beforeEach(() => {
    _resetFeedCache();
  });

  it('saves and restores a batch', () => {
    saveFeedBatch([fakeTopic('a'), fakeTopic('b')]);
    const restored = loadFeedBatch();
    expect(restored.map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('evicts muted topics from the cache', () => {
    saveFeedBatch([fakeTopic('a'), fakeTopic('b'), fakeTopic('c')]);
    evictFeedTopics(['b']);
    expect(loadFeedBatch().map((t) => t.id)).toEqual(['a', 'c']);
  });

  it('evicting everything clears the cache', () => {
    saveFeedBatch([fakeTopic('a')]);
    evictFeedTopics(['a']);
    expect(loadFeedBatch()).toEqual([]);
  });

  it('clear removes the batch', () => {
    saveFeedBatch([fakeTopic('a')]);
    clearFeedCache();
    expect(loadFeedBatch()).toEqual([]);
  });

  it('empty batches are not cached', () => {
    saveFeedBatch([]);
    expect(loadFeedBatch()).toEqual([]);
  });
});
