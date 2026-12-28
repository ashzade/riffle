/**
 * DOM-level tests for the Shareable Story Card Engine (src/utils/share.ts).
 *
 * generateStoryCardImage / shareStoryCard only touch the browser through a
 * narrow surface — document.createElement, Image, html2canvas, qrcode,
 * navigator.share/canShare, URL.createObjectURL, and the clipboard — so the
 * whole flow is exercised here against small fakes. html2canvas and qrcode
 * are stubbed via mock.module (their dynamic imports are the only way the
 * heavy libs enter), letting the tests pin the real branching: media vs
 * gradient background, summary takeaways list, QR failure tolerance, the
 * blob-failure rejection, file share → text share → download fallbacks, and
 * the AbortError no-double-up rule.
 *
 * Requires --experimental-test-module-mocks (added to scripts/run-tests.sh).
 */
import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { generateStoryCardImage, shareStoryCard } from '../src/utils/share.js';
import type { FeedCard, TopicDirectoryItem } from '../src/types/index.js';

// ---------------------------------------------------------------------------
// Controllable mocks for the dynamically imported capture/QR libraries
// ---------------------------------------------------------------------------

let html2canvasCalls: unknown[][] = [];
let toBlobResult: Blob | null = new Blob(['png']);
let qrFails = false;

mock.module('html2canvas', {
  defaultExport: async (...args: unknown[]) => {
    html2canvasCalls.push(args);
    return {
      toBlob: (cb: (blob: Blob | null) => void) => cb(toBlobResult),
    };
  },
});

mock.module('qrcode', {
  defaultExport: {
    toDataURL: async () => {
      if (qrFails) throw new Error('qr render failed');
      return 'data:image/png;base64,QR';
    },
  },
});

// ---------------------------------------------------------------------------
// Minimal DOM fakes
// ---------------------------------------------------------------------------

class FakeStyle {
  private _cssText = '';

  get cssText(): string {
    return this._cssText;
  }

  set cssText(value: string) {
    this._cssText = value;
  }

  /** Mirrors the DOM: assigning .background rewrites the cssText declaration. */
  get background(): string {
    const match = /(?:^|;)\s*background:\s*([^;]+)/.exec(this._cssText);
    return match?.[1] ?? '';
  }

  set background(value: string) {
    const replaced = this._cssText.replace(
      /(?:^|;)\s*background:[^;]+/,
      (m) => `${m.startsWith(';') ? ';' : ''}background: ${value}`
    );
    this._cssText =
      replaced === this._cssText
        ? `${this._cssText}${this._cssText.endsWith(';') || this._cssText === '' ? '' : ';'}background: ${value};`
        : replaced;
  }
}

class FakeElement {
  tagName: string;
  style = new FakeStyle();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  textContent = '';
  src = '';
  href = '';
  download = '';
  clicked = false;
  private attrs = new Map<string, string>();

  constructor(tag: string) {
    this.tagName = tag;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  click(): void {
    this.clicked = true;
  }
}

type ImageMode = 'load' | 'error' | 'zero-size';

let imageMode: ImageMode = 'load';

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 0;
  naturalHeight = 0;
  private _src = '';

  get src(): string {
    return this._src;
  }

  set src(value: string) {
    this._src = value;
    queueMicrotask(() => {
      if (imageMode === 'error') {
        this.onerror?.();
        return;
      }
      if (imageMode === 'load') {
        this.naturalWidth = 200;
        this.naturalHeight = 100;
      }
      this.onload?.();
    });
  }
}

interface NavigatorStub {
  canShare?: (data: unknown) => boolean;
  share?: (data: unknown) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
}

let navigatorStub: NavigatorStub = {};
let revokedObjectUrls: string[] = [];
let anchorClicks: FakeElement[] = [];

type Descriptor = PropertyDescriptor | undefined;

interface GlobalStubs {
  document: Descriptor;
  Image: Descriptor;
  navigator: Descriptor;
  window: Descriptor;
  createObjectURL: typeof URL.createObjectURL;
  revokeObjectURL: typeof URL.revokeObjectURL;
}

