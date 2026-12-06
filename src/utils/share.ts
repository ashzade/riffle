/**
 * Shareable Story Card Engine (docs/riffle-v2.md §2.2).
 *
 * Renders the active card as a clean, high-resolution 9:16 portrait image:
 *   - selected card text block
 *   - contextual background media (via same-origin proxy to avoid canvas
 *     tainting) or the category's light gradient
 *   - Riffle watermark + quick-link QR code to the source article
 * Then shares via the Native Web Share API (with file), falling back to a
 * direct download when file sharing is unsupported.
 */

import { FeedCard, TopicDirectoryItem } from '../types';
import { getProxiedImageUrl } from './imageProxy';
import { getCategoryGradientCss } from './categoryGradients';
import { isMediaSuppressed } from '../services/mediaSuppression';

// GA: html2canvas (~199KB) and qrcode are only needed when a user actually
// shares. Loading them statically put ~200KB in the main bundle; the dynamic
// import below defers them to a separate chunk fetched on first share.

const CARD_W = 270;
const CARD_H = 480; // 9:16 portrait

function loadImage(src: string, timeoutMs = 8000): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    const t = setTimeout(() => resolve(null), timeoutMs);
    img.onload = () => {
      clearTimeout(t);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(t);
      resolve(null);
    };
    img.src = src;
  });
}

function el(tag: string, css: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.style.cssText = css;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Clamps a takeaway for the fixed-size share canvas (word-boundary cut + ellipsis). */
export function clampForShare(text: string, maxChars = 110): string {
  const s = text.trim();
  if (s.length <= maxChars) return s;
  const cut = s.lastIndexOf(' ', maxChars);
  return s.slice(0, cut > 40 ? cut : maxChars).trimEnd() + '…';
}

/**
 * Bakes the story card into an offscreen DOM node (inline styles only —
 * Tailwind v4 emits oklch() colors which html2canvas cannot parse) and
 * captures it at 4x scale for a 1080x1920 PNG.
 */
export async function generateStoryCardImage(
  card: FeedCard,
  topic: TopicDirectoryItem
): Promise<Blob> {
  // GA: load the heavy capture/QR libraries lazily — only when a share happens.
  const [{ default: html2canvas }, { default: QRCode }] = await Promise.all([
    import('html2canvas'),
    import('qrcode'),
  ]);

  const host = document.createElement('div');
  // ADR-0002 row 5: the export host is offscreen rasterization, never presented — hidden from AT
  // so its transient <img> children cannot appear in the accessibility tree mid-export.
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${CARD_W}px;height:${CARD_H}px;overflow:hidden;background:#F7F5EE;`;
  document.body.appendChild(host);

  try {
    // 1. Background: contextual media (cover-cropped) or category gradient
    const rawBgCandidate = [card.mediaUrl, card.videoThumbnailUrl, topic.leadImage].find(
      (u): u is string => Boolean(u && !isMediaSuppressed(u))
    );
    const mediaSrc = getProxiedImageUrl(rawBgCandidate);
    const bgImg = await loadImage(mediaSrc);

    if (bgImg && bgImg.naturalWidth > 0) {
      const scale = Math.max(CARD_W / bgImg.naturalWidth, CARD_H / bgImg.naturalHeight);
      const w = bgImg.naturalWidth * scale;
      const h = bgImg.naturalHeight * scale;
      const bg = document.createElement('img');
      bg.src = mediaSrc;
      bg.style.cssText = `position:absolute;left:${(CARD_W - w) / 2}px;top:${(CARD_H - h) / 2}px;width:${w}px;height:${h}px;object-fit:cover;`;
      host.appendChild(bg);
      // Warm Paper scrim for legibility
      host.appendChild(
        el(
          'div',
          'position:absolute;inset:0;background:linear-gradient(to bottom, rgba(247,245,238,0.45), rgba(247,245,238,0.88) 45%, rgba(247,245,238,0.97));'
        )
      );
    } else {
      host.style.background = getCategoryGradientCss(topic.category);
    }

    // 2. Content column
    const content = el(
      'div',
      `position:absolute;inset:0;display:flex;flex-direction:column;justify-content:flex-end;padding:28px;box-sizing:border-box;`
    );

    // Topic eyebrow
    content.appendChild(
      el(
        'div',
        'font-family:"JetBrains Mono",monospace;font-weight:500;font-size:9px;letter-spacing:1.5px;text-transform:uppercase;color:#5B6B61;margin-bottom:8px;',
        topic.category || 'Riffle'
      )
    );

    // Topic title
    content.appendChild(
      el(
        'div',
        'font-family:Outfit,sans-serif;font-size:20px;font-weight:600;line-height:1.1;color:#10231A;margin-bottom:12px;',
        topic.displayName
      )
    );

    // Card text block — the summary card renders its takeaways list instead
    const takeaways = topic.takeaways || [];
    if (card.cardType === 'summary' && takeaways.length > 0) {
      content.appendChild(
        el(
          'div',
          'font-family:"JetBrains Mono",monospace;font-weight:500;font-size:9px;letter-spacing:1.4px;text-transform:uppercase;color:#5B6B61;margin-bottom:8px;',
          'Key Takeaways'
        )
      );
      const list = el(
        'div',
        'display:flex;flex-direction:column;gap:6px;margin-bottom:20px;'
      );
      takeaways.slice(0, 3).forEach((t, i) => {
        const row = el('div', 'display:flex;gap:8px;align-items:flex-start;');
        row.appendChild(
          el('span', 'font-family:"JetBrains Mono",monospace;font-weight:500;font-size:9px;color:#1F7A4D;line-height:1.45;flex-shrink:0;', String(i + 1))
        );
        row.appendChild(
          el(
            'span',
            'font-family:"DM Sans",sans-serif;font-weight:400;font-size:11px;line-height:1.55;color:#10231A;',
            clampForShare(t)
          )
        );
        list.appendChild(row);
      });
      content.appendChild(list);
    } else {
      content.appendChild(
        el(
          'div',
          'font-family:"DM Sans",sans-serif;font-weight:400;font-size:13.5px;line-height:1.6;color:#10231A;margin-bottom:20px;',
          card.extractText || card.title
        )
      );
    }

    // 3. Watermark + QR footer
    const footer = el(
      'div',
      'display:flex;align-items:center;justify-content:space-between;margin-top:auto;'
    );
    const brandLockup = el('div', 'display:flex;flex-direction:column;gap:2px;');
    brandLockup.appendChild(
      el(
        'div',
        'font-family:Outfit,sans-serif;font-size:14px;font-weight:600;letter-spacing:-0.2px;color:#1F7A4D;',
        'Riffle'
      )
    );
    brandLockup.appendChild(
      el(
        'div',
        'font-family:"DM Sans",sans-serif;font-size:8px;font-weight:400;color:#5B6B61;',
        'Flip through the odd and wonderful.'
      )
    );
    footer.appendChild(brandLockup);

    const qrWrap = el('div', 'background:#F7F5EE;padding:6px;border-radius:8px;border:1px solid rgba(16,35,26,0.12);box-shadow:0 1px 4px rgba(16,35,26,0.1);');
    try {
      const qrDataUrl = await QRCode.toDataURL(card.sourceUrl || topic.leadImage || 'https://en.wikipedia.org', {
        width: 116,
        margin: 1,
        color: { dark: '#10231A', light: '#F7F5EE' },
        errorCorrectionLevel: 'M',
      });
      const qrImg = document.createElement('img');
      qrImg.src = qrDataUrl;
      qrImg.style.cssText = 'display:block;width:58px;height:58px;';
      qrWrap.appendChild(qrImg);
    } catch {
      // QR is a nice-to-have; never fail the share over it
    }
    footer.appendChild(qrWrap);
    content.appendChild(footer);
    host.appendChild(content);

    // 4. Capture at 4x scale -> 1080x1920
    const canvas = await html2canvas(host, {
      width: CARD_W,
      height: CARD_H,
      scale: 4,
      backgroundColor: null,
      logging: false,
    });

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas blob generation failed'));
      }, 'image/png');
    });
  } finally {
    host.remove();
  }
}

