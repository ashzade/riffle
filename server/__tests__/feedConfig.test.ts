import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_FEED_CONFIG,
  getFeedConfig,
  configureFeed,
  resetFeedConfig,
  applyFeedEnvOverrides,
} from '../feedConfig.js';

describe('feedConfig', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'FEED_RESURFACE_COOLDOWN_MS',
    'FEED_INTRO_RETURN_DAYS',
    'FEED_DAMPENER_GAMMA',
    'FEED_DISLIKE_PRIOR_K',
    'FEED_ANCHOR_SLOTS',
    'FEED_SKIPPED_SLOTS',
  ];

  beforeEach(() => {
    resetFeedConfig();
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

  it('exposes the addendum defaults as named constants', () => {
    const cfg = getFeedConfig();
    expect(cfg.resurfaceCooldownMs).toBe(24 * 60 * 60 * 1000); // §1
    expect(cfg.resurfaceMaxAppearances).toBe(2); // §1
    expect(cfg.introReturnDays).toBe(14); // §2
    expect(cfg.anchorSlots).toEqual([1]); // §5
    expect(cfg.newArrivalsMax).toBe(2); // §5
    expect(cfg.newArrivalsMaxAgeDays).toBe(14); // §5
    expect(cfg.skippedSlots).toEqual([4, 8]); // §5
    expect(cfg.wildcardMax).toBe(2); // §5
    expect(cfg.probationFraction).toBe(0.05); // §4
    expect(cfg.dislikePriorK).toBe(30); // §4
    expect(cfg.dampenerGamma).toBe(0.6); // §4
    expect(cfg.dampenerFloor).toBe(0.25); // §4
    expect(cfg.recencyHalfLifeDays).toBe(90); // §4
    expect(cfg.affinityPenaltyHalfLifeDays).toBe(30); // §4
    expect(cfg.affinityPenaltyFloor).toBe(0.3); // §4
    expect(cfg.dampenSlots).toBe(10); // §4
    expect(cfg.dampenSharedTagThreshold).toBe(2); // §4
    expect(cfg.tipMaxShown).toBe(2); // §6
    expect(cfg.tipMaxPerSession).toBe(1); // §6
    expect(cfg.meaningfulImpressionMinVisibleMs).toBe(1000); // §4.1
  });

  it('configureFeed() overrides a subset without touching the rest', () => {
    configureFeed({ dampenerGamma: 1.2 });
    const cfg = getFeedConfig();
    expect(cfg.dampenerGamma).toBe(1.2);
    expect(cfg.dislikePriorK).toBe(DEFAULT_FEED_CONFIG.dislikePriorK);
  });

  it('configureFeed() copies slot arrays (no shared mutable references)', () => {
    const slots = [2, 3];
    configureFeed({ skippedSlots: slots });
    slots.push(99);
    expect(getFeedConfig().skippedSlots).toEqual([2, 3]);
  });

  it('applyFeedEnvOverrides() reads FEED_* variables', () => {
    process.env.FEED_RESURFACE_COOLDOWN_MS = '3600000';
    process.env.FEED_INTRO_RETURN_DAYS = '7';
    process.env.FEED_DAMPENER_GAMMA = '1.5';
    process.env.FEED_ANCHOR_SLOTS = '1,2';
    process.env.FEED_SKIPPED_SLOTS = '5';
    applyFeedEnvOverrides();
    const cfg = getFeedConfig();
    expect(cfg.resurfaceCooldownMs).toBe(3600000);
    expect(cfg.introReturnDays).toBe(7);
    expect(cfg.dampenerGamma).toBe(1.5);
    expect(cfg.anchorSlots).toEqual([1, 2]);
    expect(cfg.skippedSlots).toEqual([5]);
  });

  it('applyFeedEnvOverrides() ignores malformed values', () => {
    process.env.FEED_DAMPENER_GAMMA = 'not-a-number';
    process.env.FEED_ANCHOR_SLOTS = 'a,b';
    applyFeedEnvOverrides();
    const cfg = getFeedConfig();
    expect(cfg.dampenerGamma).toBe(DEFAULT_FEED_CONFIG.dampenerGamma);
    expect(cfg.anchorSlots).toEqual(DEFAULT_FEED_CONFIG.anchorSlots);
  });
});
