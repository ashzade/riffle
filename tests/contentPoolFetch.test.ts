import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetchWiki } from '../server/contentPool.js';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve(addr.port);
    });
  });
}

test('fetchWiki aborts a hung upstream instead of waiting forever', async () => {
  // The 2026-11-24 harvests stalled for minutes on Wikipedia connects that never
  // resolved; every pool fetch must die with a TimeoutError, not hang the pass.
  const server = http.createServer(() => {
    /* deliberately never responds */
  });
  const port = await listen(server);
  try {
    await assert.rejects(
      () => fetchWiki(`http://127.0.0.1:${port}/hang`, { signal: AbortSignal.timeout(150) }),
      (err: unknown) => (err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError',
      'a non-responding upstream must surface a timeout, not a hang',
    );
  } finally {
    server.close();
  }
});

test('fetchWiki passes through a normal JSON response', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  const port = await listen(server);
  try {
    const res = await fetchWiki(`http://127.0.0.1:${port}/ok`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  } finally {
    server.close();
  }
});
