// story: e05s02
//
// Moving the feed the way a reader does, before anything is graded.
//
// The audit used to press ArrowRight and take whatever the page gave. That was wrong twice over: the
// summary slide — which holds the surface ADR-0001 promises to grade — mounts lazily, so on a page that
// never moved it never existed; and at phone width ArrowRight is not how the feed advances at all. The
// drive phase exists so the gate cannot report "clean" about the half of the feed it never reached.
//
// Two properties of the app shape this file:
//
//   - The deck *virtualises*. TopicRow mounts one slide either side of the active index, so `scrollWidth`
//     is three slides wide no matter how far the reader is in. The only honest stop signal is the app
//     refusing to move, because its own handler clamps at the last card — hence "two stalls in a row",
//     never a slide count.
//   - The phone layout is not the desktop layout turned narrow. TopicRow renders a vertical snap column
//     there, so ArrowDown steps the cards. A gate that presses one key and stops when its target happens
//     to be visible grades one screen of a ten-screen feed.
//
// Keys are dispatched through CDP `Input.dispatchKeyEvent`, so the page receives trusted input and its own
// keydown handler runs exactly as it does for a reader. A synthetic `new KeyboardEvent(...)` was the
// tempting shortcut and is deliberately not used: the drive phase must fail loudly when it stops matching
// how the app is really operated, and a fabricated event would keep "working" against a handler that had
// moved on.
//
// Everything it does is reported, including the failures — `drove`, `axis`, `presses`, `stoppedBecause`,
// `reason` — because "the deck did not move" is a fact the run has to print rather than swallow.
import { COLUMN_PROBE, DECK_PROBE, FOCUS_AXIS, REVEAL } from "./a11y-page-programs.mjs";

const pressKey = async (cdp, key, keyCode) => {
  const base = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  // keyDown + char + keyUp, the three events Chrome emits for one press of a non-character key. The
  // `char` record carries no `text` field on purpose: filling it in for ArrowRight would type the literal
  // string "ArrowRight" into whatever the reader happens to have focused.
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, base));
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "char" }, base));
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, base));
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A scan taken while the deck is still gliding measures the wrong page: the neighbour slide slides into the
// box the contrast oracle is about to sample, its two shots straddle the motion, and media grey gets
// reported as a text background. So ask for two identical reads of every scroll position before scanning.
const AT_REST_PROGRAM = "(() => {" +
  " const doc = document.scrollingElement || document.documentElement;" +
  " const parts = [Math.round(window.scrollX || 0), Math.round(window.scrollY || 0)," +
  "   doc ? Math.round(doc.scrollLeft) + ',' + Math.round(doc.scrollTop) : '-'];" +
  " for (const e of document.querySelectorAll('*')) {" +
  "   const ov = getComputedStyle(e).overflowX + ' ' + getComputedStyle(e).overflowY;" +
  "   if (!/(auto|scroll)/.test(ov)) continue;" +
  "   if (e.scrollWidth <= e.clientWidth + 4 && e.scrollHeight <= e.clientHeight + 4) continue;" +
  "   parts.push(Math.round(e.scrollLeft) + ',' + Math.round(e.scrollTop));" +
  " }" +
  " return parts.join('|');" +
  "})";

export const atRest = async (mod, cdp, { samples = 10, intervalMs = 100 } = {}) => {
  let previous = null;
  for (let i = 0; i < samples; i += 1) {
    // The program is an arrow expression, like every other page program here: it has to be called.
    const now = await mod.evaluate(cdp, AT_REST_PROGRAM + '()').catch(() => null);
    if (now === null) return false;
    // Two identical reads of every scroll position is the test. Running animations are deliberately not
    // part of it: a media card shimmers forever, and the oracle settles animations itself.
    if (previous !== null && now === previous) return true;
    previous = now;
    await sleep(intervalMs);
  }
  return false;
};

// Opt-in (`A11Y_AUDIT_TRACE=1`) because the trace is how a red drive gets diagnosed without re-running it
// under a debugger: which axis stalled at which offset, on a page whose scroll height changes as it mounts.
const report = (message) => {
  if (process.env.A11Y_AUDIT_TRACE) process.stderr.write("a11y trace: " + message + "\n");
};

