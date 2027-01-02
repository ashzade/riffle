import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';

import { assertPublicHostIp, assertPublicMediaUrl, fetchGuardedChain, isPrivateIp } from '../server/ssrfGuard.ts';

/**
 * story: e04s02 — the media proxy's SSRF guard, under test for the first time.
 *
 * Before this file `grep -rln ssrf tests/` returned nothing, which is how the guard's two real gaps
 * survived review-by-reading: the proxy validated the URL the caller supplied and then fetched a
 * *different* string (`decodedUrl`, server.ts:656) with `fetch`'s default `redirect: 'follow'`. A
 * per-hop policy is what closes it, and the policy is asserted here rather than in prose.
 *
 * No socket is opened. Redirect targets are produced by an injected `fetchOnce`, so the assertions are
 * about the chain the guard accepts, not about the network's mood.
 */

function res(status: number, location?: string): { status: number; headers: { get(n: string): string | null } } {
  return { status, headers: { get: (n: string) => (n.toLowerCase() === 'location' ? location ?? null : null) } };
}

describe('SSRF guard (e04s02)', () => {
  test('a host outside the allowlist is refused before anything is fetched', async () => {
    const r = await assertPublicMediaUrl('http://127.0.0.1:8080/internal');
    assert.equal(r.ok, false);
    assert.match(r.reason ?? '', /not allow-listed/);

    const meta = await assertPublicMediaUrl('http://169.254.169.254/latest/meta-data/');
    assert.equal(meta.ok, false, 'link-local metadata is not a media host');
  });

  test('a non-http(s) scheme is refused', async () => {
    const r = await assertPublicMediaUrl('file:///etc/passwd');
    assert.equal(r.ok, false);
    assert.match(r.reason ?? '', /protocol/);
  });

  test('redirects are re-validated per hop, so a 302 to a blocked address never resolves', async () => {
    const asked: string[] = [];
    const out = await fetchGuardedChain('https://images.pexels.com/photos/1.jpg', async (url) => {
      asked.push(url);
      return res(302, 'http://169.254.169.254/latest/meta-data/');
    });
    assert.equal(out.ok, false, 'a 302 out of the allowlist must not be followed');
    assert.match(out.ok === false ? out.reason : '', /not allow-listed|private IP|Blocked/);
    assert.deepEqual(
      asked,
      ['https://images.pexels.com/photos/1.jpg'],
      'the blocked target must never reach fetch',
    );
  });

  test('a redirect that stays inside the allowlist is followed', async () => {
    const asked: string[] = [];
    const out = await fetchGuardedChain(
      'https://live.staticflickr.com/a.jpg',
      async (url) => {
        asked.push(url);
        return asked.length === 1 ? res(302, 'https://live.staticflickr.com/b.jpg') : res(200);
      },
      3,
    );
    assert.equal(out.ok, true);
    assert.equal(asked.length, 2, 'a same-allowlist hop is legitimate and must still work');
  });

  test('a redirect chain longer than the hop limit is refused', async () => {
    let n = 0;
    const out = await fetchGuardedChain(
      'https://images.pexels.com/0.jpg',
      async () => res(302, `https://images.pexels.com/${(n += 1)}.jpg`),
      2,
    );
    assert.equal(out.ok, false);
    assert.match(out.ok === false ? out.reason : '', /Too many redirects/);
  });

  test('the proxy routes use the chain, not a bare fetch of the caller string', () => {
    // Q1 of the capsule: `assertPublicMediaUrl` returns a normalized URL that the old code discarded and
    // fetched `decodedUrl` instead. Citing the call shape is the check that survives a careless refactor.
    const src = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    assert.ok(
      /fetchGuardedChain\(/.test(src),
      'server.ts must fetch media through the per-hop guard (SEC-01)',
    );
  });

  test('BUG-2026-12-09T23-30: Wikimedia thumbnail and YouTube poster hosts pass the allowlist gate', async () => {
    // The dog-food feed 403'd every thumb.wikimedia.org poster (764 pool occurrences) and every
    // i.ytimg.com YouTube poster: both are legitimate media CDNs the allowlist simply never listed.
    // DNS is deliberately irrelevant here — a resolution failure still returns ok, so the assertion
    // is exactly about the allowlist decision.
    for (const url of [
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/1/1b/Test.JPG/640px-Test.JPG',
      'https://i.ytimg.com/vi/RJscAAjBaqM/hqdefault.jpg',
      'https://api.openverse.org/v1/images/2b57b1c8-c46b-474f-b5e3-e9c81fbdfc24/thumb/',
    ]) {
      const r = await assertPublicMediaUrl(url);
      assert.equal(r.ok, true, `${url} must clear the allowlist gate`);
    }
  });

  test('BUG-2026-12-09T23-30 negative control: lookalike hosts stay blocked', async () => {
    for (const url of [
      'https://thumb.wikimedia.org.evil.com/x.jpg',
      'https://i.ytimg.com.attack.net/x.jpg',
      'https://ytimg.com/x.jpg',
      'https://api.openverse.org.evil.com/x.jpg',
    ]) {
      const r = await assertPublicMediaUrl(url);
      assert.equal(r.ok, false, `${url} must not inherit a suffix match`);
      assert.match(r.reason ?? '', /not allow-listed/);
    }
  });

  test('SEC-07: global unicast IPv6 is public; reserved forms stay blocked', () => {
    // Asserted directly because reaching these classifications through DNS is what hid the bug: CI resolved
    // AAAA records, a laptop did not, and reading the code never ran either path.
    for (const publicV6 of ['2600:9000:1c00:1234::1', '2a00:1450:4001:824::200e']) {
      assert.equal(isPrivateIp(publicV6), false, `${publicV6} is routable v6, not private`);
    }
    for (const blocked of ['::1', '::', 'fd12:3456::1', 'fe80::1', 'fe90::1', '::ffff:10.0.0.1', '::ffff:169.254.169.254']) {
      assert.equal(isPrivateIp(blocked), true, `${blocked} must stay blocked`);
    }
    for (const publicV4 of ['142.250.4.102', '151.101.1.69']) assert.equal(isPrivateIp(publicV4), false);
    for (const blockedV4 of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '224.0.0.5', '0.0.0.0']) {
      assert.equal(isPrivateIp(blockedV4), true, `${blockedV4} must stay blocked`);
    }
  });

  test('assertPublicHostIp allows Wikimedia API hosts while blocking private IPs and non-http schemes', async () => {
    for (const url of [
      'https://en.wikipedia.org/w/api.php?action=query',
      'https://www.wikidata.org/w/api.php?action=wbgetentities',
      'https://query.wikidata.org/sparql',
    ]) {
      const r = await assertPublicHostIp(url);
      assert.equal(r.ok, true, `${url} must not be rejected by the media-host allowlist`);
    }

    for (const blocked of [
      'http://127.0.0.1:8080/internal',
      'http://169.254.169.254/latest/meta-data/',
    ]) {
      const r = await assertPublicHostIp(blocked);
      assert.equal(r.ok, false, `${blocked} must be blocked as a private IP`);
      assert.match(r.reason ?? '', /private IP/);
    }

    const fileCheck = await assertPublicHostIp('file:///etc/passwd');
    assert.equal(fileCheck.ok, false);
    assert.match(fileCheck.reason ?? '', /protocol/);
  });

  test('/api/wikimedia validates hops with assertPublicHostIp and all guarded fetches disable auto-redirects', () => {
    const src = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    const wikiStart = src.indexOf("app.all('/api/wikimedia'");
    assert.ok(wikiStart >= 0, 'server.ts defines /api/wikimedia');
    const wikiEnd = src.indexOf("app.post('/api/feed'", wikiStart);
    assert.ok(wikiEnd > wikiStart);
    const wikiRoute = src.slice(wikiStart, wikiEnd);

    assert.ok(
      wikiRoute.includes('assertPublicHostIp(url)'),
      '/api/wikimedia must validate hops with assertPublicHostIp, not MEDIA_PROXY_ALLOWED_HOSTS'
    );
    assert.ok(
      !wikiRoute.includes('assertPublicMediaUrl('),
      '/api/wikimedia must not call assertPublicMediaUrl (it rejects en.wikipedia.org and Wikidata)'
    );
    const manualRedirectMatches = src.match(/redirect:\s*'manual'/g) ?? [];
    assert.ok(
      manualRedirectMatches.length >= 4,
      'proxy-image, proxy-video, and wikimedia (GET/POST) must set redirect: manual for per-hop validation'
    );
  });
});
