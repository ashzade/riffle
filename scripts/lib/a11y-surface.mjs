// The pure half of the a11y gate: what a declared surface *is*, and what a measured node *means*.
//
// Neither function touches a browser, the environment, or the report, which is the whole reason they live
// apart from the run. Target declarations and contrast violations used to be shaped inside the page
// driver, so the only way to test "a copy anchor resolves at one viewport and not another" or "the floor a
// ratio is judged against" was to boot Chromium and drive a deck.
//
// story: e05s02 — see specs/bugs/BUG-2026-12-01T16-15-00Z__the-flagship-target-is-a-class-string-e06-is-paid-to-change.md (copy anchors) and
// specs/verifications/A11Y_BASELINE.md for the shape the baseline parser reads back.

// A target is declared `label=selector`, or `label@390x844=selector` when the surface only exists at one
// size. The keyboard hint behind the flagship contrast promise is wide-layout markup — SummaryCard returns
// a different tree on a phone — so one cross-viewport selector asked the mobile run to grade a node the
// product never renders there.
export const parseTargetSpecs = (specs, viewport) => {
  const parsed = [];
  for (const spec of specs) {
    const eq = spec.indexOf("=");
    if (eq < 1) continue;
    const head = spec.slice(0, eq);
    const at = head.indexOf("@");
    const label = at < 1 ? head : head.slice(0, at);
    const fullScope = at < 1 ? "" : head.slice(at + 1);
    // `+noimg` is the pass, not the size: the surface is only reachable while image interception is on, so
    // it is graded in that pass alone and the ordinary pass does not look for it. Keeping it in the scope
    // means one declaration carries both facts.
    const plus = fullScope.indexOf("+");
    const scope = plus < 0 ? fullScope : fullScope.slice(0, plus);
    const degraded = plus >= 0 && fullScope.slice(plus + 1) === "noimg";
    if (plus >= 0 && !degraded) continue;   // an unknown pass token is a typo, and guessing would hide it
    // `label@=selector` is a declaration that lost its viewport. Reading it as unscoped would grade the
    // surface at every size, which is the opposite of what the author asked for.
    if (at > 0 && !scope) continue;
    if (scope && scope !== viewport) continue;
    const value = spec.slice(eq + 1).trim();
    if (!label || !value) continue;
    // `text:` addresses the surface by its copy. A class anchor is a handle e06 is paid to repaint, and
    // when it does, the gate quietly stops grading the surface it exists to protect.
    parsed.push(value.indexOf("text:") === 0
      ? { label, selector: null, copy: value.slice(5).trim(), degraded }
      : { label, selector: value, degraded });
  }
  return parsed;
};

// story: e06s02 task 4 — the declared control set. Entries are exact hit-area probe labels, optionally
// scoped `name@WxH`. There is no `=` value: a control is addressed by the label the probe reads off the
// page, because a class or tag anchor is exactly the stale handle BUG-2026-12-01T16-15-00Z exists to
// prevent. The arrow glyphs differ per viewport ("Skip to the next topic" vs "Skip to the next topic
// (↓)"), so one cross-viewport declaration would demand a label the product never renders at the other
// size — the same reason targets carry viewport scopes.
export const parseRequiredControls = (specs, viewport) => {
  const parsed = [];
  for (const spec of specs) {
    const at = spec.indexOf("@");
    const raw = at < 0 ? spec : spec.slice(0, at);
    const scope = at < 0 ? "" : spec.slice(at + 1);
    // `name@` and `@WxH` are declarations that lost their name or their viewport. Reading either as
    // unscoped would demand the control everywhere, which is the opposite of what the author asked for.
    if (at > 0 && !scope) continue;
    if (scope && scope !== viewport) continue;
    // `;` declares alternates of one control: the pinned hook slide renders
    // `mediaCaption || title`, and NarrativeHookCard backfills the caption from
    // a fact card sharing the lead image, so the same control is measured under
    // either exact label depending on pool state. Each alternative is still an
    // exact label — alternation never widens to a substring match.
    const labels = raw.split(";").map((l) => l.trim()).filter(Boolean);
    if (!labels.length) continue;
    parsed.push({ label: labels[0], labels });
  }
  return parsed;
};

// A named surface the reader meets at any point in the run has been met. Prefer the driven row's selector
// when both snapshots saw it — the driven state is the one the reader ends in — but a slide that
// virtualises out on the way there was still measured, and saying otherwise would be a false alarm.
export const seenSelectors = (rows) => {
  const byLabel = new Map();
  for (const row of rows) if (row.seen && !byLabel.has(row.label)) byLabel.set(row.label, row.selector);
  return [...byLabel.values()];
};

// The union of what the two instruments declined to judge, deduped by selector. axe omits off-viewport
// text and colours it cannot parse, so a named flagship surface can sit in none of its buckets while
// remaining the most important thing this gate is paid to measure; the named list is therefore merged in
// rather than treated as redundant with axe's.
export const collectContrastTargets = (landing, driven, landingTargets, drivenTargets) => {
  const wanted = new Map();
  for (const node of [].concat(landing.unresolvedContrast || [], (driven && driven.unresolvedContrast) || [])) {
    if (node.target && !wanted.has(node.target)) wanted.set(node.target, node);
  }
  return { wanted, onScreen: seenSelectors([].concat(landingTargets || [], drivenTargets || [])) };
};

// One measured node becomes one axe-shaped violation, in the shape the report and the baseline parser
// already understand. The floor travels with the number because a 3:1 non-text surface and a 4.5:1 text
// surface are different obligations, and a waiver that records only the rule would cover both.
export const contrastViolation = (rows) => ({
  id: "color-contrast",
  impact: "serious",
  help: "Text must meet minimum contrast against the background actually painted behind it",
  nodes: rows.map((row) => ({
    target: row.target,
    detail: "measured " + row.ratio.toFixed(2) + ":1 (floor " + row.floor + ":1) — ink " + row.ink +
      " on ground " + row.ground + " across " + row.inkPixels + " glyph pixel(s); " +
      (row.source === "named-target"
        ? "the gate measures named surfaces from pixels whatever axe reported"
        : "axe could not resolve this background"),
  })),
});

// The degraded pass needs one card it can trust to be in image mode, because the feed's order is randomised and a
// traversal cannot be counted on to reach one. `feed?t=<cardId>&c=0` is the app's own deep link (src/App.tsx:87).
// Returns null when no card is named, so an operator who has not pinned one keeps the traversal behaviour.
export const degradedTargetUrl = (feed, cardId) => {
  if (!cardId) return null;
  const base = String(feed).replace(/feed.*$/, "");
  return base + "feed?t=" + encodeURIComponent(cardId) + "&c=0";
};
