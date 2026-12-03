// BUG-2026-12-03T01-25-43Z — a harness that launches a browser and then dies without reaping it.
//
// Spawning this file and SIGKILLing the node process is the controlled reproduction: the browser was
// started `detached: true`, so it sits in its own process group and outlives the harness that made it.
// It keeps answering on the CDP port, which every later run must refuse to grade.
//
// Usage: node tests/fixtures/orphan-browser-harness.mjs <port>
// Prints one JSON line — { chromePid, profile } — so the parent can target the survivor.
import { launchHeadlessChrome } from '../../scripts/lib/headless-browser.mjs';

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) {
  console.error('orphan-browser-harness: usage: node orphan-browser-harness.mjs <cdp-port>');
  process.exit(2);
}

const handle = launchHeadlessChrome(port, { width: 390, height: 844 });

// The pid and the profile directory are the two facts the parent needs: the pid to prove the browser
// survived, the directory to prove the reclaim removed the claim. `detached: true` makes the browser's
// own pid the leader of a new process group, which is what `killChrome` signals as `-pid`.
process.stdout.write(`${JSON.stringify({ chromePid: handle.child.pid, profile: handle.profile })}\n`);

// Hold the process open. Nothing here reaps: the point is that the browser outlives us when we are
// killed by a signal the library's handlers do not cover.
setInterval(() => {}, 1000);
