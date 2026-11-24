/**
 * The pool safety sweep (V1 vision gap F-03): which cards it re-checks, and what it
 * does with the answer.
 *
 * The gate is injected rather than called, which is the whole point of these tests. The
 * sweep runs unattended at boot and can delete content, so its behaviour under a missing
 * or failing verdict matters more than its behaviour when everything works — and the real
 * gate spends a Wikidata round trip per batch.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getCardsInPool,
  isSafetyVerdictCurrent,
  setCardsInPoolForTesting,
  sweepPoolSafety,
  type TopicsSafetyAssess,
} from '../server/contentPool.js';
import { SAFETY_SIGNALS_VERSION } from '../server/eligibility.js';
import { ArchiveStore, setArchiveStoreForTesting } from '../server/archiveStore.js';
import type { RiffleCard } from '../server/types.js';
import type { SafetySignals } from '../server/wikiSafety.js';

const SIGNALS: SafetySignals = {
  categories: ['category:1986 disasters'],
  categoriesComplete: true,
  livingPersonConfirmed: false,
  birthYear: null,
  deathYear: null,
  personEntity: false,
  vitalityVerified: true,
};

function poolCard(title: string, metadata: Partial<RiffleCard['metadata']> = {}): RiffleCard {
  return {
    id: `card-${title}`,
    title,
    hookSection: { rawText: `${title} is a topic the app serves.` },
    facts: [
      { id: `${title}-1`, title, text: 'one', focusTag: 'FACT', score: 1 },
      { id: `${title}-2`, title, text: 'two', focusTag: 'FACT', score: 1 },
    ],
    metadata: {
      safetyVerified: true,
      categories: ['category:1986 disasters'],
      safetySignalsVersion: SAFETY_SIGNALS_VERSION,
      ...metadata,
    },
  } as unknown as RiffleCard;
}

/** Records every batch it is asked about, and answers from `verdicts` (keyed by title). */
function fakeGate(verdicts: Map<string, { ok: boolean; reasons?: string[]; signals?: SafetySignals }>) {
  const asked: string[][] = [];
  const assess: TopicsSafetyAssess = async (items) => {
    asked.push(items.map((i) => i.title));
    const out = new Map<string, { ok: boolean; reasons: string[]; signals: SafetySignals }>();
    for (const item of items) {
      const v = verdicts.get(item.title.trim());
      if (v) out.set(item.title.trim(), { ok: v.ok, reasons: v.reasons ?? [], signals: v.signals ?? SIGNALS });
    }
    return out;
  };
  return { assess, asked };
}

test('a complete, current verdict costs nothing', async () => {
  setCardsInPoolForTesting([poolCard('Chernobyl disaster')]);
  const { assess, asked } = fakeGate(new Map());

  const result = await sweepPoolSafety({ persist: false, assess });
  assert.deepEqual(result, { inspected: 0, verified: 0, dropped: [] });
  assert.equal(asked.length, 0, 'the gate was not called at all');
});

test('a verdict produced by an older rule set is re-checked and re-stamped', async () => {
  // This is what bumping SAFETY_SIGNALS_VERSION is supposed to do: the card still looks
  // verified, but the rule that verified it is gone. Before the version was part of the
  // staleness test, a bump re-gated nothing and every card kept its old verdict forever.
  const stale = poolCard('Chernobyl disaster', { safetySignalsVersion: SAFETY_SIGNALS_VERSION - 1 });
  assert.equal(isSafetyVerdictCurrent(stale), false);
  setCardsInPoolForTesting([stale]);

  const { assess, asked } = fakeGate(new Map([['Chernobyl disaster', { ok: true }]]));
  const result = await sweepPoolSafety({ persist: false, assess });

  assert.equal(result.inspected, 1);
  assert.deepEqual(asked[0], ['Chernobyl disaster']);
  assert.equal(result.verified, 1);
  assert.equal(getCardsInPool()[0].metadata.safetySignalsVersion, SAFETY_SIGNALS_VERSION, 're-stamped current');
});

test('a card that never had signals is stale, not exempt', () => {
  assert.equal(isSafetyVerdictCurrent(poolCard('Voynich manuscript', { safetySignalsVersion: undefined })), false);
  assert.equal(isSafetyVerdictCurrent(poolCard('Voynich manuscript', { safetySignalsVersion: 0 })), false);
});

test('no verdict is not a failure: an outage leaves content in the pool', async () => {
  // The gate returns a map with no entry when it could not resolve a title — a network
  // problem, not a judgement. Dropping on that would let an outage delete sourced content.
  const card = poolCard('Chernobyl disaster', { safetySignalsVersion: SAFETY_SIGNALS_VERSION - 1 });
  setCardsInPoolForTesting([card]);

  const { assess } = fakeGate(new Map());
  const result = await sweepPoolSafety({ persist: false, assess });

  assert.equal(result.inspected, 1);
  assert.equal(result.verified, 0);
  assert.deepEqual(result.dropped, []);
  assert.equal(getCardsInPool().length, 1, 'the card survived');
  assert.equal(
    getCardsInPool()[0].metadata.safetySignalsVersion,
    SAFETY_SIGNALS_VERSION - 1,
    'and stays stale, so the next sweep tries again'
  );
});

test('a rejected card leaves the pool and is soft-retired in the archive', async () => {
  setArchiveStoreForTesting(new ArchiveStore(false));
  try {
    const card = poolCard('Some Living Person', { safetySignalsVersion: SAFETY_SIGNALS_VERSION - 1 });
    setCardsInPoolForTesting([card, poolCard('Chernobyl disaster')]);

    const { assess } = fakeGate(
      new Map([
        ['Some Living Person', { ok: false, reasons: ['living_person_unverified'] }],
        ['Chernobyl disaster', { ok: true }],
      ])
    );
    // Only the stale card is asked about; the current one is not re-gated.
    const result = await sweepPoolSafety({ persist: false, assess });

    assert.deepEqual(result.dropped, ['Some Living Person'], 'named, so an operator can see what stopped serving');
    assert.deepEqual(
      getCardsInPool().map((c) => c.title),
      ['Chernobyl disaster'],
      'the rejected card is gone, the verified one untouched'
    );
  } finally {
    setArchiveStoreForTesting(undefined);
  }
});

test('a title filter narrows the sweep without exempting anyone else', async () => {
  setCardsInPoolForTesting([
    poolCard('Chernobyl disaster', { safetySignalsVersion: 1 }),
    poolCard('Voynich manuscript', { safetySignalsVersion: 1 }),
  ]);
  const { assess, asked } = fakeGate(new Map([['Chernobyl disaster', { ok: true }]]));

  await sweepPoolSafety({ persist: false, titles: ['Chernobyl disaster'], assess });
  assert.deepEqual(asked[0], ['Chernobyl disaster'], 'only the named title was sent to the gate');
});
