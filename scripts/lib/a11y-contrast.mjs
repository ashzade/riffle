// story: e05s02
//
// The node-world half of the contrast oracle: the choreography around scripts/lib/a11y-contrast-page.js.
//
// A screenshot is a Chrome DevTools Protocol call, and the pixel arithmetic has to happen inside the page
// where a canvas can decode one, so neither half can do the job alone. This module owns the sequence:
//
//   show → frame → screenshot → hide → frame → screenshot → restore → grade
//
// The frame waits are not ceremony: captureScreenshot grabs the last *committed* surface, and a mutation
// the shot exists to describe (settle()'s freeze, hide()'s colour swap) is main-thread state until the
// compositor commits a frame for it. Under load that commit lags and the shot describes the pre-mutation
// frame — BUG-2026-12-05T07-21-23Z measured a fade at ~98% opacity that way.
//
// A frame wait, though, promises a frame was *produced*, not that the screenshot carries the one after the
// mutation — BUG-2026-12-07T21-05-47Z caught stale surfaces through exactly that gap. So every shot is now
// *verified* against the mutation it is meant to show: the ink shot must contain settled declared ink,
// the ground shot must show the ink gone. A shot that fails verification is re-captured a bounded number
// of times; a surface that still will not commit fails the run loudly rather than being graded.
//
// The two captures bracket exactly one DOM mutation, so the second image is the first with the glyph
// pixels removed and nothing else changed. That pairing *is* the measurement: whatever painted behind the
// text — a gradient stop, a background image, a translucent layer three ancestors up — is the ground the
// reader actually sees, and no colour model has to guess at it.
//
// restore() runs in a finally block. Leaving `color: transparent` on the page would corrupt every later
// scan of the same viewport, including the axe pass this oracle exists to complete.
//
// Results are one of three shapes, and the caller must not collapse them:
//   { ratio, floor, ink, ground, inkPixels }  measured
//   { absent: true }                          the node unmounted between scans — not the page's fault
//   { unresolved: true, reason }              the node is there and still could not be measured
// The third is a failed run. That distinction is the whole point: a gate that treats "could not tell"
// as "nothing to criticise" is the gate this file was written to replace.

const call = (mod, cdp, method, arg) =>
  mod.evaluate(cdp, `window.__A11Y_ORACLE__.${method}(${JSON.stringify(arg)})`, 60_000);

// Two rAFs: the first fires before the next frame's paint, the second after one full frame has been
// committed — so whatever the mutation just settled into is on the surface the shot will capture. A page
// that never paints fails loudly through the evaluate ceiling and the unresolved shape, never silently.
const frame = (mod, cdp) =>
  mod.evaluate(cdp, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))', 10_000);

const capture = async (mod, cdp) => {
  await frame(mod, cdp);
  return (await cdp.send('Page.captureScreenshot', { format: 'png' })).data;
};

// Bounded re-captures per shot. The page freezes animation on the timeline (pause()/finish()), so a
// settled surface paints the same pixels on every frame; a handful of
// rAF commits is generous for the compositor to catch up. If the surface has not committed after that
// many, it will not — and a loud failure beats grading a stale one.
const CAPTURE_ATTEMPTS = 5;

// Capture until the page-side verifier accepts the shot. Returns `{ shot, reason }`: shot is null only
// when CAPTURE_ATTEMPTS shots were all rejected — the caller must turn that into a failed node, not a
// measured one.
const captureVerified = async (mod, cdp, method, arg) => {
  let reason = 'the oracle returned no verification verdict';
  for (let attempt = 0; attempt < CAPTURE_ATTEMPTS; attempt++) {
    // Re-reveal before each attempt so a smooth scroll still in flight from show()/hide() lands and
    // the recorded box matches the frame being captured (see reveal() in the oracle).
    await call(mod, cdp, 'reveal', arg.target).catch(() => false);
    const shot = await capture(mod, cdp);
    const verdict = await call(mod, cdp, method, { ...arg, shot });
    if (verdict && verdict.ok) return { shot, reason: null };
    if (verdict && verdict.reason) reason = verdict.reason;
  }
  return { shot: null, reason };
};

const fail = (node, reason) => ({ ...node, absent: false, unresolved: true, reason });

/**
 * Grade every contrast node axe could not resolve.
 *
 * `nodes` are axe's incomplete `color-contrast` entries reduced to `{ target, floor, reason }` by the page
 * script. One node at a time: the pair of screenshots has to straddle a single mutation, so batching
 * would make it impossible to say which ground belongs to which ink.
 */
