import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * No-pill audit (docs/feed-improvements.md, Definition of Done): the
 * feed-improvements work must not introduce pill/badge UI. This grep-style
 * test scans every source file for className usage containing "pill" or
 * "badge" and fails if any appears.
 */
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(tsx?|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('no className in src/ uses pill or badge styling', () => {
  const offenders: string[] = [];
  for (const file of walk(SRC_DIR)) {
    const text = fs.readFileSync(file, 'utf-8');
    // className="..." / className={`...`} — match the attribute's string
    // contents only (not comments or identifiers).
    const re = /className=\{?[`"]([^`"]*)[`"]?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (/pill|badge/i.test(m[1])) {
        offenders.push(`${path.relative(SRC_DIR, file)}: ${m[1].trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
