import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getFeatureFlags,
  isFeatureEnabled,
  setFeatureFlags,
  resetFeatureFlags,
  applyFlagEnvOverrides,
} from '../featureFlags.js';

const ALL_FLAGS = [
  'intro_cadence',
  'fresh_cache',
  'pools',
  'thumbs_down_shadow',
  'thumbs_down',
  'tips',
  'help_gesture',
  'down_reason_prompt',
] as const;

describe('featureFlags', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ALL_FLAGS.map((f) => `FF_${f.toUpperCase()}`);

  beforeEach(() => {
    resetFeatureFlags();
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it('all flags default off (rollout starts at current behavior)', () => {
    const flags = getFeatureFlags();
    for (const name of ALL_FLAGS) expect(flags[name]).toBe(false);
  });

  it('env vars enable flags; on/true/1 are truthy, off/0/false are falsy', () => {
    process.env.FF_POOLS = 'on';
    process.env.FF_TIPS = 'true';
    process.env.FF_INTRO_CADENCE = '1';
    process.env.FF_FRESH_CACHE = 'off';
    applyFlagEnvOverrides();
    expect(isFeatureEnabled('pools')).toBe(true);
    expect(isFeatureEnabled('tips')).toBe(true);
    expect(isFeatureEnabled('intro_cadence')).toBe(true);
    expect(isFeatureEnabled('fresh_cache')).toBe(false);
  });

  it('setFeatureFlags() overrides at runtime and getFeatureFlags() returns a copy', () => {
    setFeatureFlags({ thumbs_down_shadow: true });
    expect(isFeatureEnabled('thumbs_down_shadow')).toBe(true);
    const snapshot = getFeatureFlags();
    snapshot.thumbs_down = true;
    expect(isFeatureEnabled('thumbs_down')).toBe(false);
  });
});
