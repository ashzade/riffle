import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Redirect the JSON stores to a temp dir BEFORE importing the store modules
// (server/paths.ts resolves DATA_DIR at import time).
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-test-'));
process.env.DATA_DIR = tmpDir;

// Top-level await so the env redirect runs before module evaluation.
const { muteCard, unmuteCard, isMuted, getMutedCardIds, initMuteStore, _resetMuteStore } =
  await import('../muteStore.js');

const DEVICE = 'device_test';

describe('muteStore — personal topic mute (W1.4)', () => {
  beforeAll(async () => {
    await initMuteStore();
  });

  it('mutes and unmutes a card for a device', () => {
    _resetMuteStore();
    expect(isMuted(DEVICE, 'c1')).toBe(false);
    muteCard(DEVICE, 'c1');
    expect(isMuted(DEVICE, 'c1')).toBe(true);
    unmuteCard(DEVICE, 'c1');
    expect(isMuted(DEVICE, 'c1')).toBe(false);
  });

  it('mutes are per-device and independent per card', () => {
    _resetMuteStore();
    muteCard(DEVICE, 'a');
    muteCard(DEVICE, 'b');
    unmuteCard(DEVICE, 'a');
    expect(isMuted(DEVICE, 'a')).toBe(false);
    expect(isMuted(DEVICE, 'b')).toBe(true);
    expect(isMuted('other_device', 'b')).toBe(false);
    expect([...getMutedCardIds(DEVICE)]).toEqual(['b']);
  });
});