let originals: GlobalStubs | null = null;

function setGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, {
    value,
    writable: true,
    configurable: true,
  });
}

function installStubs(): void {
  originals = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    Image: Object.getOwnPropertyDescriptor(globalThis, 'Image'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  const body = new FakeElement('body');
  setGlobal('document', {
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag === 'a') anchorClicks.push(el);
      return el;
    },
    body,
  });
  setGlobal('Image', FakeImage);
  setGlobal('navigator', navigatorStub);
  setGlobal('window', { location: { origin: 'https://riffle.example' } });
  URL.createObjectURL = () => 'blob:fake-url';
  URL.revokeObjectURL = (url: string) => {
    revokedObjectUrls.push(url);
  };
}

function restoreStubs(): void {
  if (!originals) return;
  const restore = (name: string, descriptor: Descriptor) => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete (globalThis as Record<string, unknown>)[name];
  };
  restore('document', originals.document);
  restore('Image', originals.Image);
  restore('navigator', originals.navigator);
  restore('window', originals.window);
  URL.createObjectURL = originals.createObjectURL;
  URL.revokeObjectURL = originals.revokeObjectURL;
  originals = null;
}

beforeEach(() => {
  html2canvasCalls = [];
  toBlobResult = new Blob(['png']);
  qrFails = false;
  imageMode = 'load';
  navigatorStub = {};
  revokedObjectUrls = [];
  anchorClicks = [];
  installStubs();
});

afterEach(restoreStubs);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function card(overrides: Partial<FeedCard> = {}): FeedCard {
  return {
    id: 'card-1',
    topicId: 'topic-1',
    topicSlug: 'chernobyl-disaster',
    topicDisplayName: 'Chernobyl disaster',
    cardType: 'narrative',
    title: 'The Night It Melted',
    focusTag: 'history',
    extractText: 'At 1:23 the reactor exploded.',
    sourceUrl: 'https://en.wikipedia.org/wiki/Chernobyl_disaster',
    citationsCount: 0,
    historicalRevisions: 0,
    globalDailyReaders: 0,
    wikipediaClicks: 0,
    citationClicks: 0,
    dwellTimeSeconds: 0,
    attentionVelocity: 1,
    articleWordCount: 1200,
    internalLinksDegree: 12,
    ...overrides,
  };
}

function topic(overrides: Partial<TopicDirectoryItem> = {}): TopicDirectoryItem {
  return {
    id: 'topic-1',
    slug: 'chernobyl-disaster',
    displayName: 'Chernobyl disaster',
    category: 'History',
    searchQueries: [],
    articleWordCount: 1200,
    internalLinksDegree: 12,
    isBiography: false,
    rollingAttentionVelocity: 1,
    featuredQuote: '',
    leadImage: '',
    leadAttribution: '',
    wikipediaSlug: 'Chernobyl_disaster',
    cards: [],
    ...overrides,
  };
}

function allText(root: FakeElement): string[] {
  const out: string[] = [];
  const walk = (el: FakeElement) => {
    if (el.textContent) out.push(el.textContent);
    el.children.forEach(walk);
  };
  walk(root);
  return out;
}

function capturedHost(): FakeElement {
  const host = html2canvasCalls[0]?.[0] as FakeElement | undefined;
  assert.ok(host, 'html2canvas should have been called with the host element');
  return host;
}

// ---------------------------------------------------------------------------
// generateStoryCardImage
// ---------------------------------------------------------------------------

test('generateStoryCardImage: media background path captures at 4x and cleans up the host', async () => {
  const blob = await generateStoryCardImage(
    card({ mediaUrl: 'https://upload.wikimedia.org/x.jpg' }),
    topic()
  );
  assert.ok(blob instanceof Blob);
  assert.equal(html2canvasCalls.length, 1);
  const host = capturedHost();
  assert.equal(host.getAttribute('aria-hidden'), 'true');
  assert.deepEqual(html2canvasCalls[0]?.[1], {
    width: 270,
    height: 480,
    scale: 4,
    backgroundColor: null,
    logging: false,
  });
  // Background <img> + scrim + content column are on the host.
  assert.ok(host.children.some((c) => c.tagName === 'img'));
  // Host was removed from the body in the finally block.
  const body = (globalThis.document as unknown as { body: FakeElement }).body;
  assert.equal(body.children.length, 0);
});

