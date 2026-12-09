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

const FILE_LINK_RE = /<a[^>]+href="\/wiki\/File:[^"]+"/gi;
const HEADING_RE = /<h([23])[^>]*id="([^"]+)"[^>]*>(.*?)<\/h\1>/gi;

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
  const limit = opts.limit ?? 12;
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

    // Walk the HTML in document order, tracking the current section heading.
    const events: Array<{ pos: number; kind: 'file' | 'heading'; value: string }> = [];
    let m: RegExpExecArray | null;
    FILE_LINK_RE.lastIndex = 0;
    while ((m = FILE_LINK_RE.exec(html))) {
      const href = m[0].match(/href="\/wiki\/File:([^"]+)"/);
      if (href) events.push({ pos: m.index, kind: 'file', value: href[1] });
    }
    HEADING_RE.lastIndex = 0;
    while ((m = HEADING_RE.exec(html))) {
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
        const filename = rawName.replace(/\.[a-z0-9]+$/i, '');
        if (filename && !fileSections.some((f) => f.rawName === rawName)) {
          // MediaWiki hrefs use underscores; canonical File: titles use
          // spaces (File:Ball_lightning.png is not a title, File:Ball
          // lightning.png is). Query with spaces, fall back to the raw name.
          fileSections.push({ filename, rawName, queryName: rawName.replace(/_/g, ' '), section: currentSection });
        }
      }
    }
    if (fileSections.length === 0) return [];

    // 2. Batched metadata for the in-article files.
    // The imageinfo lookup needs the CANONICAL title (extension included) —
    // `File:Aromatas` is missing while `File:Aromatas.JPG` resolves.
    const requestedTitles = fileSections
      .slice(0, limit * 2)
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