// Put the page back where a reader meets it, on *both* scroll shapes. The old reset touched only
// `document.scrollingElement`, which is the wrong node whenever the feed scrolls inside a styled container —
// the shape a fixture has, and the shape any `overflow-y: auto` column has. Scrolling one node and resetting
// the other left the surface parked at the end of the traversal, so the next pass measured ink and controls
// that were off-screen: the hit-area pass reported `0 box(es) measured — 2 off-viewport` over a page whose
// controls were plainly on it, which is the same class of lie as grading invisible text.
export const RESET_SCROLL = `(() => {
  const isScrollable = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    const oy = cs.overflowY, ox = cs.overflowX;
    const scrollY = el.scrollHeight - el.clientHeight, scrollX = el.scrollWidth - el.clientWidth;
    const canY = (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && scrollY > 1;
    const canX = (ox === 'auto' || ox === 'scroll' || ox === 'overlay') && scrollX > 1;
    return canY || canX;
  };
  const scrolling = document.scrollingElement || document.documentElement;
  if (scrolling) { scrolling.scrollTop = 0; scrolling.scrollLeft = 0; }
  window.scrollTo(0, 0);
  const cands = document.querySelectorAll('main, section, div, ul');
  for (const el of cands) {
    if (el === scrolling || !isScrollable(el)) continue;
    el.scrollTop = 0; el.scrollLeft = 0;
    return 1;
  }
  return 1;
})()`;

// Best-effort by design: a surface that cannot be revealed is reported as such by the caller, which is a
// fact about the run, not a reason to abandon it.
const revealIntoView = async (mod, cdp, selector) =>
  await mod.evaluate(cdp, `${REVEAL}(${JSON.stringify(selector)})`).catch(() => 'error');

// The feed opens on the intro row, whose key handler swallows ArrowRight until the reader leaves it — so
// a drive phase that pressed straight into it reported "the deck did not move", against a deck that moves
// perfectly well. The affordance is matched on its visible text rather than a class: IntroCard renders a
// plain <button> with no stable hook, and a guessed `.start-exploring-btn` matched nothing at all. Text
// is what the reader is actually given, and the pattern is operator-configurable so a copy change is a
// one-line flag rather than a code edit.
// Exported for the passes that reset scroll outside driveFeed: a scroll back to the head
// re-activates the intro slide, which re-triggers the onboarding overlay, so a population read
// taken after a reset grades the overlay instead of the feed unless it is dismissed again.
export const dismissOnboarding = async (mod, cdp) => {
  const pattern = JSON.stringify(process.env.A11Y_AUDIT_DISMISS_TEXT || "start scrolling");
  const clicked = await mod.evaluate(
    cdp,
    "(() => { const want = " + pattern + ".toLowerCase();" +
    "const b = [].slice.call(document.querySelectorAll('button')).find((x) => (x.textContent || '').toLowerCase().includes(want));" +
    "if (!b) return false; b.click(); return true; })()",
  );
  // Leaving the intro row scrolls the feed to topic zero, and that scroll is animated; pressing keys
  // through the transition lands on the row the app has already stopped considering active.
  if (clicked === true) await sleep(Number(process.env.A11Y_AUDIT_DISMISS_SETTLE_MS || 1500));
  return clicked === true;
};

