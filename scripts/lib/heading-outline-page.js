// story: e08s01
//
// The page-world half of the heading-outline pass — the instrument that answers what no source grep can:
// what does the *rendered* heading outline of the served page actually say?
//
// e08.1's defect was rendered, not textual: fifteen <h1> title sites, zero named deck sections, and the
// windowed adjacent slide duplicating each topic title at the same level. The fix is a naming job
// (one sr-only deck <h2> per TopicRow section + aria-labelledby, card titles demoted to <h3>), and the
// gate grades the fix on the page: the GLOBAL outline per the story spec's decision table, not merely
// the deck regions.
//
// The contract, and the reason it is shaped this way:
//
//   - `sections` lists every non-aria-hidden <section> with the outcome of its accessible name:
//     `named` is true only when aria-labelledby resolves to an element carrying non-empty text. A deck
//     section the probe never saw cannot be clean, so the caller grades the count: zero sections on a
//     served page is a harness failure, never a pass.
//   - `h1s` lists the text of every visible <h1> as rendered. The feed surface's one legitimate h1 is
//     the Riffle wordmark (IntroCard); an h1 that is not the wordmark is a card title the demotion
//     failed to reach — the caller names it, so a re-added card h1 shows up as a finding, not a shrug.
//   - aria-hidden elements are excluded from both lists: the windowing scheme hides off-window slides
//     from assistive tech, so an aria-hidden <h1> is not an audible heading. This matches the spec's
//     "every visible (non-aria-hidden)" wording and the outline probe that produced the decision.
//   - No navigation, no waiting, no frames: the caller navigates and waits for the deck; this measures
//     once, in one pass, and returns data.
((() => {
  const hidden = (el) => {
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.getAttribute && node.getAttribute('aria-hidden') === 'true') return true;
    }
    return false;
  };
  const text = (el) => ((el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60));

  window.__HEADING_OUTLINE__ = {
    measure() {
      const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
        .filter((el) => !hidden(el))
        .map((el) => ({ level: Number(el.tagName[1]), text: text(el) }));
      const sections = Array.from(document.querySelectorAll('section'))
        .filter((el) => !hidden(el))
        .map((el) => {
          const ref = el.getAttribute('aria-labelledby');
          const target = ref ? document.getElementById(ref) : null;
          const targetText = target ? text(target) : '';
          return {
            labelledby: ref || '',
            named: !!target && targetText.length > 0,
            targetText,
            targetLevel: target ? Number(target.tagName[1]) : null,
          };
        });
      const h1s = headings.filter((h) => h.level === 1).map((h) => h.text);
      return {
        inspected: headings.length + sections.length,
        headings,
        sections,
        h1s,
      };
    },
  };

  return true;
})());
