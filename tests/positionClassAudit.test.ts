import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Position-class conflict audit.
 *
 * A single className may carry exactly ONE position utility. When two appear
 * (`absolute` + `relative`), the compiled CSS order decides the winner, not
 * the author: on 2026-12-07 the "Tap to unmute" pill in RiffleMediaViewer
 * carried both, resolved to `relative`, became an in-flow flex item of the
 * media pane, and squeezed/shifted the video out of its container
 * (measured: video offsetLeft -43px at 1280x800, scrollWidth 963 vs
 * clientWidth 642). specs/bugs/BUG-2026-12-08T*__the-tap-to-unmute-pill-won-
 * its-position-class-conflict-and-starved-the-video.md
 *
 * `${...}` interpolations are stripped (with nested-brace tracking) before
 * tokenizing, so a conditional like `absolute ${x ? 'top-5' : 'top-3'}` is
 * judged on its literal text only — branches that swap position utilities
 * inside an interpolation are legitimate and must not be flagged.
 */
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const POSITION_UTILITIES = new Set(['static', 'relative', 'absolute', 'fixed', 'sticky']);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Remove `${...}` interpolations, tracking nested braces so `calc(...)`-style bodies survive. */
function stripInterpolations(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('${', i)) {
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s[i] === '{') depth += 1;
        else if (s[i] === '}') depth -= 1;
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += s[i];
    i += 1;
  }
  return out;
}

test('no className in src/ mixes two position utilities', () => {
  const offenders: string[] = [];
  for (const file of walk(SRC_DIR)) {
    const text = fs.readFileSync(file, 'utf-8');
    // className="..." / className={`...`} — match the attribute's string contents only.
    const re = /className=\{?[`"]([^`"]*)[`"]?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const literal = stripInterpolations(m[1]);
      const found = new Set(
        literal
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => POSITION_UTILITIES.has(t)),
      );
      if (found.size >= 2) {
        offenders.push(
          `${path.relative(SRC_DIR, file)}: [${[...found].join(' + ')}] in "${literal.trim().slice(0, 80)}"`,
        );
      }
    }
  }
  assert.deepEqual(offenders, []);
});