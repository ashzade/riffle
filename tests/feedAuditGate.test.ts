// story: e01s01
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { findChrome } from '../scripts/lib/headless-browser.mjs';

// scripts/feed-audit.sh is the P1 quality gate for the feed. It is here in the suite because a
// gate that reports green when its own server is down is worse than no gate. Two rules shape this
// file: nothing may depend on *which* deck the feed serves, and nothing may depend on *which
// machine* runs it. Tests that spawn a browser therefore declare that dependency and skip with a
// reason where no browser exists — except under CI, where a skipped scan is a hole, so they fail.
const execFileAsync = promisify(execFile);
const REPO = path.resolve('.');
const GATE = path.join(REPO, 'scripts', 'feed-audit.sh');
const BASELINE = path.join(REPO, 'specs', 'verifications', 'FEED_AUDIT_BASELINE.md');
const CREATION_OWNER =
  'specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md';
const isCi = (): boolean => process.env.GITHUB_ACTIONS === 'true';
const browserAvailable = findChrome() !== null;

// Identity and mount are decided after Chrome is up, so "no browser on this machine" is a real
// condition rather than a gate bug. A skip under CI is not: CI installs a browser, so a skip there
// means the control quietly stopped being measured. One helper, because four copies of that rule is
// four chances to weaken one of them without noticing.
type SkipCapable = { skip(message?: string): void };
const requireBrowser = (t: SkipCapable, why: string): boolean => {
  if (browserAvailable) return true;
  assert.ok(!isCi(), `${why} — CI installs a browser, so skipping there would hide the control`);
  t.skip('no Chromium browser found (set IMPECCABLE_BROWSER to run this locally)');
  return false;
};

