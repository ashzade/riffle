/**
 * Transforms external media URLs (Wikimedia, NASA, Museum archives)
 * to route through the same-origin Express image proxy (/api/proxy-image).
 * This eliminates iframe sandbox restrictions, CORS errors, and Referrer stripping.
 *
 * e14s01 sizing decision: Wikimedia thumb widths are left alone. The baseline
 * showed 960 px served for 390 CSS px cards (1,170 device px at DPR 3) — below
 * device pixels, not wasteful. Rewriting to a smaller width (e.g. 720 px) was
 * measured live: thumb.wikimedia.org returns 400 for non-pre-cached widths
 * (720/800/1024/128/256/480/640 all 400; only the pre-cached 960 returns 200),
 * so a rewrite would break hero images. Proxy-side resizing needs a new
 * dependency, which the story forbids without documented justification.
 */
export function getProxiedImageUrl(url?: string): string {
  if (!url) return '';

  const trimmed = url.trim();
  if (!trimmed) return '';

  // Already local, proxied, or data URI
  if (trimmed.startsWith('/') || trimmed.startsWith('data:')) {
    return trimmed;
  }

  // Wrap external HTTP/HTTPS resources in the same-origin proxy
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return `/api/proxy-image?url=${encodeURIComponent(trimmed)}`;
  }

  return trimmed;
}
