import dns from 'dns';
import { promisify } from 'util';

const dnsLookup = promisify(dns.lookup);

const MEDIA_PROXY_ALLOWED_HOSTS = new Set([
  'upload.wikimedia.org',
  'commons.wikimedia.org',
  'wikimedia.org',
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

function isPrivateIp(ip: string): boolean {
  const addr = ip.toLowerCase();
  if (addr === '::1' || addr === '::') return true;
  if (addr.startsWith('fc') || addr.startsWith('fd')) return true;
  if (addr.startsWith('fe8') || addr.startsWith('fe9') || addr.startsWith('fea') || addr.startsWith('feb')) {
    return true;
  }
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);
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

  try {
    const resolved = await dnsLookup(hostname, { all: true });
    for (const { address } of resolved) {
      if (isPrivateIp(address)) {
        return { ok: false, reason: `Host resolves to private IP: ${hostname} -> ${address}` };
      }
    }
  } catch {
    // DNS failure — let upstream fetch surface the error.
  }

  return { ok: true, url: parsed };
}