async function runGate(env: Record<string, string> = {}): Promise<{ status: number; out: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('bash', [GATE], {
      cwd: REPO,
      timeout: 240_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, IMPECCABLE_BROWSER: '', ...env },
    });
    return { status: 0, out: `${stdout}${stderr}` };
  } catch (err) {
    const e = err as { code?: number; status?: number; stdout?: string; stderr?: string };
    const status = typeof e.status === 'number' ? e.status : typeof e.code === 'number' ? e.code : -1;
    return { status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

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

// A PATH containing only what the gate needs *before* it looks for a browser. Symlinking real
// binaries beats rewriting PATH: `env PATH=/usr/bin:/bin npm run feed:audit` cannot run at all,
// because npm is not on that PATH, so the wrapper dies and the browser branch is never reached.
function browserlessEnv(): { env: Record<string, string>; cleanup: () => void } {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-fake-bin-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffle-no-home-'));
  for (const tool of ['bash', 'node', 'curl', 'dirname', 'sh', 'mktemp', 'grep', 'sed', 'head', 'kill', 'cat']) {
    const fromPath = (process.env.PATH ?? '').split(path.delimiter)
      .map((dir) => path.join(dir, tool))
      .find((cand) => fs.existsSync(cand));
    const src = tool === 'node' ? process.execPath : fromPath;
    assert.ok(src, `test harness cannot locate ${tool} to build a browserless PATH`);
    fs.rmSync(path.join(bin, tool), { force: true });
    fs.symlinkSync(fs.realpathSync(src), path.join(bin, tool));
  }
  return {
    env: { PATH: bin, HOME: home, USERPROFILE: home, PLAYWRIGHT_BROWSERS_PATH: '' },
    cleanup: () => {
      fs.rmSync(bin, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

function fixtureServer(file: string): Promise<{ url: string; close: () => void }> {
  const html = fs.readFileSync(path.join(REPO, 'tests', 'fixtures', file), 'utf-8');
  return serve((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
}

const GATE_SCRIPT = fs.readFileSync(GATE, 'utf-8');

test('the gate is wired up, pinned, and never disables project config', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));
  const cmd: string | undefined = pkg.scripts?.['feed:audit'];
  assert.ok(cmd, 'package.json must expose the "feed:audit" script the story and e01s02 call');
  assert.match(cmd, /scripts\/feed-audit\.sh/, 'feed:audit must run scripts/feed-audit.sh, not a copy of it');
  const script = fs.readFileSync(GATE, 'utf-8');
  // --no-config turns the gate back into the vacuous pass this story exists to remove: it drops the
  // waivers that carry their reasons along with the rest of the config.
  assert.doesNotMatch(script, /--no-config/, 'the gate must not disable project config');
  // An unpinned `npx impeccable` resolves whatever the registry serves today, so "green" would mean
  // a different rule set than the baseline describes. The pin and the doc must agree.
  // The pin is declared once as a default and used by both invocation paths: `node <cached cli>` only
  // when that cache says it is this version, and `npx impeccable@$VERSION` otherwise.
  const pin = script.match(/FEED_AUDIT_IMPECCABLE_VERSION:-([\d.]+)/);
  assert.ok(pin, 'feed-audit.sh must declare a pinned impeccable version');
  assert.match(script, /impeccable@\$\{IMPECCABLE_VERSION\}/, 'the npx fallback must resolve the pinned spec');
  // The preflight wait is operator-tunable: a cold boot can outlast a fixed 3s, and the script
  // documented FEED_AUDIT_TIMEOUT while hardcoding the wait. Both halves are pinned — the default and
  // the use — because either one alone could regress to a fixed timeout.
  assert.match(script, /FEED_AUDIT_TIMEOUT:-\d+/, 'the preflight timeout must default in one place');
  assert.match(script, /curl -sf --max-time "\$FEED_AUDIT_TIMEOUT"/, 'the preflight must honour the timeout knob it declares');
  // Not "do these two tokens appear on one line" — that stayed true when the comparison itself was
  // replaced by a non-empty check on the cached version, which would have used any cached CLI.
  assert.match(script, /\[\[ "\$cached_version" == "\$IMPECCABLE_VERSION" \]\]/, 'a cached CLI is used only when its own manifest reports the pinned version');
  const pinned = pin?.[1];
  assert.match(
    fs.readFileSync(BASELINE, 'utf-8'),
    new RegExp(`impeccable \\*\\*?${pinned}`),
    `FEED_AUDIT_BASELINE.md must name the detector build it measured (${pinned})`,
  );
});

test('the gate fails loudly when no browser exists on this machine, whatever the machine is', async () => {
  // Acceptance 1. Hermetic by construction: the browser resolver is handed a PATH with no browser
  // and a home with no Playwright cache, so this asserts the same thing on macOS and on Linux CI.
  // It once did not: it cleared PATH only, which leaves the Playwright cache under HOME findable.
  const { env, cleanup } = browserlessEnv();
  const srv = await serve((_req, res) => res.end('<html><head><title>Riffle — placeholder</title></head></html>'));
  try {
    const { status, out } = await runGate({ ...env, FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9499' });
    assert.equal(status, 1, `expected a non-zero exit, got ${status}:\n${out}`);
    assert.match(out, /chrome|chromium/i, 'the message must name the missing browser');
    assert.doesNotMatch(out, /clean/i, 'a scan that never ran must never read as clean');
  } finally {
    srv.close();
    cleanup();
  }
});

test('a missing dev server exits 1 — the gate never reports a clean scan over an empty page', async () => {
  // Acceptance 3: the silent-pass bug. Port 1 is privileged and nothing listens there, so the page
  // never loads, the detector finds nothing to criticise in an error page, and a naive script calls
  // that "clean". Browser-free only while the preflight stands: delete it and this run falls through
  // to the browser check, launches Chrome, and fails at page identity ~20s later. That is why the
  // assertion names the preflight sentence rather than matching anything that says "server" — an
  // assertion that bites for a reason unrelated to the thing under test is not a control.
  const { status, out } = await runGate({ FEED_AUDIT_URL: 'http://127.0.0.1:1/', FEED_AUDIT_CDP_PORT: '9498' });
  assert.equal(status, 1, `expected exit 1 when no server is up, got ${status}:\n${out}`);
  assert.doesNotMatch(out, /clean/i, 'an unreachable server must never be reported as a clean scan');
  assert.match(out, /no server answering/, 'the failure must come from the preflight, not from a later stage');
  // Exit 1 alone is not evidence. Deleting only the preflight's `exit 1` left the gate refusing at the
  // CDP stage ~30s later, same exit code, and the test above stayed green — the control looked like it
  // bit when the script had merely fallen through to the next check. Naming the later stages' own
  // diagnostics is what makes "this failed at the preflight" a real claim.
  assert.doesNotMatch(
    out,
    /could not inspect the page|is not an open tab|never rendered the feed surface|not the Riffle app/,
    'a dead server must be refused before any browser is launched, not at the CDP stage',
  );
});

test('a server that answers but is not the feed is refused, not scanned', async (t) => {
  // The gate targets one specific app. Scanning an unrelated page and calling the result a feed
  // audit is the same lie as scanning nothing.
  //
  // This one needs a browser: identity is decided after Chrome is up, by looking at the tab. The
  // first version of the test claimed otherwise and asserted `notEqual(status, 0)` plus
  // `/Riffle|feed/i`, which is unfailable — every diagnostic line the gate writes is prefixed
  // `feed-audit:` — so on a machine with no Chromium the run exited 1 at the browser check, both
  // assertions passed anyway, and the identity control was vacuous.
  if (!requireBrowser(t, 'the identity check runs after Chrome starts')) return;
  const srv = await serve((_req, res) => res.end('<html><head><title>Something Else</title></head><body><main>ok</main></body></html>'));
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9497' });
    assert.equal(status, 1, `expected exit 1 (harness refusal) against a non-feed page, got ${status}:\n${out}`);
    assert.doesNotMatch(out, /clean/i, 'a page that is not the feed must never be reported clean');
    assert.match(out, /is not the Riffle app/, 'the failure must say the page was not the app');
  } finally {
    srv.close();
  }
});

test('a page that is the app but never mounted the feed surface is refused, not scanned clean', async (t) => {
  // The static shell is the hole this closes. index.html hardcodes the app title and nothing in src/
  // assigns document.title, so a page whose bundle crashed answers with the right title and an empty
  // document. A title-only identity check scans that as the feed, the detector finds nothing to
  // criticise in an empty DOM, and the gate prints "clean". This fixture copies the real shell title
  // verbatim and mounts nothing, so the only thing separating it from a working feed is <main>.
  if (!requireBrowser(t, 'the mount check needs a browser')) return;
  const shell = fs.readFileSync(path.join(REPO, 'index.html'), 'utf-8');
  const srv = await serve((_req, res) => res.end(shell));
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9494' });
    assert.equal(status, 1, `an unmounted shell must exit 1, got ${status}:\n${out}`);
    assert.match(out, /never rendered the feed surface/, 'the failure must name the missing mount, not the app');
    assert.doesNotMatch(out, /clean/i, 'an empty page must never be reported as a clean scan');
  } finally {
    srv.close();
  }
});

test('an unexpected detector exit code is normalised to the documented harness failure', () => {
  // The contract the docs print is 0 clean / 2 findings / 1 harness. A detector that dies with 3, or
  // an npx that fails to resolve the pin with 128, would otherwise exit with its own code, and every
  // caller that reads the exit code for "is the feed clean" gets a fourth meaning nobody documented.
  assert.match(
    GATE_SCRIPT,
    /\*\)[^\n]*harness failure[^\n]*code=1[^\n]*;;/,
    'the default arm of the exit-code case must rewrite the code to 1',
  );
});

test('the gate exits 2 and reports findings for a page it criticises', async (t) => {
  // Acceptance 4, half one. The fixture carries known anti-patterns, so a correct run must exit 2.
  // It once exited 1 instead: the EXIT trap ran rm -rf against a Chrome profile that was still being
  // written, `set -e` turned that into a harness failure, and the real verdict was lost.
  if (!requireBrowser(t, 'the feed audit gate needs a Chromium build')) return;
  const srv = await fixtureServer('feedAuditGate.fixture.html');
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9496' });
    assert.equal(status, 2, `expected exit 2 (findings present) for the fixture, got ${status}:\n${out}`);
    assert.match(out, /findings present/, 'the run must report findings, not a harness failure');
  } finally {
    srv.close();
  }
});

test('the gate exits 0 for a page it cannot criticise', async (t) => {
  // Acceptance 4, half two. 0 and 1 are indistinguishable unless something proves 0 is reachable:
  // a gate that can only ever return "harness failure" looks exactly like a gate that passed. The
  // clean control fixture is scanned the same way as the dirty one, so the pair pins the contract
  // 0 = clean, 2 = findings, 1 = the harness itself broke.
  if (!requireBrowser(t, 'the feed audit gate needs a Chromium build')) return;
  const srv = await fixtureServer('feedAuditGate.clean-fixture.html');
  try {
    const { status, out } = await runGate({ FEED_AUDIT_URL: srv.url, FEED_AUDIT_CDP_PORT: '9495' });
    assert.equal(status, 0, `expected exit 0 (clean) for the control fixture, got ${status}:\n${out}`);
    assert.match(out, /clean — no findings/, 'a clean scan must say so in the words the contract uses');
  } finally {
    srv.close();
  }
});

test('the measured baseline names the rules the gate actually reports, and cites real lines', () => {
  // Acceptance 2. A baseline of counts alone is unactionable, an empty baseline is how a gate
  // quietly stops meaning anything, and a baseline that names rules the gate cannot report is a
  // list of things nobody will ever fix. These are the rule ids the detector emits for this feed.
  // The detector's vocabulary for this app. undersized-ui-text and tiny-text are here because the
  // detector can still emit them — e01s02 removed the code that made it do so, not the rules — and the
  // assertions below require the two fixed ones to be absent from the counted table and present in
  // Resolutions. A rule that leaves the table silently is how debt comes back.
  const REPORTED_RULES = ['undersized-ui-text', 'text-occlusion', 'cream-palette', 'tiny-text', 'straggler'];
  // undersized-ui-text left the table because its cause left the source. tiny-text did not: the
  // 11px category link meets this story's floor and trips the detector's 12px body threshold, so it
  // stays a counted finding with a written reason. A list of "fixed" rules that grows to cover a rule
  // still firing is how a baseline starts describing a feed that does not exist.
  const FIXED_IN_E01S02 = ['undersized-ui-text'];
  assert.ok(fs.existsSync(BASELINE), `missing ${path.relative(REPO, BASELINE)} — run npm run feed:audit and record it`);
  assert.ok(fs.existsSync(BASELINE), `missing ${path.relative(REPO, BASELINE)} — run npm run feed:audit and record it`);
  const body = fs.readFileSync(BASELINE, 'utf-8');
  // Section-aware. The first version of this check scanned the whole document, so a rule named in
  // the "Waived" table satisfied an assertion about the "Counted" one — deleting the counted
  // cream-palette row left the suite green. Each claim is now checked against the section it belongs
  // to, and the prose tally has to agree with the number of rows.
  const section = (heading: string) => {
    const at = body.indexOf(heading);
    if (at < 0) return '';
    const rest = body.slice(at + heading.length);
    const next = rest.search(/^## /m);
    return next < 0 ? rest : rest.slice(0, next);
  };
  const rowsIn = (text: string) => [...text.matchAll(/^\| \d+ \| `([a-z][a-z0-9-]+)` \|.*$/gm)].map((m) => m[1]);
  const counted = rowsIn(section('## Counted findings'));
  const advisory = section('## Advisory');
  // The vocabulary is only a claim if something compares it with the tables. The first version kept
  // REPORTED_RULES in a `void` and never read it, so `straggler` could leave the advisory section or a
  // sixth rule could appear in the counted table with the suite green.
  const ruleCells = [...body.matchAll(/^\|\s*`([a-z][a-z0-9-]+)`\s*\|/gm)].map((m) => m[1]);
  for (const rule of new Set([...counted, ...rowsIn(advisory)])) {
    assert.ok(REPORTED_RULES.includes(rule), `baseline lists "${rule}" but the gate was never measured reporting it`);
  }
  for (const rule of REPORTED_RULES) {
    assert.ok(
      counted.includes(rule) || ruleCells.includes(rule) || advisory.includes('`' + rule + '`') || section('## Resolutions').includes('`' + rule + '`'),
      `${rule} is in the measured vocabulary but appears in neither table`,
    );
  }
  // e01s03 shipped: the fan's labels are decoration now, so the rule must be gone from the counted
  // table and must not come back without a Resolutions entry explaining what measured its removal.
  assert.ok(!counted.includes('text-occlusion'), 'text-occlusion was fixed in e01s03; it must not reappear as a counted row');
  assert.ok(
    section('## Resolutions').includes('`text-occlusion`'),
    'text-occlusion is absent from the counted table, so the Resolutions section must say what removed it and how that was measured',
  );
  for (const rule of FIXED_IN_E01S02) {
    assert.ok(!counted.includes(rule), `${rule} was fixed in e01s02; it must not reappear as a counted row`);
    assert.ok(
      section('## Resolutions').includes('`' + rule + '`'),
      `${rule} is absent from the counted table, so the Resolutions section must say what removed it and how that was measured`,
    );
  }
  // The previous revision explained a moving count by deck dependence. That explanation is now false —
  // the movement was the two rules e01s02 fixed — and a stale diagnosis left in the doc would send the
  // next reader hunting for a cause that no longer exists.
  const countedProse = section('## Counted findings');
  // Quoting the retired explanation is fine; *relying* on it is not. So the old phrase may only
  // appear in a line that marks it as the previous revision's claim.
  for (const line of countedProse.split('\n')) {
    if (/depending on the deck/i.test(line)) {
      assert.match(line, /previous revision|was entirely attributable/i, `the doc still explains the count by deck dependence: ${line.trim()}`);
    }
  }
  assert.match(section('## Resolutions'), /cream-palette/, 'the resolutions section must own the cream waiver');
  assert.ok(counted.includes('cream-palette'), 'cream-palette is detected and waived; the counted table is where the count lives');
  assert.match(advisory, /straggler/, 'the advisory section must list straggler');
  // Dead ids must not appear as a rule cell in *any* table: they read as backlog nobody will ever
  // fix. The first version checked `rowsIn(section('## Resolutions'))`, a collection that is
  // structurally always empty — that section is prose plus a JSON block, and `rowsIn` only matches
  // numbered `| N | \`rule\` |` rows — so half the assertion could not fail and a dead id restored
  // into the Resolutions or Advisory table (shape: `| \`rule\` | detail |`) was invisible. This scans
  // the raw text for the cell shape instead.
  const everyRuleRow = rowsIn(body);
  for (const dead of ['side-tab', 'small-cap-inversion']) {
    assert.ok(
      !everyRuleRow.includes(dead) && !ruleCells.includes(dead),
      `a baseline table names "${dead}" as a rule row, and this gate never reports it`,
    );
  }
  const tally = body.match(/^\| Tally \| (\d+) rows counted .*; (\d+) advisory/m);
  assert.ok(tally, 'baseline must state a "| Tally | N rows counted …; M advisory |" row');
  assert.equal(Number(tally?.[1]), counted.length, `the Tally row counts ${tally?.[1]} but the counted table has ${counted.length} rows`);
  // Internal consistency, not a measurement: the tally's advisory number must equal the examples the
  // advisory row quotes. It used to assert a hardcoded 2 with the message "the two straggler lines
  // the gate prints" while nothing ran the gate, and the same section quoted three widows.
  const quotedWidows = ((advisory.match(/"[^"]+"/g) ?? []).filter((q) => q !== '"--no-advisory"')).length;
  assert.equal(
    Number(tally?.[2]),
    quotedWidows,
    `the Tally row says ${tally?.[2]} advisory notes but the Advisory section quotes ${quotedWidows} examples`,
  );
  const citations = body.match(/src\/[A-Za-z0-9_./-]+\.(?:tsx?|css):\d+/g) ?? [];
  assert.ok(citations.length >= 3, `baseline has ${citations.length} file:line citations, expected at least 3`);
});

test('a cited line holds the string the row names, not merely a line in a real file', () => {
  // The file-and-range check alone is weak: a citation to line 8 of a 500-line file passes it while
  // pointing at nothing. This one reads the cited line (plus a three-line window, because a token is
  // often declared a line or two from where the row's description starts) and requires the value the
  // row names — `text-[10.5px]`, `#F7F5EE` — to actually be there.
  const body = fs.readFileSync(BASELINE, 'utf-8');
  const counted = body.slice(body.indexOf('## Counted findings'), body.indexOf('## Resolutions'));
  let checked = 0;
  for (const line of counted.split('\n')) {
    const m = line.match(/^\| \d+ \| `([a-z][a-z0-9-]+)` \|(.*)\|$/);
    if (!m) continue;
    // The row may name the value as CSS (`text-[10.5px]`), as a rendered colour (`rgb(247, 245, 238)`),
    // or as a hex literal. The source file only ever holds the hex, so rgb is converted before comparing.
    const text = m[2];
    const values = [...(text.match(/\b\d+(?:\.\d+)?px\b/g) ?? []), ...(text.match(/#[0-9a-fA-F]{6}/g) ?? [])];
    for (const rgb of text.matchAll(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/g)) {
      const hex = '#' + [1, 2, 3].map((i) => Number(rgb[i]).toString(16).padStart(2, '0')).join('');
      values.push(hex.toUpperCase(), hex.toLowerCase());
    }
    const cites = [...m[2].matchAll(/src\/([A-Za-z0-9_./-]+\.(?:tsx?|css)):(\d+)/g)];
    if (!values.length || !cites.length) continue;
    const targets = cites.map((cite) => {
      const rel = `src/${cite[1]}`;
      return { rel, at: Number(cite[2]) - 1, lines: fs.readFileSync(path.join(REPO, rel), 'utf-8').split('\n') };
    });
    // Each value the row names must sit on a cited line *itself*. The window below is for citations
    // that point at geometry instead of type — rows 3 and 4 cite the covering fan card, whose own line
    // carries `top-[11px]`, not the 9.5px label it occludes — but a window alone let a value-bearing
    // citation drift four lines away and still pass, which is how control 19 read green when it should
    // have bitten.
    for (const v of values) {
      assert.ok(
        targets.some((c) => (c.lines[c.at] ?? '').toLowerCase().includes(v.toLowerCase())),
        `baseline cites ${targets.map((c) => `${c.rel}:${c.at + 1}`).join(', ')} for ${v}, but no cited line holds ${v} itself`,
      );
    }
    for (const c of targets) {
      const window = c.lines.slice(Math.max(0, c.at - 3), c.at + 4).join('\n');
      assert.ok(
        values.some((v) => window.toLowerCase().includes(v.toLowerCase())),
        `baseline cites ${c.rel}:${c.at + 1} for ${values.join('/')}, but no row-named value appears there`,
      );
      checked += 1;
    }
  }
  assert.ok(checked >= 4, `only ${checked} counted rows had a value-bearing citation to verify, expected at least 4`);
});

test('every file:line the baseline cites resolves to a real file', () => {
  // Acceptance 2, part two. A baseline whose citations drift from the code is worse than none: the
  // next agent will "fix" a line that never held the defect.
  const body = fs.readFileSync(BASELINE, 'utf-8');
  const citations = [...new Set(body.match(/src\/[A-Za-z0-9_./-]+\.(?:tsx?|css):\d+/g) ?? [])];
  assert.ok(citations.length >= 3, `expected at least 3 citations, found ${citations.length}`);
  for (const cite of citations) {
    const [rel, lineStr] = cite.split(':');
    assert.ok(fs.existsSync(path.join(REPO, rel)), `baseline cites a file that does not exist: ${cite}`);
    const lines = fs.readFileSync(path.join(REPO, rel), 'utf-8').split('\n');
    const line = Number(lineStr);
    assert.ok(line >= 1 && line <= lines.length, `baseline cites ${cite}, but that file has ${lines.length} lines`);
  }
});

test('the baseline\'s counted rows cite a line that actually carries the cited size', () => {
  // Existence and line-in-range are not citation checks: this file has carried a test like that for a
  // round while the line it pointed at held something else entirely. A row that names `text-[9.5px]`
  // must cite a line containing `text-[9.5px]`, or the citation is decoration.
  const body = fs.readFileSync(BASELINE, 'utf-8');
  const rows = [...body.matchAll(/^\| \d+ \| `([a-z-]+)` \|([^|]*)\|([^|]*)\|/gm)];
  // Three rows while e01s03 owned two of them; two now that the fan's labels are decoration. The
  // point of the floor is that the table cannot be emptied to make the suite pass.
  assert.ok(rows.length >= 2, `expected at least 2 counted rows, found ${rows.length}`);
  let checked = 0;
  for (const [, rule, offending, source] of rows) {
    const cited = [...source.matchAll(/src\/[A-Za-z0-9_./-]+\.(?:tsx?|css):(\d+)/g)];
    assert.ok(cited.length >= 1, `row for ${rule} cites no src/ line`);
    const sizes = [...offending.matchAll(/(?:text-\[)?([0-9.]+px)/g)].map((m) => m[1]);
    if (!sizes.length) continue;
    // At least one citation in the row must land on a line carrying each size. A row may cite more than
    // one line — the occlusion rows name the label *and* the covering card — and requiring all of them
    // to hold the size would be wrong. Requiring none of them to would be the decoration this checks for.
    const lines = cited.map(([cite]) => {
      const [rel, lineStr] = cite.split(':');
      return fs.readFileSync(path.join(REPO, rel), 'utf-8').split('\n')[Number(lineStr) - 1] ?? '';
    });
    for (const size of sizes) {
      assert.ok(
        lines.some((l) => l.includes(`text-[${size}]`)),
        `row for ${rule} says text-[${size}] and cites ${cited.map((c) => c[0]).join(', ')}; none of those lines contains it`,
      );
      checked++;
    }
  }
  // Was 3 while e01s03's two occlusion rows cited 9.5px each. Those rows are gone because the labels
  // they cited are gone, and this floor tracks them — it exists so the surviving rows cannot drop their
  // citations, not so a fixed defect can keep the table full.
  assert.ok(checked >= 2, `expected the rows to carry at least 2 size citations, checked ${checked}`);

  // Owners must resolve, and "owned by a story" has to mean the story can actually fix it: the
  // tiny-text row spent a round credited to the fan story, which owns the fan and not this link.
  const owners = [
    ...[...body.matchAll(/specs\/epics\/e01-feed-design-completion\/([a-z0-9-]+)\.md/g)].map((m) => [
      m[1],
      path.join('specs', 'epics', 'e01-feed-design-completion', `${m[1]}.md`),
    ]),
    ...[...body.matchAll(/specs\/bugs\/([A-Za-z0-9._:-]+\.md)/g)].map((m) => [m[1], path.join('specs', 'bugs', m[1])]),
  ];
  assert.ok(owners.length >= 3, `expected counted findings to name owners, found ${owners.length}`);
  for (const [name, rel] of owners) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `${name} is cited as an owner and does not exist`);
  }
});

test('no spec path cited by DESIGN.md or the baseline is a phantom', () => {
  // The removal condition for the cream waiver named `e01s04` and a capsule file for it. Neither
  // existed. A doc that points at a story nobody scheduled is how a temporary suppression becomes
  // permanent, so the reference is checked on disk rather than trusted.
  const docs: Array<[string, string]> = [
    ['DESIGN.md', fs.readFileSync(path.join(REPO, 'DESIGN.md'), 'utf-8')],
    ['FEED_AUDIT_BASELINE.md', fs.readFileSync(BASELINE, 'utf-8')],
  ];
  for (const [name, text] of docs) {
    // The "Correction to the ledger premise" section exists to record citations that were wrong, so
    // it is allowed to name a file that does not exist. Anywhere else, a citation must resolve.
    const before = text.slice(0, text.indexOf('## Correction to the ledger premise') === -1 ? text.length : text.indexOf('## Correction to the ledger premise'));
    const refs = [...new Set(before.match(/specs\/[A-Za-z0-9_./-]+\.md/g) ?? [])];
    for (const ref of refs) {
      assert.ok(fs.existsSync(path.join(REPO, ref)), `${name} cites ${ref}, which does not exist in this repo`);
    }
    // Story ids look like e01s02 and each one must have a capsule file named e01s02-*.md somewhere
    // under specs/epics (live or archived). The cream waiver's removal condition cited a story whose
    // capsule was never written, so a reference is only trusted when the file exists.
    const epicsDir = path.join(REPO, 'specs', 'epics');
    const capsules = fs.existsSync(epicsDir)
      ? fs.readdirSync(epicsDir, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => path.join(e.parentPath ?? e.path, e.name))
      : [];
    for (const id of new Set(text.match(/\be\d{2}s\d{2}\b/g) ?? [])) {
      assert.ok(
        capsules.some((f) => path.basename(f).startsWith(`${id}-`)),
        `${name} names ${id}, which has no ${id}-*.md capsule under specs/epics/`,
      );
    }
  }
});

test('the cream waiver is scoped and reasoned, not a project-wide rule kill', () => {
  // Acceptance 4. The story allows two honest outcomes — document the palette as a deliberate choice,
  // or suppress the rule with a written reason. Documentation was measured insufficient (the finding
  // fires with the design-system context on and off), so the waiver route was taken, and it has to
  // look like a decision: narrowest scope the tool offers, a reason in the config itself, and an
  // owner that exists. `ignoreRules` silences the rule everywhere, which the tool's own guidance says
  // needs a human ask; the file-scoped form does not.
  const configPath = path.join(REPO, '.impeccable', 'config.json');
  assert.ok(fs.existsSync(configPath), '.impeccable/config.json must be tracked: an invisible rule is not a rule');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as {
    detector?: { ignoreRules?: string[]; ignoreValues?: Array<{ rule?: string; value?: string; files?: string[]; reason?: string }> };
  };
  assert.ok(
    !(config.detector?.ignoreRules ?? []).includes('cream-palette'),
    'cream-palette must not be suppressed project-wide via detector.ignoreRules',
  );
  const waiver = (config.detector?.ignoreValues ?? []).find((i) => i.rule === 'cream-palette');
  assert.ok(waiver, 'expected a cream-palette entry in detector.ignoreValues');
  // `ignores add-value cream-palette "#F7F5EE"` is refused by the tool — "cream-palette has no
  // extractable ignore value. Use add-value <rule> \"*\" --file <glob>" — so the wildcard plus the
  // file globs IS the narrowest form this rule offers. Measured: changing the wildcard to a value
  // that matches nothing makes the dev-origin scan report cream-palette again.
  assert.equal(waiver?.value, '*', 'cream-palette offers only the wildcard value form');
  assert.deepEqual(
    [...(waiver?.files ?? [])].sort(),
    ['http://127.0.0.1:3000/feed*', 'http://localhost:3000/feed*'],
    'the waiver is scoped to the audited route on the two dev origins, not the whole origin',
  );
  assert.ok((waiver?.reason ?? '').includes('2026-11-27T22-20-00Z'), 'the waiver reason must name its owner record');
  assert.ok(fs.existsSync(path.join(REPO, CREATION_OWNER)), `the owner record must exist: ${CREATION_OWNER}`);

  const design = fs.readFileSync(path.join(REPO, 'DESIGN.md'), 'utf-8');
  const baseline = fs.readFileSync(BASELINE, 'utf-8');
  assert.match(design, /contested/i, 'DESIGN.md must call the cream canvas contested, not defend it');
  assert.doesNotMatch(design, /approved resolution/i, 'nothing approved the page-world change; do not claim it');
  assert.match(baseline, /waived/i, 'the baseline must record that cream-palette is waived, not fixed');
  assert.match(baseline, /2026-11-27T22-20-00Z/, 'the baseline must point at the record that owns the waiver');
});

test('the cream waiver does not widen: the file set carrying the value is frozen', () => {
  // The waiver is scoped to the audited dev origin, which is the whole surface the gate scans, so on
  // the source side the only thing keeping the value out of new files is this ratchet: the 16 files
  // that carry it today are listed explicitly and a new one fails the suite. Closing the bug record
  // shrinks this list toward empty; a commit that grows it is spreading a surface DESIGN.md calls
  // contested. Both spellings count, because the detector reports rgb(247, 245, 238) and the source
  // writes hex — matching one and not the other is how a ratchet stops biting, and the first draft of
  // this test was caught exactly that way.
  // Three spellings, because the ratchet's job is to catch a file *adopting* the surface: the hex the
  // source writes, the rgb the detector reports, and the token reference that inherits it. Matching
  // only the literals would let `background: var(--paper)` slip in as "just reuse the token".
  // Four ways a file can end up painting the contested surface, and the first draft of this pattern
  // knew only the first two. The colour reaches a page as a literal hex, as an rgb() the detector
  // reports, through a var() reference, or as a Tailwind utility: `className="bg-paper"` compiles to
  // `background-color:var(--color-paper)` and `--color-paper` is `#F7F5EE`. That last form was proven
  // by building the app with a probe class and grepping dist/assets/*.css, not assumed — and a file
  // using it passed the ratchet, which is what made this a hole rather than a hypothetical.
  // `[a-z-]+-paper` needs the hyphen so "newspaper" and "wallpaper" stay out of it.
  const CREAM = /f7f5ee|247,\s*245,\s*238|var\(--paper\)|var\(--color-paper\)|\b[a-z-]+-paper\b/i;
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
  if (CREAM.test(fs.readFileSync(path.join(REPO, 'index.html'), 'utf-8'))) files.push('index.html');
  const CREAM_FILES = [
    'index.html',
    'src/App.tsx',
    // CardMoreMenu.tsx and SaveButton.tsx left this list in c70bb87: the restyle moved both
    // buttons onto transparent/hover grounds, so neither paints the cream surface any more.
    // Removing them narrows the waiver with the restyle; it does not widen it.
    'src/components/DisputeLabel.tsx',
    'src/components/FeedContainer.tsx',
    'src/components/LoadingSlide.tsx',
    'src/components/RetiredLandingCard.tsx',
    'src/components/RiffleLogo.tsx',
    'src/components/SavedDrawer.tsx',
    // t_2cde5434 (ADR-0015 addendum): the topic-picker overlay now paints paper
    // as the PAGE GROUND at every breakpoint (the phone's dark canvas is
    // retired) — same adoption as the rest of this list. The ratchet is
    // spelling-blind by design, so the adoption is recorded here instead.
    'src/components/TopicPicker.tsx',
    'src/components/TopicRow.tsx',
    'src/components/cards/IntroCard.tsx',
    'src/components/cards/NarrativeHookCard.tsx',
    'src/components/cards/StatementTwistCard.tsx',
    'src/components/cards/SummaryCard.tsx',
    'src/components/media/RiffleMediaViewer.tsx',
    'src/index.css',
    'src/utils/categoryGradients.ts',
    'src/utils/share.ts',
  ];
  assert.deepEqual(files.sort(), CREAM_FILES.sort(), `the set of files using the contested cream surface changed; see ${CREATION_OWNER}`);
});

test('browser discovery is delegated to the resolver the render suite and CI already use', () => {
  // The script used to search the Playwright cache itself with `find … | head -1`, which matched nine
  // executables (Crashpad handlers, GPU and WebRTC helpers) and could pick one that is not a browser.
  // scripts/lib/headless-browser.mjs is the repo's single answer, and ci.yml checks the same function.
  assert.match(GATE_SCRIPT, /scripts\/lib\/headless-browser\.mjs/, 'the gate must import the shared resolver');
  assert.match(GATE_SCRIPT, /findChrome/, 'the gate must call findChrome(), not re-implement it');
  assert.doesNotMatch(GATE_SCRIPT, /find "\$\{?HOME\}?\/Library\/Caches\/ms-playwright"/, 'no second, divergent browser search');
  // The resolver path must not be spliced into the evaluated JS. It came from BASH_SOURCE, so a
  // checkout path containing a quote was syntax — or code — inside `node -e`.
  assert.match(GATE_SCRIPT, /FEED_AUDIT_RESOLVER="\$\{ROOT\}\/scripts\/lib\/headless-browser\.mjs"/, 'the resolver path travels via the environment');
  assert.match(GATE_SCRIPT, /pathToFileURL\(process\.env\.FEED_AUDIT_RESOLVER\)/, 'the path is converted to a URL, not interpolated into source');
  assert.doesNotMatch(GATE_SCRIPT, /from '\$\{ROOT\}/, "the checkout path must not be interpolated into import statements");
});

test('the gate attaches to one page and hands the CLI no positional targets', () => {
  // Measured twice, both times as a harness failure that looked like a verdict:
  //   with two tabs open -> "Error: 2 pages on 127.0.0.1:9333 match localhost"
  //   with a viewport flag -> "Error: --cdp scans the page of a running app and takes no file or URL targets"
  // In --cdp mode the only accepted arguments are the port and the --target substring.
  assert.match(GATE_SCRIPT, /detect --cdp "\$PORT" --target "\$TARGET_HOST"/);
  assert.doesNotMatch(GATE_SCRIPT, /detect[^\n]*--viewport/, 'the viewport is the browser window, not a CLI flag');
  assert.match(GATE_SCRIPT, /BASE_URL="\$\{FEED_AUDIT_URL:-http:\/\/localhost:3000\/feed\}"/, 'one audited surface, the feed');
});

test('the mobile viewport is set where it actually takes effect', () => {
  // 390x844 is the width the feed is designed for. In --cdp mode the detector reads the page Chrome
  // already opened, so the size comes from the launched window, not from a flag on the scan.
  assert.match(GATE_SCRIPT, /VIEWPORT_W="\$\{FEED_AUDIT_WIDTH:-390\}"/);
  assert.match(GATE_SCRIPT, /VIEWPORT_H="\$\{FEED_AUDIT_HEIGHT:-844\}"/);
  assert.match(GATE_SCRIPT, /--window-size="\$\{VIEWPORT_W\},\$\{VIEWPORT_H\}"/);
});

// The mutation battery (scripts/feed-audit-mutation-battery.py) is not part of `npm test`: it edits
// tracked files to prove the controls bite, and node --test runs files in parallel, so a battery run
// alongside the suite would corrupt the very sources the suite is reading. It is a deliberate,
// single-process command — `npm run feed:audit:battery`.
//
// What the suite *can* pin is that the battery has not quietly rotted. The first harness lived in
// /tmp, restored from a /tmp snapshot, and its controls file was deleted; the release record went on
// citing "32 controls, all biting" from a run nobody could repeat. These checks make that state
// impossible to reach again without a red test.
test('the mutation battery is in the tree and its controls are live', () => {
  const battery = path.join(REPO, 'scripts', 'feed-audit-mutation-battery.py');
  const controlsFile = path.join(REPO, 'tests', 'fixtures', 'feedAuditGate.controls.json');
  assert.ok(fs.existsSync(battery), 'the battery harness must be tracked, not a scratch file');
  const controls = JSON.parse(fs.readFileSync(controlsFile, 'utf-8')) as Array<{
    id: number;
    desc: string;
    file: string;
    old: string;
    new: string;
    pattern: string;
    test_file?: string;
  }>;
  assert.ok(controls.length >= 20, `the battery needs a real control set, found ${controls.length}`);

  // Test names are collected per file, because controls now aim at more than one suite. Reading only
  // the gate's file would let a control whose pattern names a legibility test pass this check and
  // then match nothing at run time — or vice versa.
  const namesByFile = new Map<string, string[]>();
  const testNamesIn = (rel: string) => {
    if (!namesByFile.has(rel)) {
      const abs = path.join(REPO, rel);
      if (!fs.existsSync(abs)) throw new Error(`control suite missing: ${rel}`);
      // `^\s*` because a suite may nest its tests in `describe`: the column-0 anchor made every nested
      // test invisible to this shape check, so a control pointing at a nested name was reported as
      // naming no test at all. The harness was wrong, not the control — postDeploySmoke.test.ts is the
      // suite that found it.
      namesByFile.set(
        rel,
        [...fs.readFileSync(abs, 'utf-8').matchAll(/^\s*test\('([^']+)'/gm)].map((m) => m[1]),
      );
    }
    return namesByFile.get(rel) as string[];
  };
  const ids = new Set<number>();
  for (const c of controls) {
    assert.ok(!ids.has(c.id), `duplicate control id ${c.id}`);
    ids.add(c.id);
    const target = path.join(REPO, c.file);
    assert.ok(fs.existsSync(target), `control ${c.id} points at a missing file: ${c.file}`);
    // A control whose `old` string is gone is a NO-OP: it reports a verdict about source it never
    // changed. This is the stale-control case, and it must fail here rather than in a nightly run.
    assert.ok(
      fs.readFileSync(target, 'utf-8').includes(c.old),
      `control ${c.id} (${c.desc}) no longer matches ${c.file}; it would mutate nothing`,
    );
    assert.notEqual(c.old, c.new, `control ${c.id} mutates nothing`);
    // A pattern that matches no test name means the control measures nothing at all.
    const suite = c.test_file ?? 'tests/feedAuditGate.test.ts';
    assert.ok(fs.existsSync(path.join(REPO, suite)), `control ${c.id} runs a suite that does not exist: ${suite}`);
    const matcher = new RegExp(c.pattern);
    assert.ok(
      testNamesIn(suite).some((name) => matcher.test(name)),
      `control ${c.id} (${c.desc}) names no test in ${suite}: ${c.pattern}`,
    );
  }
});
