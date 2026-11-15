import { useSyncExternalStore } from 'react';

/**
 * Client mirror of the server feature flags (docs/feed-improvements.md §5).
 *
 * The server is the source of truth (`server/featureFlags.ts`, served at
 * `GET /api/flags`). The client starts with all flags OFF (today's behavior)
 * and syncs once at boot. Components read flags through `useFeatureFlags()`
 * (stable snapshot reference → no re-render churn) or `getFeatureFlags()`
 * for non-React code paths.
 */
export interface ClientFeatureFlags {
  introCadence: boolean;
  freshCache: boolean;
  pools: boolean;
  thumbsDown: boolean;
  tips: boolean;
  helpGesture: boolean;
  downReasonPrompt: boolean;
}

const DEFAULTS: ClientFeatureFlags = {
  introCadence: false,
  freshCache: false,
  pools: false,
  thumbsDown: false,
  tips: false,
  helpGesture: false,
  downReasonPrompt: false,
};

let current: ClientFeatureFlags = { ...DEFAULTS };
const listeners = new Set<() => void>();

export function getFeatureFlags(): ClientFeatureFlags {
  return current;
}

export function setFeatureFlags(patch: Partial<ClientFeatureFlags>): void {
  current = { ...current, ...patch };
  listeners.forEach((l) => l());
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Fetch the server's flag state and merge it in. Safe to call once at boot;
 * failures keep the all-off defaults (today's behavior).
 */
export async function syncFeatureFlags(): Promise<void> {
  try {
    const res = await fetch('/api/flags');
    if (!res.ok) return;
    const data = (await res.json()) as { flags?: Partial<ClientFeatureFlags> };
    if (data?.flags) setFeatureFlags(data.flags);
  } catch {
    // Offline / server unreachable — stay on defaults.
  }
}

/** React binding: re-renders the consumer when the flags sync in. */
export function useFeatureFlags(): ClientFeatureFlags {
  return useSyncExternalStore(subscribeFeatureFlags, getFeatureFlags, getFeatureFlags);
}
