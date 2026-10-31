/**
 * Transforms external media URLs (Wikimedia, NASA, Museum archives)
 * to route through the same-origin Express image proxy (/api/proxy-image).
 * This eliminates iframe sandbox restrictions, CORS errors, and Referrer stripping.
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
