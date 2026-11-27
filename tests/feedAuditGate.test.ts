import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// scripts/feed-audit.sh is the P1 quality gate for the feed. It is here in the suite because a
// gate that reports green when its own server is down is worse than no gate. The script spawns
// headless Chrome and runs `npx impeccable`, so these tests keep to paths that need no dev
// server: browser discovery, the server preflight, the page-identity check, and exit-code
// fidelity. The scan itself is exercised against a fixed HTML fixture, never the live feed, whose
// cards change between runs.
const execFileAsync = promisify(execFile);
const REPO = path.resolve('.');
const GATE = path.join(REPO, 'scripts', 'feed-audit.sh');
const BASELINE = path.join(REPO, 'specs', 'verifications', 'FEED_AUDIT_BASELINE.md');

async function runGate(env: Record<string, string> = {}): Promise<{ status: number; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('bash', [GATE], {
      cwd: REPO,
      timeout: 180_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, IMPECCABLE_BROWSER: '', ...env },
    });
    return { status: 0, out: `${stdout}${stderr}` };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { status: typeof e.code === 'number' ? e.code : 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

// listen() is async; address() is null until the socket is bound, so the port is awaited.
function serve(handler: http.RequestListener): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => server.close() });
    });
  });
}

test('the gate is wired up and never disables project config', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));
  const cmd: string | undefined = pkg.scripts?.['feed:audit'];
  assert.ok(cmd, 'package.json must expose the "feed:audit" script the story and e01s02 call');
  assert.match(cmd, /scripts\/feed-audit\.sh/, 'feed:audit must run scripts/feed-audit.sh, not a copy of it');
  // --no-config turns the gate back into the vacuous pass this story exists to remove: it drops
  // the ignore rules that carry the cream-palette justification along with the rest of the config.
  assert.doesNotMatch(fs.readFileSync(GATE, 'utf-8'), /--no-config/, 'the gate must not disable project config');
});

