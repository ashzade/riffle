// story: e09s02
//
// The page-world half of the motion pass — the instrument that answers what e09s01 cannot answer about
// itself: does the *rendered* page actually stop moving under `prefers-reduced-motion: reduce`?
//
// e09s01 put every reader-path animation behind one seam: the `riffle-motion` convention class, the
// `prefersReducedMotion()` hook, and the reduce block in index.css that zeroes animation and transition
// for that class. A seam is a claim about source. This probe grades the claim against the browser: per
// element, the computed `animation-name` and `transition-property` *under emulated reduce*.
//
// The contract, and the reason it is shaped this way:
//
//   - `inspected` counts every element whose computed animation-name is not `none` or whose
//     transition-property is not `none`. A surface the probe never saw cannot be clean, so the caller
//     grades the count: zero inspected surfaces is a harness failure, never a pass.
//   - `animating` counts the subset whose computed animation-name is not `none` — a keyframe animation
//     actually applied under reduce. CSS animations start on their own, so an animation-name that
//     survives the reduce block *is* motion the reader cannot ask for. A declared transition-property
//     only animates on a state change, and telling "declared" from "running" needs frames; the epic's
//     sequencing note puts frame sampling out of scope, so hover transitions are inspected, counted,
//     and never called animating.
//   - No frame callbacks, no frame sampling, ever — the story's verify greps for the absence of the
//     frame-scheduling API. Computed styles are read once, in one pass, and returned as data.
//   - Labels follow the hit-area probe's `label()` convention, so a motion finding names the same
//     surface the hit-area rule would name.
((() => {
  const label = (el) =>
    (el.getAttribute('aria-label') || '').trim() ||
    (el.getAttribute('title') || '').trim() ||
    (el.getAttribute('alt') || '').trim() ||
    ((el.innerText || el.value || '').trim().slice(0, 40)) ||
    el.tagName.toLowerCase();

  window.__A11Y_MOTION__ = {
    measure() {
      const rows = [];
      if (document.body) {
        for (const el of document.body.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          const animationName = (cs.animationName || '').trim();
          const transitionProperty = (cs.transitionProperty || '').trim();
          const animated = animationName !== '' && animationName !== 'none';
          const transitions = transitionProperty !== '' && transitionProperty !== 'none';
          if (!animated && !transitions) continue;
          rows.push({
            tag: el.tagName.toLowerCase(),
            label: label(el),
            animationName: animated ? animationName : 'none',
            transitionProperty: transitionProperty || 'none',
            animating: animated,
          });
        }
      }
      const findings = rows.filter((r) => r.animating);
      return { inspected: rows.length, animating: findings.length, findings };
    },
  };

  return true;
})());