test('generateStoryCardImage: falls back to the category gradient when no media is available', async () => {
  const blob = await generateStoryCardImage(card(), topic({ category: 'Science' }));
  assert.ok(blob instanceof Blob);
  const host = capturedHost();
  assert.ok(host.style.cssText.includes('linear-gradient(135deg, #cfe8d5, #e4f0e9 55%, #f7f5ee)'));
  assert.ok(!host.children.some((c) => c.tagName === 'img'));
});

test('generateStoryCardImage: a failed background image also falls back to the gradient', async () => {
  imageMode = 'error';
  const blob = await generateStoryCardImage(
    card({ mediaUrl: 'https://upload.wikimedia.org/broken.jpg' }),
    topic()
  );
  assert.ok(blob instanceof Blob);
  assert.ok(capturedHost().style.cssText.includes('linear-gradient(135deg, #f4e6c3'));
});

test('generateStoryCardImage: a zero-size image is treated as no image', async () => {
  imageMode = 'zero-size';
  await generateStoryCardImage(card({ mediaUrl: 'https://x.test/a.jpg' }), topic());
  assert.ok(capturedHost().style.cssText.includes('linear-gradient(135deg, #f4e6c3'));
});

test('generateStoryCardImage: prefers card media, then thumbnail, then topic lead image', async () => {
  await generateStoryCardImage(
    card({ videoThumbnailUrl: 'https://x.test/thumb.jpg' }),
    topic({ leadImage: 'https://x.test/lead.jpg' })
  );
  // The background <img> carries the proxied thumbnail URL.
  const bg = capturedHost().children.find((c) => c.tagName === 'img');
  assert.equal(bg?.src, '/api/proxy-image?url=https%3A%2F%2Fx.test%2Fthumb.jpg');
});

test('generateStoryCardImage: summary cards render up to three numbered takeaways', async () => {
  await generateStoryCardImage(
    card({ cardType: 'summary' }),
    topic({ takeaways: ['One', 'Two', 'Three', 'Four'] })
  );
  const texts = allText(capturedHost());
  assert.ok(texts.includes('Key Takeaways'));
  assert.ok(texts.includes('1'));
  assert.ok(texts.includes('2'));
  assert.ok(texts.includes('3'));
  assert.ok(texts.includes('One'));
  assert.ok(texts.includes('Three'));
  assert.ok(!texts.includes('4'));
  assert.ok(!texts.includes('Four'));
});

test('generateStoryCardImage: summary card without takeaways falls back to the extract', async () => {
  await generateStoryCardImage(card({ cardType: 'summary' }), topic());
  assert.ok(allText(capturedHost()).includes('At 1:23 the reactor exploded.'));
});

test('generateStoryCardImage: extract falls back to the card title when empty', async () => {
  await generateStoryCardImage(card({ extractText: '' }), topic());
  assert.ok(allText(capturedHost()).includes('The Night It Melted'));
});

test('generateStoryCardImage: a QR failure never fails the share', async () => {
  qrFails = true;
  const blob = await generateStoryCardImage(card(), topic());
  assert.ok(blob instanceof Blob);
});

test('generateStoryCardImage: rejects when the canvas produces no blob', async () => {
  toBlobResult = null;
  await assert.rejects(
    () => generateStoryCardImage(card(), topic()),
    /Canvas blob generation failed/
  );
});

// ---------------------------------------------------------------------------
// shareStoryCard
// ---------------------------------------------------------------------------