test('the gate fails loudly when it cannot find a Chromium build', async () => {
  // Acceptance 1: no browser on PATH must be a loud failure. Empty HOME hides the Playwright
  // download cache; a bare PATH hides any system browser. The server check runs first because it
  // is the cheapest, so this needs a live page for the browser lookup to be what fails.
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-no-home-'));
  const srv = await serve((_req, res) => res.end('<html><head><title>Riffle — placeholder</title></head></html>'));
  try {
    const { status, out } = await runGate({
      HOME: emptyHome,
      PATH: '/usr/bin:/bin',
      FEED_AUDIT_URL: srv.url,
      FEED_AUDIT_CDP_PORT: '9499',
    });
    assert.equal(status, 1, `expected a non-zero exit, got ${status}:\n${out}`);
    assert.match(out, /chrome|chromium/i, 'the message must name the missing browser');
  } finally {
    srv.close();
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test('a missing dev server exits 1 — the gate never reports a clean scan over an empty page', async () => {
  // Acceptance 3: the silent-pass bug. Port 1 is privileged and nothing listens there, so the
  // page never loads, the detector finds nothing to criticise in an error page, and a naive
  // script calls that "clean".
  const { status, out } = await runGate({ FEED_AUDIT_URL: 'http://127.0.0.1:1/', FEED_AUDIT_CDP_PORT: '9498' });
  assert.equal(status, 1, `expected exit 1 when no server is up, got ${status}:\n${out}`);
  assert.doesNotMatch(out, /clean/i, 'an unreachable server must never be reported as a clean scan');
  assert.match(out, /server|not reachable|unreachable/i, 'the failure must say the server was missing');
});

test('a server that answers but is not the feed is refused, not scanned', async () => {
  // The gate targets one specific app. Scanning an unrelated page and calling the result a feed
  // audit is the same lie as scanning nothing.
  const srv = await serve((_req, res) => res.end('<html><head><title>Something Else</title></head><body>ok</body></html>'));
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9497' });
    assert.notEqual(status, 0, `expected a non-zero exit against a non-feed page, got 0:\n${out}`);
    assert.doesNotMatch(out, /clean/i, 'a page that is not the feed must never be reported clean');
    assert.match(out, /Riffle|feed/i, 'the failure must say the page was not the feed');
  } finally {
    srv.close();
  }
});

test('the gate mirrors the detector exit code, not its own cleanup result', async () => {
  // Acceptance 4. The fixture page carries two known anti-patterns, so a correct run must exit 2.
  // It once exited 1 instead: the EXIT trap ran rm -rf against a Chrome profile that was still
  // being written, `set -e` turned that into a harness failure, and the real verdict was lost.
  const html = fs.readFileSync(path.join(REPO, 'tests', 'fixtures', 'feedAuditGate.fixture.html'), 'utf-8');
  const srv = await serve((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9496' });
    assert.equal(status, 2, `expected exit 2 (findings present) for the fixture, got ${status}:\n${out}`);
    assert.match(out, /findings present/, 'the run must report findings, not a harness failure');
  } finally {
    srv.close();
  }
});

test('the measured baseline is committed and cites the file and line behind each finding', () => {
  // Acceptance 2. A baseline of counts alone is unactionable, and an empty baseline is how a
  // gate quietly stops meaning anything.
  assert.ok(fs.existsSync(BASELINE), `missing ${path.relative(REPO, BASELINE)} — run npm run feed:audit and record it`);
  const body = fs.readFileSync(BASELINE, 'utf-8');
  const ruleRows = body.match(/`?(undersized-ui-text|text-occlusion|cream-palette|side-tab|small-cap-inversion)`?/g) ?? [];
  assert.ok(ruleRows.length >= 3, `baseline names fewer than three rules: ${ruleRows.join(', ') || 'none'}`);
  const citations = body.match(/src\/[A-Za-z0-9_./-]+\.tsx?:\d+/g) ?? [];
  assert.ok(citations.length >= 3, `baseline has ${citations.length} file:line citations, expected at least 3`);
  assert.match(body, /counted|primary/i, 'baseline must state how many findings the gate counted');
});

test('every file:line the baseline cites resolves to a real file', () => {
  // Acceptance 2, part two. A baseline whose citations drift from the code is worse than none: the
  // next agent will "fix" a line that never held the defect.
  const body = fs.readFileSync(BASELINE, 'utf-8');
  const citations = [...new Set(body.match(/src\/[A-Za-z0-9_./-]+\.tsx?:\d+/g) ?? [])];
  assert.ok(citations.length >= 3, `expected at least 3 citations, found ${citations.length}`);
  for (const cite of citations) {
    const [rel, lineStr] = cite.split(':');
    assert.ok(fs.existsSync(path.join(REPO, rel)), `baseline cites a file that does not exist: ${cite}`);
    const lines = fs.readFileSync(path.join(REPO, rel), 'utf-8').split('\n');
    const line = Number(lineStr);
    assert.ok(line >= 1 && line <= lines.length, `baseline cites ${cite}, but that file has ${lines.length} lines`);
  }
});

test('the cream-palette suppression carries its own removal condition', () => {
  // Acceptance 4. The story allows two honest outcomes — document the palette as a deliberate
  // choice, or suppress the rule with a written reason. The detector offers no reason field on a
  // rule-level ignore, so the reason lives in DESIGN.md and in the baseline, and this test reads it
  // there. What it will not accept is a silent suppression.
  const configPath = path.join(REPO, '.impeccable', 'config.json');
  const designPath = path.join(REPO, 'DESIGN.md');
  assert.ok(fs.existsSync(designPath), 'DESIGN.md is missing: the palette has no recorded source');
  const config = fs.existsSync(configPath)
    ? (JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { detector?: { ignoreRules?: string[] } })
    : {};
  const suppressed = config.detector?.ignoreRules?.includes('cream-palette') === true;
  const design = fs.readFileSync(designPath, 'utf-8');
  const baseline = fs.readFileSync(BASELINE, 'utf-8');

  if (suppressed) {
    assert.match(design, /contested/i, 'DESIGN.md must call the cream canvas contested, not defend it');
    assert.match(design, /e01s04/, 'DESIGN.md must name the story that replaces the page ground');
    assert.match(baseline, /suppressed/i, 'the baseline must record that cream-palette is suppressed');
    assert.match(baseline, /--no-design-system/, 'the baseline must show the A/B that ruled out documenting it');
    assert.match(baseline, /must delete that entry/, 'the suppression must carry its own removal condition');
  } else {
    // Not suppressed: then the rule must be reported, or the cream value must be gone from the source.
    assert.match(design, /colors:[\s\S]*paper/i, 'DESIGN.md must document the palette');
  }
});

test('the gate never disables project config', () => {
  // --no-config drops the ignore rules wholesale, which is the vacuous-pass shortcut this whole
  // story exists to remove. If a future edit adds it, the suppression above stops being a
  // decision anyone can read and the gate starts ignoring everything.
  assert.doesNotMatch(fs.readFileSync(GATE, 'utf-8'), /--no-config/, 'feed-audit.sh must not pass --no-config');
});

test('the cream-palette ignore does not widen: the file set carrying the value is frozen', () => {
  // detector.ignoreRules turns cream-palette off for the whole project, which means the detector
  // will happily accept the value in a file nobody reviewed. This ratchet is the compensating
  // control: the suppression is scoped in practice to the 20 files that already use the surface,
  // and any new one has to be added here by the story that intends it. e01s04 shrinks this list
  // toward empty; a commit that grows it is spreading a value the design system calls contested.
  // Both spellings count: the detector reports the computed background as rgb(247, 245, 238), and the
  // source spells it as hex. Matching one and not the other is how a ratchet stops biting.
  const CREAM = /f7f5ee|247,\s*245,\s*238/i;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        walk(full);
      } else if (/\.(tsx?|css|html)$/.test(entry.name) && CREAM.test(fs.readFileSync(full, 'utf-8'))) {
        files.push(path.relative(REPO, full));
      }
    }
  };
  walk(path.join(REPO, 'src'));
  if (fs.existsSync(path.join(REPO, 'index.html')) && CREAM.test(fs.readFileSync(path.join(REPO, 'index.html'), 'utf-8'))) {
    files.push('index.html');
  }
  assert.deepEqual(
    files.sort(),
    [
      'index.html',
      'src/App.tsx',
      'src/components/CardMoreMenu.tsx',
      'src/components/CardOverflowMenu.tsx',
      'src/components/FeedContainer.tsx',
      'src/components/LoadingSlide.tsx',
      'src/components/RetiredLandingCard.tsx',
      'src/components/RiffleLogo.tsx',
      'src/components/SaveButton.tsx',
      'src/components/SavedDrawer.tsx',
      'src/components/TopicCardFooter.tsx',
      'src/components/TopicHeader.tsx',
      'src/components/TopicRow.tsx',
      'src/components/cards/IntroCard.tsx',
      'src/components/cards/NarrativeHookCard.tsx',
      'src/components/cards/SummaryCard.tsx',
      'src/components/media/RiffleMediaViewer.tsx',
      'src/index.css',
      'src/utils/categoryGradients.ts',
      'src/utils/share.ts',
    ].sort(),
    'the set of files using the contested cream surface changed; e01s04 is the story meant to shrink it',
  );
});
