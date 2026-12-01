// story: e05s02
//
// The node-world half of the contrast oracle: the choreography around scripts/lib/a11y-contrast-page.js.
//
// A screenshot is a Chrome DevTools Protocol call, and the pixel arithmetic has to happen inside the page
// where a canvas can decode one, so neither half can do the job alone. This module owns the sequence:
//
//   show → screenshot → hide → screenshot → restore → grade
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

const capture = async (cdp) => (await cdp.send('Page.captureScreenshot', { format: 'png' })).data;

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
    if (!rect || rect.w < 1 || rect.h < 1) {
      results.push(fail(node, 'the node has no box on screen to grade'));
      continue;
    }

    let ink = null;
    let ground = null;
    try {
      ink = await capture(cdp);
      if (!(await call(mod, cdp, 'hide', node.target))) {
        results.push(fail(node, 'the node disappeared before its ground could be captured'));
        continue;
      }
      ground = await capture(cdp);
    } catch (err) {
      results.push(fail(node, `screenshot failed: ${err.message || err}`));
      continue;
    } finally {
      // Best effort, and never allowed to mask the measurement it is cleaning up after.
      await call(mod, cdp, 'restore', node.target).catch(() => {});
    }

    let graded = null;
    try {
      graded = await call(mod, cdp, 'grade', { ink, ground, rect });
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
