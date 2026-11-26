/**
 * story: e03s01 — the browser half of `mediaRenderContract.test.ts`: a single expression
 * evaluated inside the fixture page, plus the shape it returns. It lives next to the fixture
 * because both speak the page's language — the driver only ships this string and reads
 * the records back.
 *
 * One record per mounted card:
 *   - `plate`        — a gradient that covers the slide box
 *   - `unresolved`   — a gradient whose `var()` stops never resolved (compiles, paints nothing)
 *   - `flatColor`    — the slide box's own resolved background-color
 *   - `failedMedia`  — media elements that ended up unpainted
 *   - `terminal`     — the viewer said "Media unavailable"
 */
export const SAMPLE_EXPRESSION = `
(() => {
  const GRADIENT = /gradient\\(/;
  // Chromium serialises resolved colours as rgb()/rgba()/oklab()/color(); a computed
  // value that still contains var() is a declaration whose custom property never
  // resolved, i.e. real CSS that paints nothing.
  const COLOR_STOPS = /(?:rgba?|oklab|hsla?|color)\\([^)]*\\)/g;
  // A plate is a gradient of distinct OPAQUE colours. Sheens (transparent at both ends)
  // and scrims (one colour at varying alpha) are decoration, and accepting them as a
  // plate is exactly how a flattened card would still pass, so they are excluded.
  const alphaOf = (stop) => {
    if (/^transparent$/i.test(stop.trim())) return 0;
    // Two spellings reach here: the space-separated form puts alpha after a slash
    // ("oklab(0 0 0 / 0.4)"), and the legacy comma form puts it last ("rgba(0, 0, 0, .4)").
    // Reading only the slash called every translucent scrim opaque — the exact flattening
    // this predicate exists to reject.
    const slash = stop.lastIndexOf('/');
    if (slash !== -1) {
      const a = parseFloat(stop.slice(slash + 1));
      return Number.isNaN(a) ? 1 : a;
    }
    // Legacy comma form: only rgba()/hsla() carry alpha, and that is the fourth component.
    // Three commas means there is one; three components means the colour is opaque.
    const commas = (stop.match(/,/g) || []).length;
    if (commas < 3) return 1;
    const a = parseFloat(stop.slice(stop.lastIndexOf(',') + 1));
    return Number.isNaN(a) ? 1 : a;
  };
  const opaqueStops = (image) =>
    new Set(
      (image.match(COLOR_STOPS) || [])
        .filter((stop) => alphaOf(stop) >= 0.9)
        .map((stop) => stop.replace(/\\s+/g, ' ').trim()),
    ).size;
  const area = (r) => Math.max(0, r.width) * Math.max(0, r.height);
  const overlap = (a, b) => {
    const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return w * h;
  };
  // fraction of the inner box that the outer box sits over
  const covers = (outer, inner) => (area(inner) === 0 ? 0 : overlap(outer, inner) / area(inner));
  const gradientOf = (el) => getComputedStyle(el).backgroundImage;
  // Every box used by this sampler is a full box — edges AND size — in document
  // coordinates, because area() reads width/height and covers() reads edges. Mixing
  // the two silently produced NaN and looked like "no plate painted".
  const docBox = (r) => ({
    left: r.left + window.scrollX,
    top: r.top + window.scrollY,
    right: r.right + window.scrollX,
    bottom: r.bottom + window.scrollY,
    width: r.width,
    height: r.height,
  });
  // A box as recorded by the fixture: left/top in document space, plus w/h.
  const recordedBox = (b) => ({
    left: b.left, top: b.top, right: b.left + b.w, bottom: b.top + b.h, width: b.w, height: b.h,
  });
  const plateAt = (el) => {
    const image = gradientOf(el);
    if (!GRADIENT.test(image) || /var\\(/.test(image)) return null;
    return opaqueStops(image) >= 2 ? image : null;
  };
  const outcomes = window.__e03s01Outcomes || [];
  const mediaOf = (el) => el.tagName === 'IMG' || el.tagName === 'VIDEO';
  // What the element resolved to. A <video> whose URL sits on a <source> child reports
  // an empty src, and the empty string is a prefix of everything.
  const mediaSrc = (el) => {
    const own = 'src' in el ? String(el.src || '') : '';
    if (own) return own;
    const source = el.querySelector && el.querySelector('source');
    if (source && source.src) return String(source.src);
    return el.currentSrc ? String(el.currentSrc) : '';
  };
  // True once the element actually put pixels on screen, as far as the DOM can tell.
  const painted = (el) => (el.tagName === 'IMG' ? el.naturalWidth > 0 : el.videoWidth > 0);

  return [...document.querySelectorAll('[data-render-contract-card]')].map((section) => {
    const name = section.getAttribute('data-render-contract-card');
    const card = section.firstElementChild || section;
    const cardBox = docBox(card.getBoundingClientRect());
    const descendants = [card, ...card.querySelectorAll('*')];

    // The plate has to sit under where the media would have painted. Failures are
    // matched against the box recorded at failure time, because the failed element
    // is unmounted by the time this runs.
    const cardOutcomes = outcomes.filter((o) => o.card === name);
    const failed = cardOutcomes.filter((o) => !o.ok);
    const plateForFailed = failed.map((f) => {
      const box = recordedBox(f.slotBox);
      const hit = descendants.find((el) => plateAt(el) && covers(docBox(el.getBoundingClientRect()), box) >= 0.9);
      const image = hit ? plateAt(hit) : null;
      return {
        tag: f.tag,
        src: f.src,
        slot: f.slotBox,
        stops: image ? opaqueStops(image) : 0,
        plate: image ? image.slice(0, 220) : null,
        // The same count plateAt() gated on. Reporting raw colour tokens instead would make
        // the driver's "stops >= 2" assertion impossible to fail, i.e. decoration.
      };
    });

    // Every media element on the slide, whether or not it ever reported anything. Under a
    // stall no load and no error event fires, so outcomes alone cannot describe the slide:
    // this is the rung that sees a poster that hung and was declared loaded anyway.
    const liveMedia = descendants
      .filter(mediaOf)
      .map((el) => {
        const slot = el.parentElement ? docBox(el.parentElement.getBoundingClientRect()) : cardBox;
        const best = descendants
          .filter((x) => plateAt(x))
          .reduce((m, x) => Math.max(m, covers(docBox(x.getBoundingClientRect()), slot)), 0);
        return {
          tag: el.tagName,
          src: mediaSrc(el).slice(0, 160),
          painted: painted(el),
          slotPlate: Number(best.toFixed(3)),
        };
      });

    // The slide as a whole: every resolved gradient painted on it, with how much of
    // the slide box each one covers.
    const slides = descendants
      .map((el) => ({ el, image: plateAt(el) }))
      .filter((x) => x.image)
      .map((x) => ({
        selector: String(x.el.className || x.el.getAttribute('style') || x.el.tagName).slice(0, 90),
        image: x.image.slice(0, 200),
        stops: (x.image.match(COLOR_STOPS) || []).length,
        // Fraction of the *slide* the gradient covers. The inverse (fraction of the element
        // inside the slide) is ~1.0 for every descendant, which made "a plate over at least
        // half the slide" mean "a gradient exists somewhere".
        coverage: Number(covers(docBox(x.el.getBoundingClientRect()), cardBox).toFixed(3)),
      }));

    const unresolved = descendants
      .filter((el) => GRADIENT.test(gradientOf(el)) && /var\\(/.test(gradientOf(el)))
      .map((el) => ({ tag: el.tagName, cls: String(el.className).slice(0, 70), image: gradientOf(el).slice(0, 120) }));

    return {
      name,
      cardBox: { w: Math.round(cardBox.right - cardBox.left), h: Math.round(cardBox.bottom - cardBox.top) },
      attemptedMedia: cardOutcomes.length,
      failedMedia: plateForFailed,
      liveMedia,
      loadedMedia: cardOutcomes.filter((o) => o.ok).map((o) => ({ tag: o.tag, src: o.src })),
      unresolvedGradients: unresolved,
      slidePlates: slides.filter((s) => s.coverage >= 0.5),
      bestPlateCoverage: slides.reduce((m, x) => Math.max(m, x.coverage), 0),
      terminal: /media unavailable/i.test(section.textContent || ''),
      // The waiting state. Under a stall this is what the reader is left with if the
      // component never gives up, so the hang test must see it disappear.
      pending: /loading image|loading video/i.test(section.textContent || ''),
      backgroundColor: getComputedStyle(card).backgroundColor,
    };
  });
})();
`;

export type PlateSample = {
  tag: string;
  src: string;
  slot: { w: number; h: number };
  plate: string | null;
  stops: number;
};

/** One record per mounted card, as returned by `SAMPLE_EXPRESSION`. */
export type Sample = {
  name: string;
  cardBox: { w: number; h: number };
  attemptedMedia: number;
  /** the "Loading image/video" affordance is still on screen */
  pending: boolean;
  /** every media element on the slide, painted or not, with the plate under its slot */
  liveMedia: { tag: string; src: string; painted: boolean; slotPlate: number }[];
  failedMedia: PlateSample[];
  loadedMedia: { tag: string; src: string }[];
  unresolvedGradients: { tag: string; cls: string; image: string }[];
  slidePlates: { selector: string; image: string; stops: number; coverage: number }[];
  bestPlateCoverage: number;
  terminal: boolean;
  backgroundColor: string;
};
