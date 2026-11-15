/**
 * Feature flags for the feed-improvements rollout
 * (docs/feed-improvements-implementation-plan.md W0.2, docs/feed-improvements.md §6).
 *
 * Each rollout item is behind its own flag so it can be compared against the
 * current behavior:
 *   1. intro_cadence        — 14-day intro return + help gesture hint
 *   2. fresh_cache          — client fresh-feed batch cache
 *   3. pools                — five-pool engine + variety rules + 24h resurfacing
 *   4. thumbs_down_shadow   — new dislike algorithm computed + logged, no ranking effect
 *      thumbs_down          — new dislike algorithm affects ranking
 *   5. tips                 — contextual tips
 *
 * All flags default OFF. Enable per-deployment via env vars:
 *   FF_INTRO_CADENCE=on  FF_FRESH_CACHE=on  FF_POOLS=on
 *   FF_THUMBS_DOWN_SHADOW=on  FF_THUMBS_DOWN=on  FF_TIPS=on
 *   FF_HELP_GESTURE=on  FF_DOWN_REASON_PROMPT=on
 *
 * The client mirrors server state via `GET /api/flags`.
 */
export type FeatureFlagName =
  | 'intro_cadence'
  | 'fresh_cache'
  | 'pools'
  | 'thumbs_down_shadow'
  | 'thumbs_down'
  | 'tips'
  | 'help_gesture'
  | 'down_reason_prompt';

const DEFAULT_FLAGS: Record<FeatureFlagName, boolean> = {
  intro_cadence: false,
  fresh_cache: false,
  pools: false,
  thumbs_down_shadow: false,
  thumbs_down: false,
  tips: false,
  help_gesture: false,
  down_reason_prompt: false,
};

const FLAG_ENV_KEYS: Record<FeatureFlagName, string> = {
  intro_cadence: 'FF_INTRO_CADENCE',
  fresh_cache: 'FF_FRESH_CACHE',
  pools: 'FF_POOLS',
  thumbs_down_shadow: 'FF_THUMBS_DOWN_SHADOW',
  thumbs_down: 'FF_THUMBS_DOWN',
  tips: 'FF_TIPS',
  help_gesture: 'FF_HELP_GESTURE',
  down_reason_prompt: 'FF_DOWN_REASON_PROMPT',
};

function parseFlagValue(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  const v = raw.trim().toLowerCase();
  if (v === '') return undefined;
  return v === 'on' || v === 'true' || v === '1';
}

let flags: Record<FeatureFlagName, boolean> = { ...DEFAULT_FLAGS };

/**
 * Re-read env vars into the flag table. Called at boot; exported so tests
 * (and future runtime toggles) can refresh without a restart.
 */
export function applyFlagEnvOverrides(): void {
  const next: Record<FeatureFlagName, boolean> = { ...DEFAULT_FLAGS };
  for (const name of Object.keys(FLAG_ENV_KEYS) as FeatureFlagName[]) {
    const value = parseFlagValue(process.env[FLAG_ENV_KEYS[name]]);
    if (value !== undefined) next[name] = value;
  }
  flags = next;
}

/** Is a single flag enabled? */
export function isFeatureEnabled(name: FeatureFlagName): boolean {
  return flags[name];
}

/** Full flag table (served by `GET /api/flags` for the client). */
export function getFeatureFlags(): Record<FeatureFlagName, boolean> {
  return { ...flags };
}

/** Override flags at runtime (tests / admin). */
export function setFeatureFlags(overrides: Partial<Record<FeatureFlagName, boolean>>): void {
  flags = { ...flags, ...overrides };
}

/** Reset to defaults (used by tests). */
export function resetFeatureFlags(): void {
  flags = { ...DEFAULT_FLAGS };
}
