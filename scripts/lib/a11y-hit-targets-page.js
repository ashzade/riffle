// story: e06s02
//
// The page-world half of the hit-area measurement — the instrument for the box a finger actually lands in.
//
// Two floors govern interactive size here and neither was measured. WCAG 2.5.8 asks for 24x24px; DESIGN.md
// puts pills and icon buttons on 44px. Against both, the gate had exactly one instrument, axe's `target-size`,
// and it is the wrong tool twice over:
//
//   - It reads the element's own border box. A control whose visible box is 36px and whose hit area is 42px
//     reports 36px, so the `after:` padding every reader-operable circle in the feed relies on is invisible
//     to it, and the house floor it was supposed to be enforcing was never checked by anything.
//   - It drops controls it believes are obscured. A button under a scrim — which is what the media chrome is,
//     with `bg-[#10231A]/25` painted over the pane — comes back as "Target is ignored because it is fully
//     obscured and thus not clickable". A control can therefore be missing from the population a baseline row
//     counted, which is how one run records 88 passing nodes and another 10 failures of 4.2x4.2px dots.
//
// So this file measures instead of asserting. Per control: take the border box from `getBoundingClientRect()`,
// then walk outward one pixel at a time on each side asking the only question a reader can ask — pressing
// here, do I get this control? — until the answer is something else. The box that survives that test is the
// hit box, whatever produced it: an `::after`, a negative margin, a wrapper, or a clip.
//
// Why measurement rather than arithmetic. The first implementation read `getComputedStyle(el, '::after')` and
// added the insets to the element's rect. It was wrong twice: an absolutely positioned box resolves its insets
// against the containing block's *padding* box, so a 1px border silently shortens the reach — which is how
// TopicCardFooter.tsx:63 came to claim a "transparent 44x44 hit target" on a 36px circle with a 1px border and
// get 42 — and a percentage inset is not a length, so `after:left-1/2` measured as 50px and reported a 44px
// pseudo-element as 70x70. Reimplementing layout inside a test instrument is how you end up grading your own
// arithmetic instead of the browser's pixels.
//
// What it refuses to do matters as much as what it measures. It never reads a class name: a fixture that
// shrinks the painted circle while keeping `after:-inset-1` in the markup must still be measured, and still
// be red. And it never invents a box for a control it cannot see — an off-screen or zero-area control is
// reported as unmeasurable, because "not measured" and "passed" are different answers and only one of them
// lets a ship go out.
((() => {
  const WCAG_MIN = 24;   // WCAG 2.2 success criterion 2.5.8 Target Size (Minimum)
  const HOUSE_MIN = 44;  // DESIGN.md — pills and icon buttons
  const MAX_REACH = 24;  // px to probe past the border box per side; the house floor needs 8 from a 28px box

  const px = (v) => {
    const n = parseFloat(String(v || ''));
    return Number.isFinite(n) ? n : null;
  };

  const viewport = () => ({
    w: window.innerWidth || document.documentElement.clientWidth,
    h: window.innerHeight || document.documentElement.clientHeight,
  });

  // Reader-operable controls, chosen by semantics. No selector here inspects a class name, and the list is
  // deliberately wider than the app's current markup: a control added later is measured, not excused.
  const SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
    '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=menuitemcheckbox]',
    '[role=menuitemradio]', '[role=checkbox]', '[role=radio]', '[role=switch]', '[role=slider]',
    '[role=option]', '[role=combobox]', '[role=searchbox]', '[role=textbox]', '[role=listbox]',
    '[role=treeitem]', '[onclick]', '[tabindex]',
  ].join(',');

  const label = (el) =>
    (el.getAttribute('aria-label') || '').trim() ||
    (el.getAttribute('title') || '').trim() ||
    (el.getAttribute('alt') || '').trim() ||
    ((el.innerText || el.value || '').trim().slice(0, 40)) ||
    el.tagName.toLowerCase();

  const isOperable = (el) => {
    if (el.disabled) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.getAttribute('inert') !== null) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (Number(cs.opacity) === 0) return false;
    // pointer-events:none means nothing can be pressed here, so any box around it is decoration rather than
    // a target, and grading it would invent a hit area the reader cannot use.
    if (cs.pointerEvents === 'none') return false;
    // A wrapper that carries [tabindex] and contains the real controls is not itself reader-operable. The
    // feed's dot row is this shape (TopicCardFooter.tsx:85 puts role="tablist" on a div inside another div),
    // and grading the wrapper would report a 56x6px "control" no finger is aimed at.
    if (el.querySelectorAll(SELECTOR).length > 0) return false;
    return true;
  };

  const ownsThePoint = (el, x, y) => {
    const v = viewport();
    if (x < 0 || y < 0 || x >= v.w || y >= v.h) return false;
    const top = document.elementFromPoint(x, y);
    if (!top) return false;
    // The control answers iff it — or something painted inside it — is what a press would land on. An
    // *ancestor* being topmost is the opposite of that: it is the wrapper answering, so a press there does
    // not activate this control. Letting ancestors count inflated every box vertically (the dots measured
    // 52px tall because the footer div above them "contained" them), and would have waved through a genuinely
    // tiny target sitting in a large row.
    //
    // A ::after does reach here, which is the whole point: pseudo-elements are not in the DOM, so the hit
    // test names the owning element, and padding the design added by hand is measured rather than assumed.
    return top === el || el.contains(top);
  };

  // Walk outward along one side until the control stops answering. Contiguous on purpose: a dead pixel
  // between the control and some further painted thing ends the measurement, because a reader cannot press
  // across a gap and call it the same target.
  const reach = (el, border, side) => {
    let walked = 0;
    for (let step = 1; step <= MAX_REACH; step += 1) {
      const x = side === 'left' ? border.x - step
        : side === 'right' ? border.x + border.w - 1 + step
        : border.x + border.w / 2;
      const y = side === 'top' ? border.y - step
        : side === 'bottom' ? border.y + border.h - 1 + step
        : border.y + border.h / 2;
      if (!ownsThePoint(el, x, y)) break;
      walked = step;
    }
    return walked;
  };

  const hitBox = (el, border) => {
    const left = reach(el, border, 'left');
    const right = reach(el, border, 'right');
    const top = reach(el, border, 'top');
    const bottom = reach(el, border, 'bottom');
    return {
      box: { x: border.x - left, y: border.y - top, w: border.w + left + right, h: border.h + top + bottom },
      expansion: { left, right, top, bottom },
    };
  };

  const below = (b, floor) => b.w < floor || b.h < floor;

  /*
   * The nearest ancestor that clips this control's hit box away.
   *
   * `overflow: hidden` on a card is a legitimate design decision, and it silently cuts off any target
   * padding that reaches past the clip. Reporting the clipper by id/class turns "we measured 42px and cannot
   * explain it" into a fix someone can make without re-deriving the layout.
   */
  const clippedBy = (el, hit) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const clips = [cs.overflowX, cs.overflowY, cs.overflow, cs.overflowClipMargin]
        .some((v) => v === 'hidden' || v === 'clip');
      if (!clips) continue;
      const r = a.getBoundingClientRect();
      if (hit.x < r.x - 0.5 || hit.y < r.y - 0.5 ||
          hit.x + hit.w > r.x + r.width + 0.5 || hit.y + hit.h > r.y + r.height + 0.5) {
        const id = (a.id || '').trim();
        const role = (a.getAttribute('role') || '').trim();
        return { tag: a.tagName.toLowerCase(), id: id || null, role: role || null };
      }
    }
    return null;
  };

  /*
   * Which floor applies to this control, decided from what it *is*, never from how it is styled.
   *
   * DESIGN.md's 44px is a rule about pills and icon buttons. Applying it to a link inside a sentence, or to a
   * video seek bar whose whole geometry is a thin track, would be the gate inventing a rule the design does
   * not state — and every false finding of that kind pushes whoever fixes it toward disabling the check
   * wholesale. So the floor is chosen per control and the reason travels with it.
   */
  const isInlineText = (el) => {
    if (el.tagName !== 'A' && el.tagName !== 'BUTTON') return false;
    const parent = el.parentElement;
    if (!parent) return false;
    const flow = ['P', 'LI', 'BLOCKQUOTE', 'DD', 'DT', 'TD', 'SPAN', 'LABEL'];
    if (flow.indexOf(parent.tagName) < 0) return false;
    // A control "in a sentence": the parent carries prose around it. A <p> holding only a button is a control
    // on its own, not an inline target, and gets graded as one.
    const prose = (parent.textContent || '').replace(el.textContent || '', '').trim();
    return prose.length > 0;
  };

  const classify = (el) => {
    const role = (el.getAttribute('role') || '').toLowerCase();
    // Pagination dots: identified by the tablist they sit in, not by their size or their markup. `closest`,
    // not `parentElement` — TopicCardFooter nests the dots one level inside the role="tablist" div, and a
    // check that only looks at the immediate parent would grade a dot as an icon button at the 44px floor.
    if (role === 'tab' || (typeof el.closest === 'function' && el.closest('[role=tablist]'))) {
      return { kind: 'dot', floor: WCAG_MIN, why: 'a pagination dot: 2.5.8 applies with its spacing condition; the 44px pill rule does not' };
    }
    if (el.tagName === 'INPUT' && (el.type || '').toLowerCase() === 'range') {
      return { kind: 'slider', floor: WCAG_MIN, why: 'a slider track: 2.5.8 measures it as a target, the 44px pill rule does not name it' };
    }
    if (isInlineText(el)) {
      return { kind: 'inline', floor: 0, why: '2.5.8 exempts a target whose size is set by the text line it sits in' };
    }
    if (role === 'button' || role === 'menuitem' || role === 'menuitemradio' || role === 'menuitemcheckbox' ||
        el.tagName === 'BUTTON' || el.tagName === 'SUMMARY') {
      // An icon button carries an accessible name and no text of its own; a pill carries text. Both are on
      // the house floor; which one it is travels with the finding so the fix names the right rule.
      const text = (el.innerText || '').trim();
      return { kind: text ? 'pill' : 'icon-button', floor: HOUSE_MIN, why: 'DESIGN.md puts pills and icon buttons on a 44px floor' };
    }
    if (el.tagName === 'A') return { kind: 'link', floor: WCAG_MIN, why: 'a standalone link: 2.5.8 applies, the 44px house rule names pills and icon buttons' };
    return { kind: 'other', floor: WCAG_MIN, why: 'no house rule names this control, so only the WCAG floor applies' };
  };

  window.__A11Y_HIT_TARGETS__ = {
    floors: { wcag: WCAG_MIN, house: HOUSE_MIN },

    // Measure every reader-operable control currently in the document. `only` narrows the population to a
    // selector list for a focused run; it never widens it.
    measure(only) {
      const roots = only && only.length
        ? only.flatMap((sel) => Array.from(document.querySelectorAll(sel)))
        : null;
      const rows = [];
      for (const el of document.querySelectorAll(SELECTOR)) {
        if (roots && !roots.some((r) => r === el || r.contains(el) || el.contains(r))) continue;
        if (!isOperable(el)) continue;
        const border = el.getBoundingClientRect();
        const box = { x: border.x, y: border.y, w: border.width, h: border.height };
        const v = viewport();
        // Two different answers, because they mean two different things. A control the reader has not
        // scrolled to is not a finding — the audit grades the fold, and calling every off-screen node
        // "unmeasurable" buried the ones that matter under ~90 lines of feed. A control that occupies part
        // of the screen and still cannot be pressed *is* a finding: it is in the reader's way and does not
        // work. Collapsing the two would let the second hide inside the first.
        const intersects =
          box.y + box.h > 0 && box.y < v.h && box.x + box.w > 0 && box.x < v.w;
        if (!intersects) {
          rows.push({ label: label(el), box, hit: null, status: 'off-viewport' });
          continue;
        }
        if (box.w <= 0 || box.h <= 0) {
          rows.push({
            label: label(el), box, hit: null, status: 'unmeasurable',
            reason: 'it intersects the viewport and has no area, so nothing can be pressed there',
          });
          continue;
        }
        const measured = hitBox(el, box);
        const rule = classify(el);
        const hit = { w: Number(measured.box.w.toFixed(1)), h: Number(measured.box.h.toFixed(1)) };
        rows.push({
          label: label(el),
          box,
          hit,
          // What the outward walk added per side. Kept because it is the difference between "this control is
          // 42px" and "this control is 28px and its padding reaches 42px", which are different fixes.
          expansion: measured.expansion,
          kind: rule.kind,
          floor: rule.floor,
          floorWhy: rule.why,
          // When a control declares padding it does not get, say *what* is taking it away. Without this the
          // only clue is a walk that came back zero, and the fix turns into guessing.
          clippedBy: clippedBy(el, measured.box),
          belowWcag: below(hit, WCAG_MIN),
          belowHouse: below(hit, HOUSE_MIN),
          belowFloor: false, // resolved below: 2.5.8's exemption turns on spacing, which needs every box
          spacingOk: true,   // ditto
          status: 'measured',
        });
      }
      // 2.5.8 lets a sub-24px target pass when a 24px circle centred on it clears every other target, so the
      // verdict is taken after the population is known. The house floor carries no such exception: 44px is
      // 44px, which is exactly why DESIGN.md needed an instrument behind it.
      const measured = rows.filter((r) => r.hit);
      for (let i = 0; i < measured.length; i += 1) {
        const a = measured[i];
        const cxa = a.box.x + a.box.w / 2, cya = a.box.y + a.box.h / 2;
        for (let j = 0; j < measured.length; j += 1) {
          if (i === j) continue;
          const b = measured[j];
          const cxb = b.box.x + b.box.w / 2, cyb = b.box.y + b.box.h / 2;
          if (Math.hypot(cxa - cxb, cya - cyb) < WCAG_MIN) { a.spacingOk = false; break; }
        }
        const underFloor = a.floor > 0 && below(a.hit, a.floor);
        a.belowFloor = underFloor && !(a.floor === WCAG_MIN && a.spacingOk);
      }
      const findings = measured.filter((r) => r.belowFloor);
      return {
        view: viewport(),
        rows,
        summary: {
          measured: measured.length,
          unmeasurable: rows.filter((r) => r.status === 'unmeasurable').length,
          offViewport: rows.filter((r) => r.status === 'off-viewport').length,
          // One number per floor, in the shape the story's verify greps: a run that measured nothing must
          // not be able to print "0 below 24px" and look clean, which is why `measured` is in the same line.
          belowWcag: findings.filter((r) => below(r.hit, WCAG_MIN)).length,
          belowHouse: findings.filter((r) => below(r.hit, HOUSE_MIN)).length,
          findings: findings.length,
        },
      };
    },
  };

  return true;
})());
