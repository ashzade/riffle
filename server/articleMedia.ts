/**
 * Article-embedded media (docs/media-improvements.md Phase 3.3).
 *
 * `fetchArticleMedia(pageTitle)` returns the media that appears IN the
 * Wikipedia article, in order of appearance, each tagged with the section it
 * sits in. Media embedded in an article is on-topic by construction, so these
 * become high-relevance candidates (videos: tier 1, images: tier 4).
 *
 * Implementation: one `action=parse` request for the page HTML (to recover
 * the in-order File: links and the section headings they fall under) plus one
 * batched `imageinfo` request for metadata. This avoids the per-section
 * request fan-out and the RESTBase `media-list` deprecation risk (Phase 3
 * spike note: Wikimedia has been moving REST endpoints, so the stable Action
 * API is the primary path).
 */

import { WIKIMEDIA_USER_AGENT } from './wikimediaShared.js';
import { normalizeLicense, classifyUnsafeMedia } from './mediaScoring.js';
import { parseCommonsLength } from './mediaSources/commons.js';
import { isWikimediaUiArtifact } from '../src/utils/mediaIdentity.js';

// Local copy (not imported from contentPool.js — that would create an import
// cycle: contentPool -> mediaResolver -> adapters -> articleMedia -> contentPool).
const PERMISSIVE_IMAGE_LICENSE = /public domain|cc0|cc by/i;

export interface ArticleMediaItem {
  filename: string; // bare filename without extension
  url: string;
  thumbUrl: string;
  width?: number;
  height?: number;
  mime: string;
  type: 'image' | 'video' | 'audio' | 'other';
  /** Parsed from extmetadata Length for videos (media-video-policy.md R3).
   *  Undefined when absent/malformed — gallery mappers drop such videos so
   *  the ungated fact-video path can't serve unknown-length footage. */
  durationSec?: number;
  section: string; // section heading the media appears under ('' = lead)
  caption?: string;
  license: string;
  artist?: string;
  showInGallery: boolean;
}

const FILE_LINK_RE = /<a\b[^>]*href="\/wiki\/File:[^"]+"[^>]*>([\s\S]*?)<\/a>/gi;
const HEADING_RE = /<h([23])[^>]*id="([^"]+)"[^>]*>(.*?)<\/h\1>/gi;

// MediaWiki non-content containers whose File: links are maintenance icons,
// sister-project logos, navbox badges, or UI chrome (never article media).
const NON_CONTENT_MEDIA_CLASS_RE =
  /\b(?:ambox|ombox|cmbox|tmbox|fmbox|imbox|dmbox|mbox|mbox-image|mbox-text|metadata|navbox|vertical-navbox|sistersitebox|side-box|noprint|hatnote|mw-hatnote|dablink|rellink|mw-editsection|shortdescription|catlinks|mw-empty-elt|noviewer|toc|portal-bar|portalbox)\b/i;

const TAG_ATTR_RE = '(?:"[^"]*"|\'[^\']*\'|[^>"\'])';
const VOID_HTML_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const MIN_INLINE_ICON_PX = 80;

/**
 * Removes Wikipedia maintenance banners, message boxes, navboxes, hatnotes,
 * sister-project boxes, and `noviewer` wrappers so embedded template icons
 * (such as `File:Question_book-new.svg`) are never harvested as article media.
 */
export function stripNonContentMediaContainers(html: string): string {
  const source = (html || '').replace(/<!--[\s\S]*?-->/g, ' ');
  const tagRe = new RegExp(`<\\/?([a-zA-Z0-9]+)((?:${TAG_ATTR_RE})*)>`, 'g');
  const out: string[] = [];
  const skipStack: string[] = [];
  let cursor = 0;

  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(source)) !== null) {
    const fullTag = m[0];
    const tagName = m[1].toLowerCase();
    const attrs = m[2] || '';
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>') || VOID_HTML_TAGS.has(tagName);

    if (skipStack.length > 0) {
      if (!isClosing && !isSelfClosing && tagName === skipStack[skipStack.length - 1]) {
        skipStack.push(tagName);
      } else if (isClosing && tagName === skipStack[skipStack.length - 1]) {
        skipStack.pop();
        if (skipStack.length === 0) {
          cursor = m.index + fullTag.length;
        }
      }
      continue;
    }

    if (isClosing) continue;
    const classMatch = attrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const classValue = classMatch ? (classMatch[1] ?? classMatch[2] ?? classMatch[3] ?? '') : '';
    if (classValue && NON_CONTENT_MEDIA_CLASS_RE.test(classValue)) {
      out.push(source.slice(cursor, m.index));
      if (isSelfClosing) {
        cursor = m.index + fullTag.length;
      } else {
        skipStack.push(tagName);
      }
    }
  }

  if (skipStack.length === 0) {
    out.push(source.slice(cursor));
  }
  return out.join(' ');
}

