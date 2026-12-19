/**
 * Read-only audit for stored Riffle decks: reports topics whose cards jump
 * mid-context (unresolved inner object pronouns, dangling opening pronouns,
 * skipped-sentence connectives, or missing chapter labels across decks).
 *
 * Usage: npx tsx scripts/auditDeckFlow.ts [path/to/contentPool.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { readerTest, type DeckCard } from '../src/utils/cardFlow.js';

interface StoredCard {
  id: string;
  title: string;
  hookSection?: { rawText?: string };
  deck?: DeckCard[];
  facts?: Array<{ title?: string; text: string; sourceSection?: string }>;
}

const DEFAULT_POOL_PATH = path.resolve('data/contentPool.json');
const targetPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_POOL_PATH;

if (!fs.existsSync(targetPath)) {
  console.log(`No pool file found at ${targetPath}. Pass a JSON pool path as argv[2] to audit.`);
  process.exit(0);
}

const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
const cards: StoredCard[] = Array.isArray(raw) ? raw : Array.isArray(raw?.cards) ? raw.cards : [];

let flaggedTopics = 0;
for (const topic of cards) {
  const hook = topic.hookSection?.rawText?.trim() || '';
  const deck = Array.isArray(topic.deck) ? topic.deck : [];
  const findings: string[] = [];

  if (deck.length > 0) {
    const prior: DeckCard[] = hook
      ? [{
          text: hook,
          sentences: [hook],
          sourceStart: -1,
          sourceEnd: -1,
          passed: true,
          failReasons: [],
          repairs: [],
        }]
      : [];

    for (let i = 0; i < deck.length; i++) {
      const card = deck[i];
      const sentences = card.sentences?.length ? card.sentences : [card.text];
      const fails = readerTest(
        { sentences, sourceStart: card.sourceStart, chapterIndex: card.chapterIndex },
        prior,
        { articleTitle: topic.title }
      );
      if (fails.length > 0) {
        findings.push(`slide ${i + 1}: [${fails.join(', ')}] "${card.text.slice(0, 90)}"`);
      }
      prior.push(card);
    }
  } else if (Array.isArray(topic.facts) && topic.facts.length > 0) {
    const prior: DeckCard[] = hook
      ? [{
          text: hook,
          sentences: [hook],
          sourceStart: -1,
          sourceEnd: -1,
          passed: true,
          failReasons: [],
          repairs: [],
        }]
      : [];

    for (let i = 0; i < topic.facts.length; i++) {
      const fact = topic.facts[i];
      const fails = readerTest(
        { sentences: [fact.text] },
        prior,
        { articleTitle: topic.title }
      );
      if (fails.length > 0) {
        findings.push(`fact ${i + 1}: [${fails.join(', ')}] "${fact.text.slice(0, 90)}"`);
      }
      prior.push({
        text: fact.text,
        sentences: [fact.text],
        sourceStart: i,
        sourceEnd: i,
        passed: true,
        failReasons: [],
        repairs: [],
      });
    }
  }

  if (findings.length > 0) {
    flaggedTopics += 1;
    console.log(`\n${topic.title} (${findings.length} jump${findings.length === 1 ? '' : 's'}):`);
    for (const f of findings) console.log(`  - ${f}`);
  }
}

console.log(`\nAudited ${cards.length} topic(s); ${flaggedTopics} flagged for flow review.`);