export const measureUnresolvedContrast = async (mod, cdp, nodes) => {
  const results = [];
  for (const node of nodes) {
    if (!node.target) {
      results.push(fail(node, 'axe reported no selector for the node'));
      continue;
    }

    let rect = null;
    try {
      if (!(await call(mod, cdp, 'present', node.target))) {
        results.push({ ...node, absent: true, unresolved: false, reason: 'no longer in the DOM' });
        continue;
      }
      rect = await call(mod, cdp, 'show', node.target);
    } catch (err) {
      results.push(fail(node, `could not locate the node: ${err.message || err}`));
      continue;
    }
    if (rect && rect.covered) {
      // An overlay is photographing this box, not the ink. The drive dismisses overlays and later
      // scans grade the node for real; failing here would accuse the page for the gate's own timing.
      results.push({ ...node, absent: true, unresolved: false, reason: 'covered by an overlay at this scan' });
      continue;
    }
    if (rect && rect.offscreen) {
      // Refused rather than guessed: outside the captured viewport there are no pixels to compare, and a
      // ratio invented here would be indistinguishable from a real one in the report.
      results.push(fail(node, 'the node is outside the captured viewport and cannot be sampled'));
      continue;
    }
    if (!rect || rect.w < 1 || rect.h < 1) {
      results.push(fail(node, 'the node has no box on screen to grade'));
      continue;
    }

    let ink = null;
    let ground = null;
    try {
      const inkShot = await captureVerified(mod, cdp, 'inkCommitted', { target: node.target });
      if (!inkShot.shot) {
        results.push(fail(node, `the ink shot never showed the settled ink after ${CAPTURE_ATTEMPTS} captures — ${inkShot.reason}`));
        continue;
      }
      ink = inkShot.shot;
      if (!(await call(mod, cdp, 'hide', node.target))) {
        results.push(fail(node, 'the node disappeared before its ground could be captured'));
        continue;
      }
      const groundShot = await captureVerified(mod, cdp, 'groundCommitted', { target: node.target, ink });
      if (!groundShot.shot) {
        results.push(fail(node, `the ground shot never showed the ink removed after ${CAPTURE_ATTEMPTS} captures — ${groundShot.reason}`));
        continue;
      }
      ground = groundShot.shot;
    } catch (err) {
      results.push(fail(node, `screenshot failed: ${err.message || err}`));
      continue;
    } finally {
      // Best effort, and never allowed to mask the measurement it is cleaning up after.
      await call(mod, cdp, 'restore', node.target).catch(() => {});
    }

    let graded = null;
    try {
      graded = await call(mod, cdp, 'grade', { ink, ground, rect, target: node.target });
    } catch (err) {
      results.push(fail(node, `pixel comparison failed: ${err.message || err}`));
      continue;
    }
    if (!graded || graded.reason) {
      results.push(fail(node, (graded && graded.reason) || 'the oracle returned nothing'));
      continue;
    }
    results.push({ ...node, ...graded, absent: false, unresolved: false });
  }
  return results;
};

/**
 * Grade a surface the operator named outright, whether or not axe had anything to say about it.
 *
 * This exists because axe's silence takes several shapes and only one of them is loud. A gradient ground
 * arrives as `incomplete`, which is an audible "I could not tell you". Text outside the viewport arrives as
 * nothing at all — on the live feed the flagship summary hint sat at x=1376 in a 1280-wide window and
 * appeared in violations, incomplete, and passes none — and a gate that grades only what axe hands it will
 * report a clean run for the one surface its own story promises to protect.
 *
 * The floor comes from the node's own type metrics rather than a number invented here, so a named heading is
 * judged by WCAG's large-text rule and a named 11px hint is judged at 4.5:1.
 */
export const measureTarget = async (mod, cdp, selector) => {
  const node = { target: String(selector) };
  const metrics = await call(mod, cdp, 'floorFor', node.target).catch(() => null);
  if (!metrics || typeof metrics.floor !== "number") {
    return { ...node, absent: true, unresolved: false, reason: "named surface is no longer on the page" };
  }
  const [row] = await measureUnresolvedContrast(mod, cdp, [{ ...node, floor: metrics.floor }]);
  return { ...row, source: "named-target", fontSizePx: metrics.fontSizePx, fontWeight: metrics.fontWeight };
};
