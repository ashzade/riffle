// story: e05s02
//
// The page-world half of the contrast oracle — the instrument that grades text axe cannot.
//
// axe-core computes contrast by resolving CSS colours and taking a difference. It can do that for a solid
// background and it cannot do it for a gradient or a background image, because "the background colour" is
// not one colour there; it files the node under `incomplete` instead. specs/BUG-2026-12-01T15-40-00Z
// recorded what that meant for this gate: nine nodes on the live feed — including the flagship keyboard
// hint the whole initiative is about — carried no verdict either way, and a run that read only
// `violations` called that a pass.
//
// So this file grades what axe cannot, by asking the only authority on what a browser actually painted:
// the browser. Three steps, driven from scripts/lib/a11y-audit-run.mjs because screenshots are a CDP
// call and cannot be taken from inside the page:
//
//   1. show(target)   — scroll the node into view and report its box.
//   2. hide(target)   — set `color: transparent` on the node, which removes the glyph pixels and leaves
//                       the ground behind them. The gate screenshots before and after.
//   3. grade(job)     — subtract the two images inside the node's box. A pixel that differs is a pixel
//                       the text covered; its pair in the ground image is the real background under
//                       that exact glyph pixel, gradient or not.
//
// grade() reports the *core* glyph pixel — the nominal ink. When the declared colour is known, that is the
// purest committed ink pixel: the changed pixel closest to it, so AA fringe pixels (deliberately blended
// toward the background) cannot out-pick fully covered glyph pixels just because their local ground is
// brighter. Without a declared colour the fallback is the pixel furthest from its own ground; taking the
// minimum ratio instead would grade the AA fringe either way and report ~1:1 for perfectly readable text.
//
// What it refuses to do matters as much as what it decides. When no pixel differs, there is no ink to
// measure, and it returns a reason rather than a number; the caller turns that into a failed run. A
// measurement instrument that guesses is worse than one that abstains.
((() => {
  const srgb = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lum = (c) => 0.2126 * srgb(c[0]) + 0.7152 * srgb(c[1]) + 0.0722 * srgb(c[2]);
  const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

  // Summed |ΔR|+|ΔG|+|ΔB|. Below this the pixel is bare anti-aliasing, not ink; the live hint cleared it
  // by an order of magnitude (core pixel 115/104/111 against a white card).
  const MIN_INK_DELTA = 12;

  // Per-channel Chebyshev distance. Anti-aliasing blends ink toward the ground, so this bound only ever
  // *excludes* candidates: a pixel too far from the element's declared colour is not this text's ink.
  const INK_DECLARED_MAX = 48;

  // Share of a box's pixels that may change without being the declared ink. Glyph anti-aliasing blends
  // toward the ground, and a partially occluded box can contribute a few, so this is a ceiling on
  // churn rather than a claim about coverage.
  const OFF_INK_MAX_SHARE = 0.5;

  // Per-channel Chebyshev distance a shot pixel may sit from the declared ink and still count as committed
  // to *this* ink, in the post-capture verification below. It is deliberately the same bound grade() uses
  // (INK_DECLARED_MAX): a verification stricter than the grader refuses shots the grader could have graded —
  // ink painted at partial alpha (70% of #5B6B61 over a light ground sits ~37/channel from the declared
  // colour) never commits under a ±12 bound, and the node ends up reported as unmeasured.
  const INK_COMMIT_MAX = INK_DECLARED_MAX;
  const far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const parseColor = (value) => {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(String(value || ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };

  // Resolve ANY CSS colour the browser can parse — rgb(a), named, oklab, color-mix — into sRGB components
  // and alpha, using the browser's own parser: composite the string over black, then over white, and solve
  // the two composites for the two unknowns. A regex cannot follow this (the flagship hint declares oklab),
  // and the canvas answer is exact for the colours the compositor itself paints.
  // Returns { rgb, alpha } — alpha 1 for opaque inks — or null when the browser cannot parse the string.
  const resolvePaint = (cssColor) => {
    const value = String(cssColor || '');
    if (!value) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const SENTINEL = '#010203';
      ctx.fillStyle = SENTINEL;
      ctx.fillStyle = value; // an invalid string leaves the previous value in place
      if (String(ctx.fillStyle).toLowerCase() === SENTINEL) return null;
      // Over *black*, not over transparency: a canvas starts transparent, and an alpha fill there keeps its
      // raw rgb un-premultiplied — which would solve to the wrong α for every colour.
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const a = ctx.getImageData(0, 0, 1, 1).data; // over black: α·C
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = value; // the ink again — over white this time, not the white itself
      ctx.fillRect(0, 0, 1, 1);
      const b = ctx.getImageData(0, 0, 1, 1).data; // over white: α·C + (1−α)·255
      let span = 0;
      for (let k = 0; k < 3; k++) span += (b[k] - a[k]) / 3;
      const alpha = Math.min(1, Math.max(0, 1 - span / 255));
      if (alpha <= 0.02) return { rgb: [0, 0, 0], alpha: 0 }; // invisible ink is its own answer, not a parse failure
      return { rgb: [0, 1, 2].map((k) => Math.min(255, Math.round(a[k] / alpha))), alpha };
    } catch {
      return null;
    }
  };

  // restore() must put back exactly what was there, including an empty inline value.
  const hidden = new Map();
  const declared = new Map();
  // show()'s box, kept so the commit verification grades the same region grade() will.
  const rects = new Map();

  const find = (target) => {
    try {
      return target ? document.querySelector(target) : null;
    } catch {
      return null; // a shadow-piercing or malformed target is not a plain selector
    }
  };

  const viewport = () => ({
    w: window.innerWidth || document.documentElement.clientWidth,
    h: window.innerHeight || document.documentElement.clientHeight,
  });

  const inView = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const v = viewport();
    return r.left >= 0 && r.top >= 0 && r.right <= v.w && r.bottom <= v.h;
  };

  /*
   * Bring the node inside the captured viewport, and say whether it got there.
   *
   * A screenshot only contains the viewport, so sampling a node whose box lies beyond it would read pixels
   * that were never captured and call the result a contrast ratio. On the live feed that is not hypothetical:
   * the deck auto-advances while axe is running, so a slide that was on screen when the drive phase stopped
   * can be out of the window again by the time this oracle goes to measure it.
   *
   * Scrolling it back is what the reader would do, and it does not change what is painted behind the glyphs —
   * the oracle measures the ground that is actually there afterwards, occlusion included.
   */
  const ensureVisible = (el) => {
    if (inView(el)) return true;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return inView(el);
  };

  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };

  // The captured pixel region for a CSS-pixel box: screenshots come back at device-pixel-ratio scale.
  const regionOf = (img, r) => {
    const dpr = img.width / (document.documentElement.clientWidth || window.innerWidth) || 1;
    return {
      x0: Math.max(0, Math.floor(r.x * dpr)),
      x1: Math.min(img.width, Math.ceil((r.x + r.w) * dpr)),
      y0: Math.max(0, Math.floor(r.y * dpr)),
      y1: Math.min(img.data.length / 4 / img.width, Math.ceil((r.y + r.h) * dpr)),
    };
  };
  const rectFor = (target, el) => rects.get(target) || box(el);

  const decode = async (b64) => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('the oracle could not decode a screenshot as PNG'));
      img.src = 'data:image/png;base64,' + b64;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return { data: ctx.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width };
  };

  // Bring the page to a frame that will not move between the two shots.
  //
  // The oracle's whole method is a pair of screenshots around one mutation, so any other change between
  // them is indistinguishable from the ink. Two live cases made this concrete: copy that fades in on
  // arrival was sampled at ~12% opacity and reported as a 4.19:1 violation of text whose declared colour
  // clears AA, and the loading slide's `.riffle-skeleton-shimmer` sweep painted a moving gradient inside
  // the same box as the headline, which the sampler then read as glyph ink (#e7e9e0 is that gradient's own
  // stop colour, not a colour any text was drawn with).
  //
  // Finite animations are finished — the measurement should describe the state the reader settles into,
  // and WCAG contrast is about the ink, not the transition to it. Infinite ones have no end state, so they
  // are frozen where they stand: the pair of shots then agrees with itself, which is all the method needs.
  //
  // The freeze stays on the timeline (pause()/finish()) and must not be replaced by inline styles that
  // cancel the animation: compositing order follows the animation. A fade animating opacity paints the
  // element in a composited layer *above* any opaque overlay, while the same element with the animation
  // cancelled falls back to in-flow painting *below* it (BUG-2026-12-07T21-05-47Z: a style-frozen glyph
  // that the reader sees disappeared from the shot entirely, because the fixture's shimmer sweep covers
  // the static flow). The shot itself is made honest by the caller's post-capture verification
  // (inkCommitted / groundCommitted), which re-captures until the committed surface shows the mutation —
  // a paused or finished animation paints identical pixels on every frame, so the verifier eventually
  // sees exactly what it is held to, whenever the surface commits.
  const settle = () => {
    if (typeof document.getAnimations !== 'function') return 0;
    let touched = 0;
    for (const anim of document.getAnimations()) {
      try {
        const timing = anim.effect && typeof anim.effect.getComputedTiming === 'function'
          ? anim.effect.getComputedTiming()
          : null;
        if (timing && timing.iterations === Infinity) anim.pause();
        else anim.finish();
        touched += 1;
      } catch (err) {
        // A timeline that cannot be finished (infinite with an undefined end) is left running; the delta
        // test in grade() refuses to call moving pixels ink.
      }
    }
    return touched;
  };

  window.__A11Y_ORACLE__ = {
    // Distinguishes "this node is gone" from "this node cannot be measured". Virtualised slides unmount
    // between scans, and reporting one as unresolved would accuse the page of a defect it does not have.
    present(target) {
      return find(target) !== null;
    },

    // What the element says its ink is, before anything is hidden. `currentColor` and inherited colours
    // resolve here the way the painter resolved them, which is why this reads computed style rather than
    // the class list.
    declaredColor(target) {
      const el = find(target);
      return el ? parseColor(getComputedStyle(el).color) : null;
    },

    // `behavior: "instant"` matters: the deck carries `scroll-smooth`, so the default animated scroll
    // would still be in flight when the gate took the screenshot and the box would not match the pixels.
    show(target) {
      const el = find(target);
      if (!el) return null;
      // Read here, not in hide(): the ink shot is taken after show() and before hide(), and grade() runs
      // after restore() has already put the element back. This is the only point at which the element is
      // settled, painted, and still carrying the colour it declares.
      // The matched node need not carry the ink's colour either: the "Up next" surface matches the
      // whole hero button, which inherits the body colour (#10231A) while every glyph lives in nested
      // spans declaring text-white / text-white/90. Grading against the button's inherited colour
      // rejected every changed pixel as off-ink and reported the pair unisolated on mobile. So when
      // text-bearing descendants exist, declare the colour of the largest one — the title span; the
      // white/90 kicker blends within INK_DECLARED_MAX of it over the same ground, so one declaration
      // grades both. Fall back to the element itself when it carries the text directly.
      const carriers = [el, ...el.querySelectorAll('*')].filter((n) =>
        [...n.childNodes].some((c) => c.nodeType === 3 && /\S/.test(c.textContent)));
      const inkEl = carriers.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || el;
      declared.set(target, resolvePaint(getComputedStyle(inkEl).color));
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = box(el);
      // Covered is not measurable: an overlay (the onboarding sheet over the intro card, before the
      // drive dismisses it) photographs the overlay at this box, so the ink verifier would reject every
      // shot and report the AA promise unmeasured for a node a reader reaches a second later. Skip this
      // scan; a later scan after dismissal grades it for real. The hit test runs before settle() on
      // purpose: a hit test after settle() un-finishes a finished animation in this headless setup
      // (measured on the animated-ground fixture — the copy painted faint again after the check), so
      // settle() must stay the last operation before a screenshot.
      const top = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2);
      if (top && top !== el && !el.contains(top) && !top.contains(el)) return { covered: true };
      settle();
      rects.set(target, box(el));
      return rects.get(target);
    },

    // Re-scroll and re-settle without touching `declared` or the hide state. captureVerified calls this
    // before every attempt: show() records the box, but a snap column's smooth scroll can still be in
    // flight when the first shot is taken — the layout box is new while the composited pixels are the
    // pre-scroll frame, so the verifier rejects every shot against a box the screenshot never showed
    // (measured on the intro card after a drive: rect y=230, pixels pure background). Re-revealing on
    // each attempt lets the scroll land and refreshes the recorded box; it must not re-read the declared
    // colour, because on a ground shot the ink is already transparent and grade() needs the colour
    // show() captured before hide().
    reveal(target) {
      const el = find(target);
      if (!el) return false;
      settle();
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      settle();
      rects.set(target, box(el));
      return true;
    },

    // The declared colour is captured before the hide, because it answers the one question a pixel diff
    // cannot ask itself: which changed pixels belong to *this* text. Without it, a box whose area also
    // holds motion — a card entering, a shimmer sweeping a placeholder — yields a largest-delta pair taken
    // from that motion, and the gate reports a ratio it never measured.
    hide(target) {
      const el = find(target);
      if (!el) return false;
      // The matched node need not carry the ink itself: the "Up next" surface matches
      // the whole hero button, whose text lives in nested spans with their own
      // `text-white` declarations. An inherited `transparent` on the button cannot
      // override a child's own colour declaration, so the ground shot photographed
      // the ink still standing and groundCommitted rejected every capture. Hide the
      // element and every descendant, saving each inline value for restore().
      const nodes = [el, ...el.querySelectorAll('*')];
      hidden.set(target, nodes.map((node) => [node, node.style.getPropertyValue('color')]));
      for (const [node] of hidden.get(target)) node.style.setProperty('color', 'transparent', 'important');
      // The mutation itself can start a transition. The live "Key Takeaways" anchor declares
      // `transition-colors`, so hide()'s `color: transparent` fades over 150 ms instead of committing:
      // a ground shot landing mid-fade shows the glyph half-gone, and grade() — correctly reading the
      // declared ink — pairs it with the fade's own ghost. #cdd2cf decodes exactly as #5b6b61 at ~30%
      // over white: the phantom 3.69:1 in BUG-2026-12-09T01-30-00Z, reported for the very nodes whose
      // ink the last bug taught us to trust. An idle machine finished the fade before the shot and
      // passed the same tree; the verdict was the capture clock, not the page.
      //
      // So hide() commits its own mutation before returning. The computed-style read forces the recalc
      // that turns the change into its transition — getAnimations() cannot see one before it exists —
      // and settle() then finishes it on the timeline like every other animation, never an inline style
      // that cancels (the freeze doctrine above). The next committed frame shows the ink gone, not
      // half-gone, and groundCommitted can only ever accept a frame the mutation actually produced.
      getComputedStyle(el).color;
      settle();
      return true;
    },

    restore(target) {
      const el = find(target);
      if (!el) return false;
      const saved = hidden.get(target);
      if (saved) {
        for (const [node, previous] of saved) {
          if (previous) node.style.setProperty('color', previous);
          else node.style.removeProperty('color');
        }
      } else if (el.style.getPropertyValue('color')) {
        el.style.removeProperty('color');
      }
      hidden.delete(target);
      return true;
    },

    // Post-capture verification — the backstop against a surface that never committed (BUG-2026-12-07T21-05-47Z).
    // A screenshot is only as fresh as the last frame the compositor committed, and rAF timing does not
    // promise that frame is the one *after* the mutation. So the caller does not trust a shot on timing
    // alone: it asks whether the ink shot shows the settled ink — at least one pixel in the box committed to
    // the declared colour within INK_COMMIT_MAX per channel — and re-captures a bounded number of times
    // otherwise. A surface that still will not commit fails the run loudly instead of being graded.
    async inkCommitted(job) {
      const el = find(job.target);
      if (!el) return { ok: false, reason: 'the node disappeared before its ink shot could be verified' };
      const paint = declared.get(job.target) || null;
      const want = paint ? paint.rgb : null;
      if (!want) return { ok: true, reason: 'the element declares no parseable colour to verify against' };
      const ink = await decode(job.shot);
      const region = regionOf(ink, rectFor(job.target, el));
      // A pixel counts as committed when it could be this ink at full coverage over *some* ground: each
      // channel within INK_COMMIT_MAX of the blend interval [α·C, α·C + (1−α)·255]. The ground shot does
      // not exist yet — this verification runs before it is captured — so the interval stands in for it.
      // For an opaque ink the interval collapses to the declared colour and this is the exact window it
      // has always been; for an alpha ink (the flagship hint declares oklab at 0.7) the painted pixels sit
      // tens of channels from the raw colour, and a window around the raw colour rejects shots the grader
      // would grade — the trap the INK_COMMIT_MAX comment above warns about.
      const alpha = paint.alpha ?? 1;
      const lo = [0, 1, 2].map((k) => alpha * want[k] - INK_COMMIT_MAX);
      const hi = [0, 1, 2].map((k) => alpha * want[k] + (1 - alpha) * 255 + INK_COMMIT_MAX);
      let matched = 0;
      for (let y = region.y0; y < region.y1; y++) {
        for (let x = region.x0; x < region.x1; x++) {
          const i = (y * ink.width + x) * 4;
          // Stale frames are rejected by the same bound the grader uses, so a shot the verifier accepts is
          // one grade() can only grade as this text's ink.
          const px = [ink.data[i], ink.data[i + 1], ink.data[i + 2]];
          if (px[0] >= lo[0] && px[0] <= hi[0] && px[1] >= lo[1] && px[1] <= hi[1] && px[2] >= lo[2] && px[2] <= hi[2]) {
            matched += 1;
          }
        }
      }
      return matched > 0
        ? { ok: true, inkPixels: matched }
        : { ok: false, reason: 'no pixel of the box had committed to the declared ink' };
    },

    // The ground shot must show the ink *gone*: at least one pixel in the box differs from the ink shot by
    // more than bare anti-aliasing. Zero differing pixels means the shot caught the pre-hide surface —
    // hide() has not committed — and a pair built on it would measure nothing.
    async groundCommitted(job) {
      const el = find(job.target);
      if (!el) return { ok: false, reason: 'the node disappeared before its ground shot could be verified' };
      const [ink, ground] = await Promise.all([decode(job.ink), decode(job.shot)]);
      if (ink.width !== ground.width) return { ok: false, reason: 'the two screenshots differ in width' };
      const region = regionOf(ink, rectFor(job.target, el));
      let changed = 0;
      for (let y = region.y0; y < region.y1; y++) {
        for (let x = region.x0; x < region.x1; x++) {
          const i = (y * ground.width + x) * 4;
          const delta =
            Math.abs(ink.data[i] - ground.data[i]) +
            Math.abs(ink.data[i + 1] - ground.data[i + 1]) +
            Math.abs(ink.data[i + 2] - ground.data[i + 2]);
          if (delta > MIN_INK_DELTA) changed += 1;
        }
      }
      return changed > 0
        ? { ok: true, inkPixels: changed }
        : { ok: false, reason: 'the ground shot still showed the ink' };
    },

    async grade(job) {
      const paint0 = declared.get(job.target) || null; // { rgb, alpha } | null
      declared.delete(job.target);
      rects.delete(job.target);
      const ink = await decode(job.ink);
      const ground = await decode(job.ground);
      // When the caller knows the colour the element declares, a pixel that changed *and* matches what the
      // ink would paint over its own ground is the text: present in the first shot, removed in the second.
      const paint = paint0;
      const want = paint ? paint.rgb : null;
      // What a fully covered pixel of this ink looks like over the ground `b`. For an opaque ink this is the
      // declared colour itself; for an alpha ink it is the declared blend — the number the browser paints,
      // which no coverage estimate can move.
      const blendOver = (b) =>
        paint ? [0, 1, 2].map((k) => paint.alpha * paint.rgb[k] + (1 - paint.alpha) * b[k]) : null;
      if (ink.width !== ground.width) return { reason: 'the two screenshots differ in width' };

      const region = regionOf(ink, job.rect);

      let core = null;
      let inkPixels = 0;
      let sampled = 0;
      // Pixels that changed but are not this element's declared colour. Text is a minority of its own box,
      // so when a large share of the box changes to something else the page moved between the two shots —
      // a neighbour slide sliding into the box, media painting in — and the pair no longer isolates ink.
      // Silently skipping those pixels is what let a media-grey background be reported as this text's ground.
      let offInk = 0;
      for (let y = region.y0; y < region.y1; y++) {
        for (let x = region.x0; x < region.x1; x++) {
          const i = (y * ink.width + x) * 4;
          sampled += 1;
          const delta =
            Math.abs(ink.data[i] - ground.data[i]) +
            Math.abs(ink.data[i + 1] - ground.data[i + 1]) +
            Math.abs(ink.data[i + 2] - ground.data[i + 2]);
          if (delta <= MIN_INK_DELTA) continue;
          const a = [ink.data[i], ink.data[i + 1], ink.data[i + 2]];
          const b = [ground.data[i], ground.data[i + 1], ground.data[i + 2]];
          // `a` carries the ink, `b` is the same pixel with the ink removed. The window is around what the
          // ink would paint *over this pixel's ground* — a rasterizer that produces no fully covered 11px
          // pixel (the GitHub runner does not) still lands inside it, and an alpha ink on a dark ground is
          // no longer rejected for the correct reason that its blend is far from its raw colour.
          const painted = want ? blendOver(b) : null;
          if (painted && far(a, painted) > INK_DECLARED_MAX) { offInk += 1; continue; }
          inkPixels += 1;
          const distance = Math.abs(lum(a) - lum(b));
          // The core is the pixel that best *is* the ink: with a declared colour, the closest match to the
          // blend wins (luminance distance breaks ties); without one, the furthest from its own ground.
          const purity = painted ? far(a, painted) : 0;
          if (!core || purity < core.purity || (purity === core.purity && distance > core.distance)) {
            core = { distance, purity, ink: a, ground: b, painted };
          }
        }
      }

      if (sampled === 0) return { reason: 'the node has no area on screen' };
      if (want && sampled > 0 && offInk / sampled > OFF_INK_MAX_SHARE) {
        return {
          reason: Math.round((offInk / sampled) * 100) + '% of the box changed to a colour other than the ink' +
            ' this element declares, so the page moved between the two shots',
        };
      }
      if (!core) {
        return {
          reason: want
            ? 'nothing in the box changed to the colour this element declares, so the pair did not isolate this text'
            : 'no pixel differed from its own ground; there is no ink to measure',
        };
      }

      // The ratio is graded against what the CSS *declares* — the ink blended over the measured ground —
      // not against whichever painted pixel came closest. A pixel can only ever be a partial-coverage blend
      // of the real thing (the runner's best pixel sat ~18% short of full coverage), so a ratio read from
      // the pixel describes the rasterizer, not the page. The painted pixels' job is the ground: the one
      // input no colour model can guess.
      const gradeInk = core.painted ? core.painted.map((v) => Math.round(v)) : core.ink;
      const la = lum(gradeInk);
      const lb = lum(core.ground);
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      return {
        ratio: Number(ratio.toFixed(2)),
        inkPixels,
        sampled,
        ink: hex(gradeInk),
        ground: hex(core.ground),
      };
    },

    // The AA floor this node's own type metrics imply. WCAG lets large text — 24px, or 18.66px at weight 700
    // or above — satisfy 3:1 instead of 4.5:1. Asked of the element rather than assumed by the caller, so a
    // gate pointed at a heading is not held to body-text rules, and a small hint cannot claim the exemption
    // by being described as large somewhere in an env var.
    floorFor: (target) => {
      const el = find(target);
      if (!el) return null;
      const cs = getComputedStyle(el);
      const px = parseFloat(cs.fontSize);
      if (!isFinite(px) || px <= 0) return null;
      const weight = parseInt(cs.fontWeight, 10);
      const w = isFinite(weight) ? weight : 400;
      return { floor: px >= 24 || (px >= 18.66 && w >= 700) ? 3 : 4.5, fontSizePx: px, fontWeight: w };
    },
  };

  return true;
})());
