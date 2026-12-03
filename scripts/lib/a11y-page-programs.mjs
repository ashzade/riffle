// story: e05s02
//
// The programs the audit runs *inside the page*, exactly as it sends them.
//
// `Runtime.evaluate` takes one expression with no environment attached — the transport can carry text, not
// closures — so each program is a stringified function and JSON-encodes what it carries. That is why they
// are strings, and why they live here rather than in the driver: `a11y-audit-run.mjs` is choreography
// (connect, dismiss onboarding, drive, grade, report), and reading it meant scrolling past a page-side
// string builder to reach the choreography. Nothing here decides anything. Each program answers one
// question the driver asks and reports what it saw — including "nothing", which the driver announces
// rather than folding into a pass.
//
// `scripts/lib/a11y-contrast-page.js` is the same idea at file scale: the pixel oracle, installed whole.


// Named surfaces are reported per viewport, so a target this viewport does not render is recorded as
// absent instead of silently passing.
// On screen, not merely in the DOM. The deck mounts a virtualised window of slides side by side in one
// horizontal scroller, so a lazy slide exists long before the reader can see it: measured on the live feed
// after the drive phase, the flagship hint sat at x=1376 inside a 1280-wide viewport — a slide the reader
// had not arrived at.
//
// That distinction is not cosmetic, and both halves of the gate depend on it. axe-core does not evaluate
// text outside the viewport, which is why it filed the hint in no bucket at all — not violations, not
// incomplete, not even passes. And a CDP screenshot contains only the viewport, so grading a node whose box
// lies beyond it would sample pixels that were never captured. The stop condition and the pixel oracle both
// take "the reader is looking at it" as the precondition for grading.
// Three answers, because "not graded" has two causes with opposite remedies: a selector that matches
// nothing means the markup moved (an epic that recolours a surface rewrites its class), while a node that
// exists but never came on screen means the run failed to reach it. Collapsing them sends the reader to
// the wrong file.
export const VIEW_STATE = "((selector) => { const el = document.querySelector(selector); if (!el) return 'missing';" +
  " const r = el.getBoundingClientRect();" +
  " if (r.width <= 0 || r.height <= 0) return 'hidden';" +
  " const vw = window.innerWidth || document.documentElement.clientWidth;" +
  " const vh = window.innerHeight || document.documentElement.clientHeight;" +
  " return (r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh) ? 'visible' : 'hidden'; })";

// Scroll a node into the viewport, and say whether it got there. Driving the deck sideways is not enough:
// on the phone the feed is a vertical column the reader scrolls inside #root, so at 390x844 the flagship
// hint sits at y=880 in a slide as tall as the viewport and nothing here ever reaches it. scrollIntoView
// alone was tried first and did not move the app's own scroller, so every scrollable ancestor is walked
// explicitly and centred, which is the mechanism that provably works.
export const REVEAL = "((selector) => {" +
  " const el = document.querySelector(selector); if (!el) return 'missing';" +
  " try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* older engines: the manual pass below still runs */ }" +
  " const box = () => el.getBoundingClientRect();" +
  " const scrollers = [];" +
  " for (let n = el.parentElement; n; n = n.parentElement) {" +
  "   const ov = getComputedStyle(n).overflowY;" +
  "   if (/(auto|scroll)/.test(ov) && n.scrollHeight > n.clientHeight + 4) scrollers.push(n);" +
  " }" +
  " const doc = document.scrollingElement || document.documentElement;" +
  " if (doc && doc.scrollHeight > doc.clientHeight + 4) scrollers.push(doc);" +
  " for (const c of scrollers) {" +
  "   const b = box();" +
  "   const offset = b.height >= c.clientHeight ? 0 : Math.max(0, (c.clientHeight - b.height) / 2);" +
  "   const top = (c === doc ? b.top + c.scrollTop : b.top - c.getBoundingClientRect().top + c.scrollTop);" +
  "   c.scrollTop = Math.max(0, top - offset);" +
  " }" +
  " const r = box();" +
  " const vw = window.innerWidth || document.documentElement.clientWidth;" +
  " const vh = window.innerHeight || document.documentElement.clientHeight;" +
  " return (r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= vh) ? 'visible' : 'hidden'; })";

export const DECK_PROBE = "(() => {" +
  "const deck = [].slice.call(document.querySelectorAll('*')).find((e) => e.classList && e.classList.contains('snap-x'));" +
  "if (!deck) return null;" +
  "return { scrollLeft: Math.round(deck.scrollLeft), max: Math.round(deck.scrollWidth - deck.clientWidth) };" +
  "})()";