/**
 * Shares the story card image via the Native Web Share API when file
 * sharing is supported; otherwise triggers a direct PNG download.
 *
 * The share carries the image, a short text blurb, and a link back to the
 * app (docs/riffle-improvements.md §4). `options.url` is the deep-link
 * for this topic/card; it defaults to the app origin when not provided.
 */
export async function shareStoryCard(
  card: FeedCard,
  topic: TopicDirectoryItem,
  options?: { url?: string }
): Promise<void> {
  const blob = await generateStoryCardImage(card, topic);
  const file = new File([blob], 'riffle-story.png', { type: 'image/png' });

  // Deep link back to the app for this topic/card (falls back to the origin).
  const url =
    options?.url ||
    (typeof window !== 'undefined' && window.location.origin ? window.location.origin : '');

  // Summary card: surface the first takeaway in the share text
  const firstTakeaway = topic.takeaways?.[0];
  const shareText =
    card.cardType === 'summary' && firstTakeaway
      ? `Key takeaways on ${topic.displayName}: ${firstTakeaway}`
      : `Check out this takeaway on ${topic.displayName}!`;

  if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    const shareData: ShareData = { files: [file], title: 'Riffle Story', text: shareText };
    if (url) shareData.url = url;
    await navigator.share(shareData);
    return;
  }

  // V1 audit (UX §3): browsers without file sharing still get the native
  // system share sheet for title/text/url — only devices with no Web Share
  // at all drop to the PNG download + clipboard fallback below.
  const textShareData: ShareData = { title: 'Riffle Story', text: shareText };
  if (url) textShareData.url = url;
  const canShareText =
    typeof navigator.share === 'function' &&
    (typeof navigator.canShare !== 'function' || navigator.canShare(textShareData));
  if (canShareText) {
    try {
      await navigator.share(textShareData);
      return;
    } catch (err) {
      // AbortError = user dismissed the sheet — do not double up on the
      // download fallback; any other failure falls through to it.
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }

  // Fallback: direct download (Web Share unavailable). The blurb + link are
  // copied to the clipboard so the recipient still has them alongside the image.
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = 'riffle-story.png';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);

  if (typeof navigator.clipboard?.writeText === 'function' && (shareText || url)) {
    navigator.clipboard.writeText(`${shareText}\n${url}`.trim()).catch(() => {});
  }
}
