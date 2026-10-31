import { TopicDirectoryItem } from '../types';

/**
 * Shuffled Discovery Algorithm
 * Implements an intelligent Fisher-Yates shuffle with category interleaving
 * so that no two consecutive topics belong to the exact same category,
 * ensuring each session visit feels surprising, varied, and fresh.
 */
export function shuffleDiscoveryFeed(topics: TopicDirectoryItem[]): TopicDirectoryItem[] {
  if (!topics || topics.length <= 1) return [...topics];

  // 1. Initial Fisher-Yates shuffle
  const pool = [...topics];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  // 2. Interleave to prevent back-to-back identical categories
  const result: TopicDirectoryItem[] = [pool[0]];
  const remaining = pool.slice(1);

  while (remaining.length > 0) {
    const lastCategory = result[result.length - 1].category;
    
    // Find next topic with a different category
    const diffIndex = remaining.findIndex((t) => t.category !== lastCategory);

    if (diffIndex !== -1) {
      result.push(remaining.splice(diffIndex, 1)[0]);
    } else {
      // If only matching categories remain, append the rest
      result.push(...remaining);
      break;
    }
  }

  return result;
}