// The phone feed is a vertical snap column (`overflow-y-scroll snap-y` on the topic row), roughly eleven
// screens tall, and its cards mount lazily just like the desktop deck's slides. The largest vertically
// scrollable element is the one the reader actually moves through.
export const COLUMN_PROBE = "(() => {" +
  " const cands = [].slice.call(document.querySelectorAll('*')).filter((e) => {" +
  "   const st = getComputedStyle(e);" +
  "   return /(auto|scroll)/.test(st.overflowY) && e.scrollHeight - e.clientHeight > 4;" +
  " });" +
  " const doc = document.scrollingElement || document.documentElement;" +
  " if (doc && doc.scrollHeight - doc.clientHeight > 4) cands.push(doc);" +
  " if (!cands.length) return null;" +
  " const c = cands.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];" +
  " return { scrollTop: Math.round(c.scrollTop), max: Math.round(c.scrollHeight - c.clientHeight) };" +
  "})";

// Put the keyboard where the reader would put it. Keys reach a scroller only through the focused element,
// and axe moves focus around while it grades, so a drive that inherits whatever axe left focused can press
// into nothing and report "the page did not move" for a feed with ten screens above the fold.
// `tabindex="-1"` is set only when the element is not already focusable, and is the same affordance the
// app's own scroll containers use.
export const FOCUS_AXIS = "((axis) => {" +
  " const all = [].slice.call(document.querySelectorAll('*'));" +
  " let el = null;" +
  // The same two elements DECK_PROBE and COLUMN_PROBE measure: focusing anything else would press keys
  // into a scroller whose position nobody reads back.
  " if (axis === 'deck') {" +
  "   el = all.find((e) => e.classList && e.classList.contains('snap-x')) || null;" +
  " } else {" +
  "   const cands = all.filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY)" +
  "     && e.scrollHeight - e.clientHeight > 4);" +
  "   const doc = document.scrollingElement || document.documentElement;" +
  "   if (doc && doc.scrollHeight - doc.clientHeight > 4) cands.push(doc);" +
  "   el = cands.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0] || null;" +
  " }" +
  " if (!el) return false;" +
  ' if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.tabIndex = -1;' +
  " el.focus();" +
  " return document.activeElement === el;" +
  "})";

// The axis the page answers, moved by exactly the amount a swipe would move it. `find` mirrors FOCUS_AXIS
// and the two probes so the gate scrolls, focuses, and reads back the same element; three lookups that
// disagree is how a run ends up reporting a column it never touched.
export const SCROLL_AXIS = "(function (axis, direction) {" +
  " const all = [].slice.call(document.querySelectorAll('*'));" +
  " let el = null;" +
  " if (axis === 'deck') {" +
  "   el = all.find(function (e) { return e.classList && e.classList.contains('snap-x'); }) || null;" +
  " } else {" +
  "   const cands = all.filter(function (e) { return /(auto|scroll)/.test(getComputedStyle(e).overflowY)" +
  "     && e.scrollHeight - e.clientHeight > 4; });" +
  "   const doc = document.scrollingElement || document.documentElement;" +
  "   if (doc && doc.scrollHeight - doc.clientHeight > 4) cands.push(doc);" +
  "   el = cands.sort(function (a, b) { return (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight); })[0] || null;" +
  " }" +
  " if (!el) return null;" +
  " const page = axis === 'deck' ? el.clientWidth : el.clientHeight;" +
  " if (axis === 'deck') el.scrollLeft += direction * Math.max(1, Math.round(page * 0.9));" +
  " else el.scrollTop += direction * Math.max(1, Math.round(page * 0.9));" +
  " return { offset: Math.round(axis === 'deck' ? el.scrollLeft : el.scrollTop)," +
  "   max: Math.round(axis === 'deck' ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight) };" +
  "})";

// Resolve a named surface by the copy the reader sees, and tag the node so the rest of the run — the
// visibility read, the reveal, the pixel oracle — can address it with one selector. Class-string anchors
// were the old handle and they are self-defeating: e06 is paid to recolour that exact text, and when it
// does, the gate silently stops grading the surface it promised to protect. Whitespace is normalised
// because the copy is split across JSX children, and the *shortest* matching element wins so a wrapper
// around the paragraph is not tagged in its place.
export const ANCHOR_BY_TEXT = "((label, copy) => {" +
  " const want = String(copy).replace(/\\s+/g, ' ').trim().toLowerCase();" +
  " if (!want) return null;" +
  " const norm = (e) => String(e.textContent || '').replace(/\\s+/g, ' ').trim().toLowerCase();" +
  " const hits = [].slice.call(document.querySelectorAll('p,span,div,small,li,a,button,h1,h2,h3'))" +
  "   .filter((e) => norm(e).indexOf(want) >= 0);" +
  " if (!hits.length) return null;" +
  " const el = hits.sort((a, b) => norm(a).length - norm(b).length)[0];" +
  // Cleared by label, not wholesale: the attribute is what the rest of the run addresses, so wiping every
  // `data-a11y-anchor` to tag the second copy anchor un-addresses the first. Its rows still read as on
  // screen, while the pixel oracle can no longer find the node and skips its contrast in silence.
  " const attr = \"[data-a11y-anchor='\" + label + \"']\";" +
  " [].slice.call(document.querySelectorAll(attr))" +
  "   .forEach((n) => n.removeAttribute('data-a11y-anchor'));" +
  " el.setAttribute('data-a11y-anchor', label);" +
  " return attr;" +
  "})";
