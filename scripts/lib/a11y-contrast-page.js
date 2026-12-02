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
// grade() reports the *core* glyph pixel — the one furthest from its own ground — because that is the
// nominal ink. Taking the minimum ratio instead would grade anti-aliased fringe pixels, which are
// deliberately blended toward the background, and would report ~1:1 for perfectly readable text.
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
  const far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
  const parseColor = (value) => {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(String(value || ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };

  // restore() must put back exactly what was there, including an empty inline value.
  const hidden = new Map();
  const declared = new Map();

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
      declared.set(target, parseColor(getComputedStyle(el).color));
      settle();
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return box(el);
    },

    // The declared colour is captured before the hide, because it answers the one question a pixel diff
    // cannot ask itself: which changed pixels belong to *this* text. Without it, a box whose area also
    // holds motion — a card entering, a shimmer sweeping a placeholder — yields a largest-delta pair taken
    // from that motion, and the gate reports a ratio it never measured.
    hide(target) {
      const el = find(target);
      if (!el) return false;
      hidden.set(target, el.style.getPropertyValue('color'));
      el.style.setProperty('color', 'transparent', 'important');
      return true;
    },

    restore(target) {
      const el = find(target);
      if (!el) return false;
      const previous = hidden.has(target) ? hidden.get(target) : el.style.getPropertyValue('color');
      if (previous) el.style.setProperty('color', previous);
      else el.style.removeProperty('color');
      hidden.delete(target);
      return true;
    },

    async grade(job) {
      const want0 = declared.get(job.target) || null;
      declared.delete(job.target);
      const ink = await decode(job.ink);
      const ground = await decode(job.ground);
      // When the caller knows the colour the element declares, a pixel that changed *and* matches it is
      // the text: present in the first shot, removed in the second.
      const want = want0;
      if (ink.width !== ground.width) return { reason: 'the two screenshots differ in width' };

      // Screenshots come back at device pixel ratio; the node's box is in CSS pixels.
      const dpr = ink.width / (document.documentElement.clientWidth || window.innerWidth) || 1;
      const x0 = Math.max(0, Math.floor(job.rect.x * dpr));
      const x1 = Math.min(ink.width, Math.ceil((job.rect.x + job.rect.w) * dpr));
      const y0 = Math.max(0, Math.floor(job.rect.y * dpr));
      const y1 = Math.min(ground.data.length / 4 / ink.width, Math.ceil((job.rect.y + job.rect.h) * dpr));

      let core = null;
      let inkPixels = 0;
      let sampled = 0;
      // Pixels that changed but are not this element's declared colour. Text is a minority of its own box,
      // so when a large share of the box changes to something else the page moved between the two shots —
      // a neighbour slide sliding into the box, media painting in — and the pair no longer isolates ink.
      // Silently skipping those pixels is what let a media-grey background be reported as this text's ground.
      let offInk = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * ink.width + x) * 4;
          sampled += 1;
          const delta =
            Math.abs(ink.data[i] - ground.data[i]) +
            Math.abs(ink.data[i + 1] - ground.data[i + 1]) +
            Math.abs(ink.data[i + 2] - ground.data[i + 2]);
          if (delta <= MIN_INK_DELTA) continue;
          const a = [ink.data[i], ink.data[i + 1], ink.data[i + 2]];
          const b = [ground.data[i], ground.data[i + 1], ground.data[i + 2]];
          // `a` carries the ink, `b` is the same pixel with the ink removed.
          if (want && far(a, want) > INK_DECLARED_MAX) { offInk += 1; continue; }
          inkPixels += 1;
          const distance = Math.abs(lum(a) - lum(b));
          if (!core || distance > core.distance) core = { distance, ink: a, ground: b };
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

      const la = lum(core.ink);
      const lb = lum(core.ground);
      const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      return {
        ratio: Number(ratio.toFixed(2)),
        inkPixels,
        sampled,
        ink: hex(core.ink),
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
