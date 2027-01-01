import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { wikimediaFetch } from '../src/services/wikipediaService.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('wikimediaFetch proxy-only', () => {
  it('returns proxy JSON without a direct call', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL) => { calls.push(String(url)); return jsonResponse({ ok: 1 }); }) as typeof fetch;
    const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/summary/Foo');
    assert.equal(res.status, 200);
    assert.deepEqual(calls, ['/api/wikimedia?url=https%3A%2F%2Fen.wikipedia.org%2Fapi%2Frest_v1%2Fpage%2Fsummary%2FFoo']);
  });

  it('does not fall back to a direct Wikipedia call when the proxy 502s', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL) => { calls.push(String(url)); return new Response('bad gateway', { status: 502 }); }) as typeof fetch;
    const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/summary/Foo');
    assert.equal(res.status, 502);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith('/api/wikimedia'));
  });

  it('does not fall back when the proxy returns the SPA shell (200 text/html)', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string | URL) => { calls.push(String(url)); return new Response('<html/>', { status: 200, headers: { 'content-type': 'text/html' } }); }) as typeof fetch;
    const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/summary/Foo');
    assert.equal(res.status, 502);
    assert.equal(calls.length, 1);
  });

  it('returns 502 (no direct call) when the proxy fetch throws', async () => {
    let count = 0;
    globalThis.fetch = (async () => { count++; throw new Error('unreachable'); }) as typeof fetch;
    const res = await wikimediaFetch('https://en.wikipedia.org/api/rest_v1/page/summary/Foo');
    assert.equal(res.status, 502);
    assert.equal(count, 1);
  });
});