function isTinyInlineIconHtml(innerHtml: string): boolean {
  const imgMatch = innerHtml.match(/<img\b[^>]*>/i);
  if (!imgMatch) return false;
  const tag = imgMatch[0];
  const wMatch = tag.match(/\bwidth\s*=\s*["']?(\d+)/i);
  const hMatch = tag.match(/\bheight\s*=\s*["']?(\d+)/i);
  const w = wMatch ? Number(wMatch[1]) : 0;
  const h = hMatch ? Number(hMatch[1]) : 0;
  return (w > 0 && w <= MIN_INLINE_ICON_PX) || (h > 0 && h <= MIN_INLINE_ICON_PX);
}

/**
 * Extracts ordered, content-only File: links and their enclosing section
 * headings from MediaWiki `action=parse` HTML.
 */
export function extractArticleFileLinks(
  html: string
): Array<{ filename: string; rawName: string; queryName: string; section: string }> {
  const contentHtml = stripNonContentMediaContainers(html);
  const events: Array<{ pos: number; kind: 'file' | 'heading'; value: string }> = [];
  let m: RegExpExecArray | null;
  FILE_LINK_RE.lastIndex = 0;
  while ((m = FILE_LINK_RE.exec(contentHtml))) {
    const openTag = m[0].slice(0, m[0].indexOf('>') + 1);
    const innerHtml = m[1] || '';
    if (/\bnoviewer\b/i.test(openTag) || /\bnoviewer\b/i.test(innerHtml)) continue;
    if (isTinyInlineIconHtml(innerHtml)) continue;
    const href = openTag.match(/href="\/wiki\/File:([^"]+)"/);
    if (href) events.push({ pos: m.index, kind: 'file', value: href[1] });
  }
  HEADING_RE.lastIndex = 0;
  while ((m = HEADING_RE.exec(contentHtml))) {
    events.push({ pos: m.index, kind: 'heading', value: stripTags(m[3]) });
  }
  events.sort((a, b) => a.pos - b.pos);

  const fileSections: Array<{ filename: string; rawName: string; queryName: string; section: string }> = [];
  let currentSection = '';
  for (const ev of events) {
    if (ev.kind === 'heading') {
      currentSection = ev.value;
    } else {
      const rawName = decodeURIComponent(decodeEntities(ev.value));
      if (isWikimediaUiArtifact(rawName)) continue;
      const filename = rawName.replace(/\.[a-z0-9]+$/i, '');
      if (filename && !fileSections.some((f) => f.rawName === rawName)) {
        // MediaWiki hrefs use underscores; canonical File: titles use
        // spaces (File:Ball_lightning.png is not a title, File:Ball
        // lightning.png is). Query with spaces, fall back to the raw name.
        fileSections.push({ filename, rawName, queryName: rawName.replace(/_/g, ' '), section: currentSection });
      }
    }
  }
  return fileSections;
}

function decodeEntities(s: string): string {
  s = s || '';
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeEntities((html || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export async function fetchArticleMedia(
  pageTitle: string,
  opts: { limit?: number; signal?: AbortSignal } = {}
): Promise<ArticleMediaItem[]> {
  const limit = opts.limit ?? 24;
  try {
    // 1. Full page HTML + ordered File: links and section headings.
    // NOTE: action=parse takes `page`, not `titles` — with `titles` the API
    // silently parses the page literally named "API" and returns near-empty
    // HTML, so the gallery was always empty and every fact fell back to
    // text_dominant. `redirects=1` follows redirect titles.
    const fetchPageHtml = async (page: string): Promise<string> => {
      const parseUrl =
        `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}` +
        `&redirects=1&prop=text&format=json&formatversion=2`;
      const res = await fetch(parseUrl, {
        headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
        signal: opts.signal,
      });
      if (!res.ok) return '';
      const data = await res.json();
      return (data?.parse?.text as string) || '';
    };

    let html = await fetchPageHtml(pageTitle);
    if (!html) {
      // Persisted card titles may be the REST display title ("The Kola
      // Superdeep Borehole"), which is not a valid action=parse page. Retry
      // with the leading article stripped (same rule as normalizeTopicKey).
      const stripped = pageTitle.replace(/^(the|a|an)\s+/i, '');
      if (stripped.toLowerCase() !== pageTitle.toLowerCase()) {
        html = await fetchPageHtml(stripped);
      }
    }
    if (!html) return [];

    // Walk the cleaned content HTML in document order, tracking the current
    // section heading and excluding maintenance banners / noviewer UI icons.
    const fileSections = extractArticleFileLinks(html);
    if (fileSections.length === 0) return [];

    // 2. Batched metadata for the in-article files.
    // The imageinfo lookup needs the CANONICAL title (extension included) —
    // `File:Aromatas` is missing while `File:Aromatas.JPG` resolves.
    const requestedTitles = fileSections
      .slice(0, Math.min(limit * 2, 50))
      .map((f) => `File:${f.queryName}`);
    const titles = requestedTitles.join('|');
    const infoUrl =
      `https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(titles)}` +
      `&prop=imageinfo&iiurlwidth=960&iiprop=url|mime|size|extmetadata&format=json&formatversion=2`;
    const infoRes = await fetch(infoUrl, {
      headers: { 'User-Agent': WIKIMEDIA_USER_AGENT },
      signal: opts.signal,
    });
    if (!infoRes.ok) return [];
    const infoData = await infoRes.json();

    // Key by BOTH the returned (canonical, redirect-resolved) title and the
    // title we requested — renamed files (File:Earthrise.jpg →
    // File:Earth-moon.jpg) come back under the new name.
    const byTitle = new Map<string, any>();
    (infoData?.query?.pages || []).forEach((p: any, i: number) => {
      const ii = p.imageinfo?.[0];
      if (p.title) byTitle.set(p.title, ii);
      if (requestedTitles[i]) byTitle.set(requestedTitles[i], ii);
    });

    const out: ArticleMediaItem[] = [];
    for (const { filename, rawName, queryName, section } of fileSections) {
      const ii = byTitle.get(`File:${queryName}`) ?? byTitle.get(`File:${rawName}`);
      if (!ii) continue;
      const mime = ii.mime || '';
      const type: ArticleMediaItem['type'] = mime.startsWith('image/')
        ? 'image'
        : mime.startsWith('video/')
          ? 'video'
          : mime.startsWith('audio/')
            ? 'audio'
            : 'other';

      const license = ii.extmetadata?.LicenseShortName?.value || '';
      // Keep the existing safety checks: permissive license only, reported
      // files excluded (dead-check happens in the resolver's hard gates).
      if (license && !PERMISSIVE_IMAGE_LICENSE.test(license) && !normalizeLicense(license).ok) continue;

      const url: string | undefined = ii.url;
      if (!url) continue;

      const caption = stripTags(ii.extmetadata?.ImageDescription?.value || '').slice(0, 140) || undefined;
      if (classifyUnsafeMedia({ url, title: filename, description: caption, topicTitle: pageTitle })) {
        continue;
      }

      out.push({
        filename,
        url,
        thumbUrl: ii.thumburl || url,
        width: ii.width,
        height: ii.height,
        mime,
        type,
        // R3: extmetadata is already in this response — parse Length for
        // videos at zero extra quota cost.
        durationSec: type === 'video' ? parseCommonsLength(ii.extmetadata?.Length?.value) : undefined,
        section,
        caption,
        license: license || 'Public Domain',
        artist: stripTags(ii.extmetadata?.Artist?.value || '') || undefined,
        showInGallery: type === 'image',
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}
