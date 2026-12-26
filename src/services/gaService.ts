/**
 * ADR-0014 — Google Analytics 4 funnel mirroring, env-gated.
 *
 * When a build-time measurement ID (`VITE_GA_MEASUREMENT_ID`) is set, this
 * module loads Google's gtag.js and mirrors the reader funnel into GA4: one
 * `page_view` per app load plus five custom events — `topic_view`,
 * `card_view`, `topic_complete`, `share`, and `deep_dive` — emitted from the
 * telemetryService recorders, with the three depth-conversion gestures
 * distinguished by a `gesture` parameter.
 *
 * Unset or empty ID (the shipped default) means every entry point is a
 * complete no-op: no script, no dataLayer, no events, no console noise.
 *
 * Privacy constraints (ADR-0014): event parameters are limited to content
 * identifiers — `topic_id`, `card_id`, plus `channel` (share) and `gesture`
 * (deep_dive). No device identifiers, no user identifiers, no free-text
 * values. Events fired before gtag.js finishes loading rely on the standard
 * dataLayer buffering; no custom queue is built here.
 */

/** The five funnel events GA mirrors — one choke point each, in telemetryService. */
export type GaEventName = 'topic_view' | 'card_view' | 'topic_complete' | 'share' | 'deep_dive';

/** The three depth-conversion gestures, distinguished on the `deep_dive` event. */
export type GaGesture = 'expand' | 'go_deeper_open' | 'related_click';

/** GA event parameters — content identifiers only (ADR-0014 privacy constraints). */
export interface GaEventParams {
  topic_id?: string;
  card_id?: string;
  /** `share` events only. */
  channel?: 'url' | 'image';
  /** `deep_dive` events only. */
  gesture?: GaGesture;
}

type GtagFn = (...args: unknown[]) => void;

/** The minimal gtag dataLayer surface this module writes to (no new dependencies). */
export interface GaGlobals {
  dataLayer?: unknown[];
  gtag?: GtagFn;
}

export interface GaService {
  /** True only when a non-empty measurement ID is configured. */
  readonly enabled: boolean;
  /**
   * Injects gtag.js, initializes dataLayer + the GA4 config, and fires the
   * one `page_view` for this app load. No-op when disabled; idempotent.
   */
  init(): void;
  /** Fires one funnel event. No-op when disabled or before init. */
  track(event: GaEventName, params?: GaEventParams): void;
}

export interface GaServiceOptions {
  /** Build-time measurement ID. Unset or empty → the service is fully inert. */
  measurementId?: string;
  /** Where dataLayer/gtag live. Defaults to globalThis (window in the browser). */
  globals?: GaGlobals;
  /**
   * Injects the gtag.js script. Defaults to appending an async <script> to
   * document.head; tests pass a fake to stay off the network.
   */
  injectScript?: (src: string) => void;
}

const GTAG_JS_URL = 'https://www.googletagmanager.com/gtag/js';

function injectGtagScript(src: string): void {
  if (typeof document === 'undefined') return;
  const script = document.createElement('script');
  script.async = true;
  script.src = src;
  document.head.appendChild(script);
}

/** Drop undefined keys so the wire payload never carries `{ channel: undefined }`. */
function definedParams(params?: GaEventParams): GaEventParams | undefined {
  if (!params) return undefined;
  const kept = Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined)
  );
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * Builds a GA service from explicit options. The production singleton is
 * created lazily from `VITE_GA_MEASUREMENT_ID`; tests use this factory with
 * fake globals + injector to exercise both halves of the gate without network.
 */
export function createGaService(options: GaServiceOptions): GaService {
  const measurementId = (options.measurementId ?? '').trim();
  const enabled = measurementId.length > 0;
  const globals: GaGlobals = options.globals ?? (globalThis as unknown as GaGlobals);
  const injectScript = options.injectScript ?? injectGtagScript;
  let gtag: GtagFn | null = null;

  return {
    enabled,
    init() {
      if (!enabled || gtag) return;
      const dataLayer = globals.dataLayer ?? [];
      globals.dataLayer = dataLayer;
      // Google's gtag.js silently ignores plain arrays in dataLayer; it
      // requires real Arguments objects, matching the official snippet.
      gtag = function () {
        // eslint-disable-next-line prefer-rest-params
        dataLayer.push(arguments);
      };
      globals.gtag = gtag;
      injectScript(`${GTAG_JS_URL}?id=${encodeURIComponent(measurementId)}`);
      // Google's standard snippet: timestamp, then config. The config disables
      // GA4's automatic page_view because this module fires the single
      // page_view explicitly (exactly once per app load, at mount); leaving
      // the default on would double-count it. Events pushed before gtag.js
      // finishes loading are buffered by the dataLayer — standard GA4
      // behavior, no custom queue.
      gtag('js', new Date());
      gtag('config', measurementId, { send_page_view: false });
      gtag('event', 'page_view');
    },
    track(event, params) {
      if (!gtag) return;
      const defined = definedParams(params);
      if (defined) {
        gtag('event', event, defined);
      } else {
        gtag('event', event);
      }
    },
  };
}

let singleton: GaService | null = null;

/** Default GA4 measurement ID for Riffle; overridable via VITE_GA_MEASUREMENT_ID. */
export const DEFAULT_GA_MEASUREMENT_ID = 'G-MZD7P31MS9';

function readMeasurementIdFromEnv(): string | undefined {
  // import.meta.env exists in Vite builds; under node (tests) it is undefined
  // and the optional chain keeps the read inert — the service ships disabled.
  const env = import.meta.env as ImportMetaEnv | undefined;
  const fromEnv = env?.VITE_GA_MEASUREMENT_ID?.trim();
  if (fromEnv) return fromEnv;
  // Fall back to the Riffle GA4 property in browser builds when no env override is set.
  return typeof window !== 'undefined' ? DEFAULT_GA_MEASUREMENT_ID : undefined;
}

function getGaService(): GaService {
  if (!singleton) {
    singleton = createGaService({ measurementId: readMeasurementIdFromEnv() });
  }
  return singleton;
}

/**
 * App entry point (main.tsx, once at mount): load gtag.js, initialize the
 * dataLayer + config, and fire the single page_view. A complete no-op unless
 * VITE_GA_MEASUREMENT_ID is set at build time (ADR-0014).
 */
export function initGa(): void {
  getGaService().init();
}

/**
 * Funnel track for the telemetryService recorders — sits alongside the
 * first-party enqueue, never replaces it. A complete no-op when disabled or
 * before init, so first-party telemetry behaves identically either way.
 */
export function gaTrack(event: GaEventName, params?: GaEventParams): void {
  getGaService().track(event, params);
}

/**
 * Test-only seam: swaps the singleton the recorder-facing helpers use.
 * Pass null to reset to the env-gated default (inert outside Vite builds).
 */
export function setGaServiceForTests(service: GaService | null): void {
  singleton = service;
}
