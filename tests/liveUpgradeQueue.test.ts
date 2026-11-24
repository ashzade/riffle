/**
 * The live-upgrade queue must survive a restart (docs: free-plan instances
 * sleep and redeploy mid-flight). These tests pin the disk round-trip without
 * any network: LIVE_UPGRADE_DRAIN=0 keeps the queue from fetching, and each
 * test gets a throwaway DATA_DIR written before contentPool resolves its
 * paths.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-upgrade-queue-'));
process.env.DATA_DIR = dataDir;
process.env.LIVE_UPGRADE_DRAIN = '0';

const {
  queueLiveTopicUpgrade,
  persistLiveUpgradeQueue,
  restoreLiveTopicUpgradeQueue,
  getLiveUpgradeQueueDepth,
} = await import('../server/contentPool.js');

const QUEUE_FILE = path.join(dataDir, 'liveTopicUpgrades.json');

test('queued upgrades persist to disk and restore after a "restart"', () => {
  const before = getLiveUpgradeQueueDepth();
  const result = queueLiveTopicUpgrade('The Durable Ghost Ship', 'Historical mystery');
  assert.equal(result.queued, true);
  assert.equal(getLiveUpgradeQueueDepth(), before + 1);
  assert.deepEqual(queueLiveTopicUpgrade('The Durable Ghost Ship'), {
    queued: false,
    reason: 'already_queued',
  });

  persistLiveUpgradeQueue();
  const saved = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf-8'));
  assert.equal(saved.queued.length, before + 1);
  assert.ok(saved.queued.some((j: { title: string }) => j.title === 'The Durable Ghost Ship'));
});

test('restore re-arms pending jobs and skips exhausted ones', () => {
  fs.writeFileSync(
    QUEUE_FILE,
    JSON.stringify({
      savedAt: new Date().toISOString(),
      queued: [
        { key: 'from disk topic', title: 'From Disk Topic', group: 'HISTORICAL_MYSTERY', category: 'x', attempts: 0 },
        { key: 'dead topic', title: 'Dead Topic', group: 'HISTORICAL_MYSTERY', category: 'x', attempts: 9 },
      ],
    }),
    'utf-8'
  );
  const before = getLiveUpgradeQueueDepth();
  const restored = restoreLiveTopicUpgradeQueue();
  assert.equal(restored, 1, 'only the job with attempts left comes back');
  assert.equal(getLiveUpgradeQueueDepth(), before + 1);
});

test('a missing or corrupt queue file restores nothing and throws nothing', () => {
  fs.writeFileSync(QUEUE_FILE, '{not json', 'utf-8');
  assert.equal(restoreLiveTopicUpgradeQueue(), 0);
  fs.rmSync(QUEUE_FILE);
  assert.equal(restoreLiveTopicUpgradeQueue(), 0);
});
