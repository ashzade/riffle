/**
 * Config-driven generic/broad topic filter for server paths.
 *
 * Mirrors `server/sensitivityFilter.ts`: reads optional overrides from
 * `DATA_DIR/genericTopicConfig.json` so operators can add custom blocked terms
 * or allowlist specific titles without a code change. Missing or malformed
 * files gracefully fall back to the built-in defaults in
 * `src/utils/genericTopicFilter.ts` and never throw.
 *
 * Config shape:
 *   {
 *     "blockedTitles": ["some broad topic"],
 *     "allowedTitles": ["Specific Exception"]
 *   }
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths.js';
import {
  evaluateGenericTopic,
  type GenericTopicFilterOptions,
  type GenericTopicVerdict,
} from '../src/utils/genericTopicFilter.js';

export type GenericTopicConfig = Required<GenericTopicFilterOptions>;

const CONFIG_FILE = path.join(DATA_DIR, 'genericTopicConfig.json');

let cachedConfig: GenericTopicConfig | null = null;
let cachedMtimeMs: number | null = null;

export function defaultGenericTopicConfig(): GenericTopicConfig {
  return {
    blockedTitles: [],
    allowedTitles: [],
  };
}

function strArrayOrWarn(v: unknown, fallback: string[], key: string): string[] {
  if (v === undefined) return fallback;
  if (!Array.isArray(v)) {
    console.warn(`[GenericTopicFilter] Config key "${key}" has wrong type (expected array); using default`);
    return fallback;
  }
  return v.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
}

/**
 * Loads `DATA_DIR/genericTopicConfig.json` with mtime-based caching so hot
 * `/api/feed` requests avoid repeated disk reads while edits take effect
 * immediately without restarting the server.
 */
export function loadGenericTopicConfig(): GenericTopicConfig {
  const defaults = defaultGenericTopicConfig();
  let stat: fs.Stats | null = null;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      stat = fs.statSync(CONFIG_FILE);
    }
  } catch {
    stat = null;
  }

  if (!stat) {
    cachedConfig = defaults;
    cachedMtimeMs = null;
    return defaults;
  }

  if (cachedConfig && cachedMtimeMs === stat.mtimeMs) {
    return cachedConfig;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
  } catch (err) {
    console.warn('[GenericTopicFilter] Could not parse genericTopicConfig.json, using defaults:', err);
    cachedConfig = defaults;
    cachedMtimeMs = stat.mtimeMs;
    return defaults;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.warn('[GenericTopicFilter] genericTopicConfig.json is not a JSON object; using defaults');
    cachedConfig = defaults;
    cachedMtimeMs = stat.mtimeMs;
    return defaults;
  }

  const file = parsed as Record<string, unknown>;
  const resolved: GenericTopicConfig = {
    blockedTitles: strArrayOrWarn(file.blockedTitles, defaults.blockedTitles, 'blockedTitles'),
    allowedTitles: strArrayOrWarn(file.allowedTitles, defaults.allowedTitles, 'allowedTitles'),
  };
  cachedConfig = resolved;
  cachedMtimeMs = stat.mtimeMs;
  return resolved;
}

/** Evaluates a topic title against the built-in generic-topic rules plus server config overrides. */
export function evaluateServerGenericTopic(
  title: string,
  config: GenericTopicConfig = loadGenericTopicConfig()
): GenericTopicVerdict {
  return evaluateGenericTopic(title, config);
}

/** True when a topic title is too generic/broad to serve or harvest. */
export function isServerGenericTopicExcluded(
  title: string,
  config: GenericTopicConfig = loadGenericTopicConfig()
): boolean {
  return evaluateGenericTopic(title, config).excluded;
}
