// story: e04s02 — the per-hop URL policy the media proxy fetches under.
import dns from 'dns';
import { promisify } from 'util';

const dnsLookup = promisify(dns.lookup);

const MEDIA_PROXY_ALLOWED_HOSTS = new Set([
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'wikimedia.org',
  // BUG-2026-12-09T23-30: Wikimedia's thumbnail CDN and YouTube's poster host were never listed,
  // so the proxy 403'd every thumb.wikimedia.org / i.ytimg.com poster (764 + all YouTube cards).
  'thumb.wikimedia.org',
  'i.ytimg.com',
  // Found by the same post-fix dog-food sweep: Openverse tier-4 fact images are stored as
  // api.openverse.org mediaUrls and 403'd identically. Caption/citation hosts (cdnc.ucr.edu
  // etc.) are NOT media URLs and stay out.
  'api.openverse.org',
  'images-assets.nasa.gov',
  'www.nasa.gov',
  'images.nasa.gov',
  'apod.nasa.gov',
  'ids.si.edu',
  'collections.si.edu',
  'collectionapi.metmuseum.org',
  'images.metmuseum.org',
  'api.artic.edu',
  'www.artic.edu',
  'live.staticflickr.com',
  'images.pexels.com',
  'cdn.pixabay.com',
]);

/**
 * Exported for tests. SEC-07: these classifications are otherwise reachable only through DNS, which is
 * exactly why the bug survived reading — CI's runner resolved AAAA records and a laptop did not.
 */
export function isPrivateIp(ip: string): boolean {
  const addr = ip.toLowerCase();
  if (addr === '::1' || addr === '::') return true;
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true;
  if (addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) {
    return true;
  }
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);
  if (addr.includes(':')) {
    // SEC-07 (found by CI, not by reading). The old fallthrough handed IPv6 text to isPrivateIpv4, whose
    // first line returns true for anything that is not four dotted octets — so every global unicast address
    // (2600:…, 2a00:…) was classified PRIVATE and any allowlisted CDN with a AAAA record was refused with
    // "resolves to private IP". Fail-closed, so it broke media rather than bypassing the guard, and it made
    // the guard's real coverage narrower than the review claimed. Unspecified and the mapped/ULA/link-local
    // forms are handled above; what remains is routable v6.
    return addr === '::';
  }
  return isPrivateIpv4(addr);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 127) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export interface SsrfCheckResult {
  ok: boolean;
  reason?: string;
  url?: URL;
}

async function validatePublicDns(hostname: string): Promise<string | null> {
  try {
    const resolved = await dnsLookup(hostname, { all: true });
    for (const { address } of resolved) {
      if (isPrivateIp(address)) {
        return `Host resolves to private IP: ${hostname} -> ${address}`;
      }
    }
  } catch {
    // DNS failure — let upstream fetch surface the error.
  }
  return null;
}

/**
 * Validate URL syntax, http(s) scheme, and that the host does not resolve to a
 * private/loopback/link-local address — without applying MEDIA_PROXY_ALLOWED_HOSTS.
 * For routes that enforce their own strict host allowlist (such as /api/wikimedia).
 */
export async function assertPublicHostIp(rawUrl: string): Promise<SsrfCheckResult> {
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
  const dnsError = await validatePublicDns(hostname);
  if (dnsError) {
    return { ok: false, reason: dnsError };
  }

  return { ok: true, url: parsed };
}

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

  const dnsError = await validatePublicDns(hostname);
  if (dnsError) {
    return { ok: false, reason: dnsError };
  }

  return { ok: true, url: parsed };
}
/** The minimal response shape the redirect walk needs; keeps it testable without a socket. */
export interface RedirectableResponse {
  status: number;
  headers: { get(name: string): string | null };
}

export type GuardedFetchResult<T> = { ok: true; response: T; url: string } | { ok: false; reason: string };

/**
 * Fetch `startUrl` and follow redirects, re-running the guard on every hop.
 *
 * WHY THIS EXISTS. `assertPublicMediaUrl` validated the URL the caller supplied, but `fetch` defaults to
 * `redirect: 'follow'`, and nothing in the codebase set a redirect policy (verified by
 * `grep -n redirect server.ts server/ssrfGuard.ts` returning no matches before this change). An
 * allowlisted host that answers 302 to `http://169.254.169.254/…` was therefore fetched with the guard
 * never running on the target — a one-request SSRF through a host we trust (e04s02, finding SEC-01).
 *
 * `fetchOnce` is injected so the policy is testable deterministically: no socket, no DNS for the fake
 * target, and the assertion is about the chain rather than about the network.
 */
export async function fetchGuardedChain<T extends RedirectableResponse>(
  startUrl: string,
  fetchOnce: (url: string) => Promise<T>,
  maxHops = 3,
  validate: (url: string) => Promise<SsrfCheckResult> = assertPublicMediaUrl,
): Promise<GuardedFetchResult<T>> {
  let current = startUrl;
  for (let hop = 0; hop <= maxHops; hop += 1) {
    const check = await validate(current);
    if (!check.ok) return { ok: false, reason: check.reason ?? 'Blocked' };

    const response = await fetchOnce(current);
    if (response.status < 300 || response.status >= 400) return { ok: true, response, url: current };

    const location = response.headers.get('location');
    if (!location) return { ok: true, response, url: current };
    try {
      current = new URL(location, current).toString();
    } catch {
      return { ok: false, reason: 'Invalid redirect target' };
    }
  }
  return { ok: false, reason: `Too many redirects (>${maxHops})` };
}
