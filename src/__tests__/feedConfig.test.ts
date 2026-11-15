import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CLIENT_FEED_CONFIG,
  getClientFeedConfig,
  configureClientFeed,
  resetClientFeedConfig,
} from '../config/feedConfig';

describe('client feedConfig (W0.1)', () => {
  it('matches the addendum defaults', () => {
    const cfg = getClientFeedConfig();
    expect(cfg.introReturnDays).toBe(14); // §2
    expect(cfg.tipMaxShown).toBe(2); // §6
    expect(cfg.tipMaxPerSession).toBe(1); // §6
    expect(cfg.meaningfulImpressionMinVisibleMs).toBe(1000); // §4.1
    expect(cfg.helpSwipeMinDx).toBe(45); // §7
    expect(cfg.helpSwipeDominanceRatio).toBe(1.4); // §7
  });

  it('configureClientFeed() overrides a subset; reset restores defaults', () => {
    configureClientFeed({ introReturnDays: 7 });
    expect(getClientFeedConfig().introReturnDays).toBe(7);
    expect(getClientFeedConfig().tipMaxShown).toBe(DEFAULT_CLIENT_FEED_CONFIG.tipMaxShown);
    resetClientFeedConfig();
    expect(getClientFeedConfig()).toEqual(DEFAULT_CLIENT_FEED_CONFIG);
  });
});
