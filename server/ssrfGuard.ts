import dns from 'dns';
import { promisify } from 'util';

const dnsLookup = promisify(dns.lookup);

/**
 * Host allowlist for the image/video proxy routes.
 *
 * These are the only upstreams the media cascade legitimately fetches from.
 * `/api/wikimedia` has its own (separate) allowlist — this list is for the
 * raw binary proxies `/api/proxy-image` and `/api/proxy-video`.
 */
const MEDIA_PROXY_ALLOWED_HOSTS = new Set([
  // Wikimedia (Commons thumbnails, originals, video)
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'wikimedia.org',
  // NASA
  'images-assets.nasa.gov',
  'www.nasa.gov',
  'images.nasa.gov',
  'apod.nasa.gov',
  // Smithsonian
  'ids.si.edu',
  'collections.si.edu',
  // Met Museum
  'collectionapi.metmuseum.org',
  'images.metmuseum.org',
  // Art Institute of Chicago
  'api.artic.edu',
  'www.artic.edu',
  // Openverse / Flickr / Pexels / Pixabay CDNs
  'live.staticflickr.com',
  'images.pexels.com',
  'cdn.pixabay.com',
  'upload.wikimedia.org',
]);

/**
 * IPv4/IPv6 patterns that must never be fetched via the proxy: loopback,
 * private (RFC1918), link-local (including the cloud metadata endpoint
 * 169.254.169.254), and unspecified addresses.
 *
 * This is a belt-and-suspenders check on top of the host allowlist: even if
 * an allowlisted hostname resolves to a private IP (DNS rebinding), we block
 * the fetch.
 */
function isPrivateIp(ip: string): boolean {
  const addr = ip.toLowerCase();

  // IPv6 loopback / unspecified
  if (addr === '::1' || addr === '::') return true;

  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10)
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true;
  if (addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:x.x.x.x) — unwrap and check the v4 part
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);

  return isPrivateIpv4(addr);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => isNaN(n) || n < 0 || n > 255)) {
    // Not a valid IPv4 — treat as private (block) to be safe.
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 127) return true; // this-host / loopback
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local + metadata)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export interface SsrfCheckResult {
  ok: boolean;
  reason?: string;
  url?: URL;
}

/**
 * Validates a user-supplied media URL for the proxy routes.
 *
 * Rejects:
 *  - non-http(s) protocols
 *  - hosts not in the media-proxy allowlist
 *  - hosts whose DNS resolution yields any private/loopback/link-local IP
 *
 * Returns `{ ok: true, url }` on success or `{ ok: false, reason }` on
 * rejection. Callers should return HTTP 403 with the reason.
 */
export async function assertPublicMediaUrl(rawUrl: string): Promise<SsrfCheckResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Invalid protocol' };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!MEDIA_PROXY_ALLOWED_HOSTS.has(hostname)) {
    return { ok: false, reason: `Host not allow-listed: ${hostname}` };
  }

  // Resolve and block private/link-local IPs (DNS-rebinding defence).
  try {
    const resolved = await dnsLookup(hostname, { all: true });
    for (const { address } of resolved) {
      if (isPrivateIp(address)) {
        return { ok: false, reason: `Host resolves to private IP: ${hostname} -> ${address}` };
      }
    }
  } catch {
    // DNS failure — let the upstream fetch surface the error rather than
    // blocking here. The allowlist still prevents arbitrary-host abuse.
  }

  return { ok: true, url: parsed };
}