test('shareStoryCard: file-capable Web Share wins and carries text + url', async () => {
  const shared: unknown[] = [];
  Object.assign(navigatorStub, {
    canShare: () => true,
    share: async (data: unknown) => {
      shared.push(data);
    },
  });
  await shareStoryCard(card(), topic(), { url: 'https://riffle.example/?t=card-1' });
  assert.equal(shared.length, 1);
  const data = shared[0] as { files: File[]; title: string; text: string; url?: string };
  assert.equal(data.files.length, 1);
  assert.equal(data.files[0].name, 'riffle-story.png');
  assert.equal(data.files[0].type, 'image/png');
  assert.equal(data.title, 'Riffle Story');
  assert.equal(data.text, 'Check out this takeaway on Chernobyl disaster!');
  assert.equal(data.url, 'https://riffle.example/?t=card-1');
});

test('shareStoryCard: summary shares surface the first takeaway', async () => {
  const shared: unknown[] = [];
  Object.assign(navigatorStub, {
    canShare: () => true,
    share: async (data: unknown) => {
      shared.push(data);
    },
  });
  await shareStoryCard(card({ cardType: 'summary' }), topic({ takeaways: ['First takeaway'] }));
  const data = shared[0] as { text: string; url?: string };
  assert.equal(data.text, 'Key takeaways on Chernobyl disaster: First takeaway');
  // No explicit url: window origin is used.
  assert.equal(data.url, 'https://riffle.example');
});

test('shareStoryCard: text-only Web Share is used when files are not shareable', async () => {
  const shared: unknown[] = [];
  Object.assign(navigatorStub, {
    canShare: (data: unknown) => !('files' in (data as Record<string, unknown>)),
    share: async (data: unknown) => {
      shared.push(data);
    },
  });
  await shareStoryCard(card(), topic());
  assert.equal(shared.length, 1);
  assert.ok(!('files' in (shared[0] as Record<string, unknown>)));
});

test('shareStoryCard: text share is attempted when canShare is unavailable', async () => {
  const shared: unknown[] = [];
  Object.assign(navigatorStub, {
    share: async (data: unknown) => {
      shared.push(data);
    },
  });
  await shareStoryCard(card(), topic());
  assert.equal(shared.length, 1);
});

test('shareStoryCard: AbortError from the share sheet does not fall back to download', async () => {
  // Files not shareable → text-share branch, whose AbortError is swallowed.
  Object.assign(navigatorStub, {
    canShare: (data: unknown) => !('files' in (data as Record<string, unknown>)),
    share: async () => {
      throw new DOMException('dismissed', 'AbortError');
    },
  });
  await shareStoryCard(card(), topic());
  assert.equal(anchorClicks.length, 0);
});

test('shareStoryCard: other share failures fall through to download + clipboard', async () => {
  const copied: string[] = [];
  // Files not shareable → text-share branch, whose non-Abort error falls
  // through to the download + clipboard fallback.
  Object.assign(navigatorStub, {
    canShare: (data: unknown) => !('files' in (data as Record<string, unknown>)),
    share: async () => {
      throw new Error('boom');
    },
    clipboard: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  await shareStoryCard(card(), topic(), { url: 'https://riffle.example/?t=card-1' });
  assert.equal(anchorClicks.length, 1);
  assert.equal(anchorClicks[0]?.href, 'blob:fake-url');
  assert.equal(anchorClicks[0]?.download, 'riffle-story.png');
  assert.equal(copied.length, 1);
  assert.ok(copied[0]?.includes('Check out this takeaway'));
  assert.ok(copied[0]?.includes('https://riffle.example/?t=card-1'));
});

test('shareStoryCard: no Web Share at all triggers the download fallback', async () => {
  navigatorStub = {};
  await shareStoryCard(card(), topic());
  assert.equal(anchorClicks.length, 1);
  assert.equal(anchorClicks[0]?.clicked, true);
});

test('shareStoryCard: download fallback works without a clipboard', async () => {
  // navigatorStub starts empty in beforeEach — no share, no clipboard.
  await shareStoryCard(card(), topic());
  assert.equal(anchorClicks.length, 1);
});