// Drive the app the way a reader moves through it, on every axis the page actually offers.
//
// Two things make this more than "press right until the scrollbar ends". The deck virtualises — TopicRow
// mounts one slide either side of the active index — so `scrollWidth` is three slides wide no matter how far
// in the reader is: the only honest stop signal is the app refusing to move, because its own handler clamps
// at the last card. And the phone layout is not the desktop layout turned narrow: TopicRow renders a vertical
// snap column there, so ArrowDown is what steps the cards. A gate that presses one key and stops when its
// target happens to be visible grades one screen of a ten-screen feed and reports the rest as clean.
const driveAxis = async (mod, cdp, axis, targetSpecs, onProgress) => {
  const maxPresses = Number(process.env.A11Y_AUDIT_MAX_PRESSES || 40);
  // Start from where a reader starts. The landing scan runs axe first, and axe scrolls the document to reach
  // what it grades; driving from wherever it left the page meant a run that reported "the column did not
  // move" at the bottom of a feed with forty topics still above it.
  await mod.evaluate(cdp, RESET_SCROLL).catch(() => 0);
  // The reset scrolls back to the intro row, which re-triggers the onboarding overlay. driveFeed's
  // dismissal ran before this reset, so without re-dismissing here the first presses land on the
  // overlay, the deck never moves, and the axis reads "stopped advancing" against a deck that is fine.
  await dismissOnboarding(mod, cdp);
  const focused = await mod.evaluate(cdp, `${FOCUS_AXIS}(${JSON.stringify(axis)})`).catch(() => false);
  await sleep(200);
  const settleMs = Number(process.env.A11Y_AUDIT_SETTLE_MS || 260);
  // The scroller smooth-scrolls: a fixed settle reads the offset mid-animation, so every press looks
  // like a partial move, the stall signal never fires, and the drive burns its press budget stacking
  // re-targeted animations (measured: 23 presses for one 844px column step, ~48s in gradePage, vs
  // 3 presses when each press was allowed to come to rest). Wait for two identical offsets instead —
  // the same at-rest rule the contrast snapshots use — with the fixed settle as the floor, not the cap.
  const settleTimeoutMs = Number(process.env.A11Y_AUDIT_SETTLE_TIMEOUT_MS || 5000);
  const waitForSettle = async () => {
    await sleep(settleMs);
    let previous = offsetOf(await read());
    for (let i = 0; i < Math.floor(settleTimeoutMs / 100); i += 1) {
      await sleep(100);
      const now = offsetOf(await read());
      if (now === previous) return;
      previous = now;
    }
  };
  const probe = axis === "deck" ? DECK_PROBE : COLUMN_PROBE + "()";
  const key = axis === "deck" ? ["ArrowRight", 39] : ["ArrowDown", 40];
  const read = () => mod.evaluate(cdp, probe).catch(() => null);
  const offsetOf = (t) => (t ? (axis === "deck" ? t.scrollLeft : t.scrollTop) : 0);

  const first = await read();
  if (!first || first.max <= 0) return { axis, drove: false, presses: 0, stoppedBecause: "no travel" };
  if (focused !== true) {
    return { axis, drove: false, presses: 0, stoppedBecause: "its scroller would not take focus" };
  }
  let last = offsetOf(first);
  // The deck virtualises: mounting a fresh slide can hand the scroll back to offset 0 mid-traversal, so the
  // distance *travelled* is the peak offset, not where the last press happened to leave it. A run that
  // graded six screens and came back to the start is a driven run.
  let peak = last;
  let presses = 0;
  let stalled = 0;
  let allProbed = false;
  let stoppedBecause = "the press budget ran out";
  // The press budget is a soft cap, not the stop signal for a traversal that still owes the run a
  // required surface: a column that resets to 0 on every remount burns presses without ever stalling,
  // and exhausting the budget there left surfaces ungraded while the report claimed a driven run.
  // Keep pressing past the budget until the caller reports every target probed, two verified stalls
  // fire, or the hard cap makes an endless loop impossible.
  const hardCap = Math.max(maxPresses * 4, 160);
  while (presses < hardCap && (presses < maxPresses || !allProbed)) {
    // No reveal here. Scrolling a named surface into view before every press pinned the phone column at its
    // bottom on the very first iteration, so the drive read "the column stopped advancing" against a feed
    // with forty topics above it. The traversal itself mounts the lazy cards; named surfaces get their scroll
    // into view once the axis has been exhausted, in the landing pass below.
    // The overlay can re-trigger mid-traversal (a virtualised remount can land on the intro row);
    // dismiss before every press so a swallowed key is never read as the app refusing to move. This is
    // one evaluate when the overlay is absent and a click plus settle only when it is present.
    await dismissOnboarding(mod, cdp);
    await pressKey(cdp, key[0], key[1]);
    presses += 1;
    await waitForSettle();
    let now = await read();
    if (!now) { stoppedBecause = axis + " left the DOM"; break; }
    // A press that did not move the scroller may have been swallowed by an overlay that re-triggered
    // during the settle. Re-dismiss and re-verify once before counting it as a stall: the drive should
    // only stop on a press that provably reached the app and was refused.
    if (offsetOf(now) === last && await dismissOnboarding(mod, cdp)) {
      await waitForSettle();
      const again = await read();
      if (again) now = again;
    }
    // The carousel smooth-scrolls, so a read taken straight after a key can still see the old offset. One
    // non-move is a race; two in a row is the app saying there is nothing further to go to. A decrease is
    // movement, not a stall: mounting a fresh slide can hand the scroll back to offset 0 mid-traversal.
    if (offsetOf(now) === last) {
      stalled += 1;
      if (stalled >= 2) { stoppedBecause = "the " + axis + " stopped advancing"; break; }
    } else {
      stalled = 0;
    }
    last = offsetOf(now);
    peak = Math.max(peak, last);
    // A named surface can be mounted only for the couple of slides around the active index, so the state
    // worth grading may exist for two presses out of sixty. The callback is the caller's chance to snapshot
    // while the surface is still there. It does not end the traversal: stopping where the last named surface
    // happened to appear would leave every lazy card after it ungraded and still report a driven run.
    if (onProgress) allProbed = await onProgress().catch(() => false);
    if (process.env.A11Y_AUDIT_TRACE) {
      report("press " + presses + " " + axis + " offset=" + offsetOf(now) + "/" + now.max);
    }
  }
  return { axis, drove: peak > offsetOf(first), presses, stoppedBecause };
};

