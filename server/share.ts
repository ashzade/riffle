/**
 * Sharing & growth (docs/riffle-improvements.md §4).
 *
 * - `buildShareUrl` — a clean, tracking-free URL that deep-links into a topic
 *   (and, optionally, a specific card within it).
 * - `injectOgTags` — renders per-topic Open Graph / Twitter meta tags into the
 *   SPA's index.html so shared links get a real preview (title, hook sentence,
 *   image) when pasted into chat apps / social networks.
 * - `sharePreviewMiddleware` — an Express middleware that intercepts document
 *   requests carrying `?t=<cardId>` and serves the OG-enhanced index.html.
 *
 * Privacy: the share URL carries only the content id (`t`) and an optional card
 * index (`c`). It deliberately omits any device id, session token, or other
 * identifier of the sharer (docs §4: "free of tracking parameters ... unless
 * the user opts in").
 */
import fs from 'fs';
import type { Request, Response, NextFunction } from 'express';
import type { RiffleCard } from './types.js';
import { getCardById } from './contentPool.js';
import { meetsMinFacts } from './textUtils.js';
import { getArchiveStore } from './archiveStore.js';

/** Escape a string for safe use inside an HTML double-quoted attribute. */
function escapeAttr(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Clamp to `max` chars on a word boundary, appending an ellipsis. */
function clampText(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.lastIndexOf(' ', max);
  return (cut > max * 0.5 ? t.slice(0, cut) : t.slice(0, max)).trimEnd() + '…';
}

/**
 * Build the canonical share URL. `base` is the origin (e.g. the app's public
 * URL). The card index is only included when it is a non-zero slide, so a
 * topic-level share (`c=0`) stays as a short `?t=` link.
 */
export function buildShareUrl(cardId: string, cardIndex?: number, base = ''): string {
  const origin = base || 'https://riffle.app';
  let url = `${origin}/?t=${encodeURIComponent(cardId)}`;
  if (cardIndex && cardIndex > 0) url += `&c=${cardIndex}`;
  return url;
}

/** Best absolute preview image for a card (crawlers need an absolute URL). */
function ogImageFor(card: RiffleCard): string {
  return card.imageUrl || card.videoThumbnailUrl || '';
}

/**
 * Replace (or insert) a single meta tag in the document head. If the tag is
 * already present it is replaced in place; otherwise it is inserted before
 * `</head>`. Keeps the static index.html as the single source of structure.
 */
function upsertMeta(html: string, matchRegex: RegExp, newTag: string): string {
  if (matchRegex.test(html)) return html.replace(matchRegex, () => newTag);
  return html.replace(/<\/head>/, () => `${newTag}\n  </head>`);
}

/**
 * Render per-topic Open Graph + Twitter meta tags into the base index.html.
 * The result is a fully-formed preview document for the shared link.
 */
export function injectOgTags(baseHtml: string, card: RiffleCard, shareUrl: string): string {
  const title = escapeAttr(card.title);
  const hook = escapeAttr(clampText(card.hookSection?.rawText || card.title, 200));
  const image = ogImageFor(card);
  const hasImage = image.length > 0;

  let html = baseHtml;
  html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${title}</title>`);
  html = upsertMeta(html, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${hook}" />`);
  html = upsertMeta(html, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${title}" />`);
  html = upsertMeta(html, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${hook}" />`);
  html = upsertMeta(html, /<meta property="og:type" content="[^"]*" \/>/, `<meta property="og:type" content="article" />`);
  html = upsertMeta(html, /<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${escapeAttr(shareUrl)}" />`);
  html = upsertMeta(html, /<meta name="twitter:card" content="[^"]*" \/>/, `<meta name="twitter:card" content="${hasImage ? 'summary_large_image' : 'summary'}" />`);
  if (hasImage) {
    html = upsertMeta(html, /<meta property="og:image" content="[^"]*" \/>/, `<meta property="og:image" content="${escapeAttr(image)}" />`);
    html = upsertMeta(html, /<meta name="twitter:image" content="[^"]*" \/>/, `<meta name="twitter:image" content="${escapeAttr(image)}" />`);
  }
  return html;
}

/**
 * Express middleware that serves the OG-enhanced index.html for document
 * requests carrying a share param (`?t=<cardId>`). Registered before the static
 * / Vite handlers. In development it passes through (the Vite dev server serves
 * the app; per-topic previews only matter for production sharing).
 */
export function sharePreviewMiddleware(distIndexPath: string, isProduction: boolean) {
  let cachedBase: string | null = null;

  const loadBase = (): string | null => {
    if (cachedBase !== null) return cachedBase;
    try {
      cachedBase = fs.readFileSync(distIndexPath, 'utf8');
    } catch {
      cachedBase = '';
    }
    return cachedBase || null;
  };

  return async (req: Request, res: Response, next: NextFunction) => {
    if (!isProduction) return next();
    if (req.method !== 'GET') return next();

    const cardId = typeof req.query.t === 'string' ? req.query.t : '';
    if (!cardId) return next();

    // Only intercept document (HTML) requests — not API calls or asset fetches.
    const accept = req.headers.accept || '';
    if (!accept.includes('text/html')) return next();

    // Active pool first; then the permanent archive so links that outlive the
    // rotating pool still get a full topic preview (V1 audit, UX §3).
    let card: RiffleCard | null = getCardById(cardId) ?? null;
    if (card && !meetsMinFacts(card)) card = null; // sub-5-fact link → fall through to archive

    let retiredPreview = false;
    if (!card) {
      try {
        const result = getArchiveStore().getTopic(cardId);
        if (result) {
          retiredPreview = result.status === 'retired';
          if (!retiredPreview) {
            // A retired duplicate twin resolves to its kept topic; load the
            // deck under the RESOLVED id (alias ids have no topic_cards).
            card = await getArchiveStore().getTopicCardPayload(result.topic.id);
          }
        }
      } catch {
        // Archive lookup failure → degrade to the normal app, never a 500.
      }
    }

    // Unknown id (not in pool, not in archive) → serve the normal app; the
    // client renders its RetiredLandingCard.
    if (!card && !retiredPreview) return next();

    const base = loadBase();
    if (!base) return next();

    const proto = ((req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0] || req.protocol || 'https').trim();
    const host = req.get('host') || 'localhost';
    const cardIndex = typeof req.query.c === 'string' ? req.query.c : '';
    const shareUrl = `${proto}://${host}/?t=${encodeURIComponent(cardId)}${cardIndex ? `&c=${encodeURIComponent(cardIndex)}` : ''}`;

    if (retiredPreview) {
      // Informative preview for retired topics instead of generic homepage tags.
      const title = 'This Riffle story has been retired';
      const description = 'This topic is no longer available. Open Riffle to explore today’s story.';
      let html = base;
      html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeAttr(title)}</title>`);
      html = upsertMeta(html, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escapeAttr(description)}" />`);
      html = upsertMeta(html, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${escapeAttr(title)}" />`);
      html = upsertMeta(html, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${escapeAttr(description)}" />`);
      html = upsertMeta(html, /<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${escapeAttr(shareUrl)}" />`);
      res.type('html').send(html);
      return;
    }

    if (!card) return next();
    res.type('html').send(injectOgTags(base, card, shareUrl));
  };
}
