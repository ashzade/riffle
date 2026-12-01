// story: e05s01
//
// The page-world half of scripts/a11y-audit.sh. Its entire content is one immediately-invoked async
// arrow expression with no trailing semicolon: the gate reads this file and hands the source straight to
// Runtime.evaluate, whose completion value is therefore the Promise that `evaluate` awaits. Anything
// other than a single expression — a declaration, a statement list, a closing semicolon — evaluates to
// undefined or a syntax error and the run becomes a harness failure nobody can read. It runs in the
// browser, so no imports: axe is already on `window` because the gate injected axe.min.js after
// navigation.
//
// Two properties this file exists to guarantee, both measured during planning:
//
//   1. `ok: false` when the instrument is missing. window.axe does not survive Page.navigate, so an
//      injector that runs before navigation leaves every page grading nothing. Returning a distinct
//      shape (rather than an empty violations array) is what lets the gate exit 1 instead of a
//      misleading 0.
//   2. A finding is only reported after it survives being scrolled into view. axe grades contrast only
//      for nodes it considers on screen, so a node below the fold arrives as `incomplete` or not at all,
//      and the off-screen half of the feed would otherwise be silently unmeasured.
(async () => {
  // `type: "tag"`, not `type: "rule"`. axe resolves runOnly values against its rule registry, so
  // wcag2a/wcag2aa/wcag22aa — which are tags carried by rules — throw `unknown rule \`wcag2a\`` when
  // asked for as rule ids. The per-node re-grade below does use `type: "rule"`, because there the value
  // is a real rule id taken from the finding.
  const RUN_ONLY = { type: 'tag', values: window.__A11Y_RULES__ || ['wcag2a', 'wcag2aa', 'wcag22aa'] };

  if (!window.axe || typeof window.axe.run !== 'function') {
    return {
      ok: false,
      reason: 'axe-global-absent',
      violations: [],
      incomplete: [],
    };
  }

  const base = await window.axe.run(document, {
    runOnly: RUN_ONLY,
    resultTypes: ['violations', 'incomplete'],
  });

  const violations = [];
  for (const rule of base.violations || []) {
    const nodes = [];
    for (const node of rule.nodes || []) {
      const selector = Array.isArray(node.target) ? node.target[0] : node.target;
      let element = null;
      try {
        element = selector ? document.querySelector(selector) : null;
      } catch {
        element = null; // a shadow-piercing target is not a plain selector; keep the finding unscrolled
      }
      if (element) {
        element.scrollIntoView({ block: 'center', inline: 'center' });
        const again = await window.axe.run(element, {
          runOnly: { type: 'rule', values: [rule.id] },
          resultTypes: ['violations'],
        });
        if (!again.violations || again.violations.length === 0) continue;
      }
      const check = (node.any && node.any[0]) || (node.all && node.all[0]) || null;
      nodes.push({
        target: selector || null,
        detail: (check && check.message) || node.failureSummary || '',
      });
    }
    if (nodes.length > 0) {
      violations.push({
        id: rule.id,
        impact: rule.impact || null,
        help: rule.help || rule.id,
        nodes,
      });
    }
  }

  return {
    ok: true,
    violations,
    incomplete: (base.incomplete || []).map((item) => ({
      id: item.id,
      nodes: (item.nodes || []).length,
    })),
  };
})()