// The axes a page offers, in the order the reader meets them: the deck sideways, the feed column
// downward. Each is driven to exhaustion rather than until a target appears, because the drive exists for
// coverage — one named surface becoming visible says nothing about the cards the reader still has to pass.
export const driveFeed = async (mod, cdp, targetSpecs, onProgress, resolveTargets) => {
  const settleMs = Number(process.env.A11Y_AUDIT_SETTLE_MS || 260);
  const deck = await mod.evaluate(cdp, DECK_PROBE).catch(() => null);
  const column = await mod.evaluate(cdp, COLUMN_PROBE + "()").catch(() => null);
  const dismissed = await dismissOnboarding(mod, cdp);
  const axes = [];
  if (deck && deck.max > 0) axes.push("deck");
  if (column && column.max > 0) axes.push("column");
  if (!axes.length) {
    return {
      drove: false, axis: deck || column ? "deck" : "none", presses: 0, dismissedOnboarding: dismissed,
      reason: !deck && !column
        ? "no swipe deck or scrollable column on the page"
        : "neither the deck nor the column reported travel",
    };
  }

  const runs = [];
  let snapshots = 0;
  const progress = onProgress ? async () => {
    const probed = await onProgress().catch(() => false);
    if (probed) snapshots += 1;
    return probed;
  } : null;
  for (const axis of axes) runs.push(await driveAxis(mod, cdp, axis, targetSpecs, progress));

  // Landing pass: the traversal leaves the page at its last card, so give every named surface one more
  // scroll into view and let the caller grade it where it lives. Copy-addressed targets are resolved here,
  // because the selector they stand for only exists once the node has been found and tagged.
  const resolved = resolveTargets ? await resolveTargets().catch(() => targetSpecs) : targetSpecs;
  for (const { selector } of resolved) {
    if (selector) await revealIntoView(mod, cdp, selector);
  }
  await sleep(settleMs);

  const drove = runs.some((r) => r.drove);
  const moved = runs.filter((r) => r.drove);
  return {
    drove,
    axis: moved.length ? moved.map((r) => r.axis).join("+") : axes[0],
    axes,
    presses: runs.reduce((n, r) => n + r.presses, 0),
    stoppedBecause: runs.map((r) => r.axis + ": " + r.stoppedBecause).join(", "),
    snapshots,
    dismissedOnboarding: dismissed,
    // The per-axis stop reasons are the diagnosis: "the column did not move" is true both when the app
    // ignores the key and when the gate never put the key where the column could hear it.
    reason: drove ? "" : "the " + axes.join(" and the ") +
      " did not move for the reader's keys (" + runs.map((r) => r.axis + ": " + r.stoppedBecause).join(", ") + ")",
  };
};
