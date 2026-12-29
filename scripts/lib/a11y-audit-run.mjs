// Page driver for scripts/a11y-audit.sh: one viewport, one browser, one page, one verdict on stdout.
//
// This lives in a module rather than inside a `node -e` heredoc for the same reason the rest of
// scripts/lib is a module — the audit is a program with a dozen failure modes, and a program written
// inside a shell string cannot be read, linted, or split into functions that each do one thing.
//
// Every path and URL reaches this file through the environment and is read with process.env. Nothing
// operator-supplied is interpolated into evaluated source: a checkout path containing a quote would
// otherwise have been syntax — or code — rather than a filename.
//
// story: e05s02 — the pass is no longer "load the URL, run the checker, report what came back".
// specs/BUG-2026-12-01T15-40-00Z measured that shape against the live app and found it reporting
// `clean` while carrying no verdict at all on the flagship surface. Two things were missing:
//
//   1. The summary slide, which holds the keyboard hint, is mounted lazily. Nothing reached it. Now every
//      viewport is graded twice — as loaded, and after driving the deck with real key events.
//   2. axe cannot take a colour difference across a gradient, so it files that text under `incomplete`,
//      which this file used to print and discard. Now each such node is graded from pixels: two
//      screenshots of the same box, text visible and text hidden, diffed against each other.
//
// Both additions carry the same rule as the rest of the file: what could not be measured is announced,
// never folded into a pass.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { loadBaseline, staleWaivers } from "./a11y-baseline.mjs";
import { createReporter } from "./a11y-report.mjs";
import { dismissOnboarding, driveFeed } from "./a11y-drive.mjs";
import { COLUMN_PROBE, DECK_PROBE } from "./a11y-page-programs.mjs";
import { AUDIT_STATE_MUTATING_PATHS, ZOOM_SCALE_FACTOR, createInstrument, textGrowth, mergePasses, mergeViolations, openPage, stateMutatingPatterns } from "./a11y-instrument.mjs";
import { contrastViolation, collectContrastTargets, degradedTargetUrl, parseRequiredControls, parseTargetSpecs, seenSelectors } from "./a11y-surface.mjs";

const vp = process.env.A11Y_AUDIT_WIDTH + "x" + process.env.A11Y_AUDIT_HEIGHT;

// The baseline is scoped by route as well as rule and viewport, because "waived on /feed" and "waived
// everywhere" are different documents and only one of them is honest. The route is the audited URL's
// path, not its origin: the same page is the same page on any port.
const auditRoute = (() => {
  try {
    return new URL(process.env.A11Y_AUDIT_URL).pathname;
  } catch {
    return "";
  }
})();
const baseline = loadBaseline(process.env.A11Y_AUDIT_BASELINE);

// The media fallback is the one reader surface no drive gesture can reach, so it is reached by killing its
// image request at the protocol. A11Y_AUDIT_FAIL_IMAGE_URLS is a comma-separated list of URL substrings,
// each widened to a `*substring*` pattern, and off by default: an interception the operator did not ask for
// would silently change what the page paints.
//
// Images only — `resourceType: "Image"` is what keeps the document, the fonts, and the JS chunk out of
// reach whatever the operator writes, so a bare `*` is safe here and is taken as the whole pattern rather
// than `**`. It is also what the state actually requires: the viewer answers a failed proxied poster with
// one retry at the raw URL (RiffleMediaViewer.tsx:673), so a pattern narrow enough to miss that retry
// re-paints the media and the fallback never mounts. Videos are untouched: they go to /api/proxy-video
// (RiffleMediaViewer.tsx:953), and aborting those grades the video branch, not this fallback.
const failImageSubstrings = String(process.env.A11Y_AUDIT_FAIL_IMAGE_URLS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const interceptionPatterns = failImageSubstrings
  .map((s) => ({ urlPattern: s === "*" ? "*" : "*" + s + "*", resourceType: "Image" }));

// The words matter: a run that graded nothing must never be described as clean, and the operator has
// to learn which instrument went missing.
let sawHarnessFailure = false;
const harnessFail = (why) => {
  report.say("harness failure: " + why);
  // A latch, not just an exit code. The end of the run assigns `process.exitCode = status` from the audit
  // verdict, and without this a reported harness failure was silently overwritten with 0: the gate printed
  // "harness failure" and exited clean.
  sawHarnessFailure = true;
  process.exitCode = 1;
};

const loadResolver = async () => {
  const resolver = process.env.A11Y_AUDIT_RESOLVER;
  if (!resolver) {
    harnessFail("A11Y_AUDIT_RESOLVER unset; scripts/lib/headless-browser.mjs was never located");
    process.exit(1);
  }
  return import(pathToFileURL(resolver).href);
};

// Rules whose pass counts the report names, as opposed to only the rules that failed. `target-size` is here
// because ADR-0001 obligation 8 says the product's targets pass "on an unenforced convention": the record
// has to say how many were measured, or e06 inherits the assumption instead of the number.
const splitList = (value) => (value || "").split(",").map((v) => v.trim()).filter(Boolean);
// Required-control declarations only: a control label can itself contain a
// comma (the pinned lead-image caption does), so split on a comma that starts
// a new control — followed by a capital letter, as every declared label is —
// never on a comma inside a label.
const splitRequiredControls = (value) => (value || "").split(/,(?=[A-Z])/).map((v) => v.trim()).filter(Boolean);

const PASS_REPORT = splitList(process.env.A11Y_AUDIT_PASS_REPORT || "target-size");

// One reporter per viewport, holding the facts every line is qualified by: which viewport was scanned,
// which route the waivers are scoped to, which baseline was parsed, and which rules are worth printing even
// when they pass.
const report = createReporter({ viewport: vp, baseline, route: auditRoute, passReport: PASS_REPORT });

/**
 * Grade the contrast axe declined, from the pixels it was rendered into.
 *
 * Returns `{ violations, unresolved, graded }`. `unresolved` is the list this instrument could not
 * decide, and the caller turns a non-empty list into exit 1: an unmeasured AA promise may not print the
 * same verdict as a measured pass. Nodes axe named that are simply gone from the DOM now are dropped
 * rather than failed — virtualised slides unmount, and blaming that on the page would be a false
 * accusation.
 */

// The two scans a viewport is graded on: the page exactly as it loads — which is everything the previous
// gate did, and what a first-time reader actually sees — and the page after the reader has used it. The
// second exists because the summary slide mounts lazily: without driving, its text and its contrast are
// never measured at all. A null scan means axe never produced a verdict, and the caller stops.
const scanPagePair = async (instrument, mod, cdp, runDrive, targetSpecs) => {
  await instrument.waitForDeck();
  // Snapshot, then grade — never the other way round. axe scrolls the page to reach what it is grading,
  // and a virtualised deck unmounts the slide it has scrolled past, so reading the surface list *after* an
  // axe run made the report contradict itself: the drive had stopped on "every required surface is on
  // screen", and the next line said the hint was not there, because axe had just scrolled it away.
  const landingTargets = await instrument.readTargets(targetSpecs);
  const landing = await instrument.gradePage();
  if (landing === null) return null;

  // Grade while the surface exists. The deck mounts a slide only around the active index, so a scan taken
  // after the traversal can find nothing where the drive passed straight through: on the desktop feed the
  // flagship hint was on screen for two presses out of sixty and gone by the time the gate looked.
  let driven = null;
  let drivenTargets = await instrument.readTargets(targetSpecs);
  const snapshots = [];
  const remember = (scan) => { if (scan) snapshots.push(scan); };
  const snapshot = async () => {
    const seen = await instrument.readTargets(targetSpecs);
    if (!seen.length || !seen.every((r) => r.seen)) return false;
    // Cheap check first, expensive wait second. The deck smooth-scrolls, so a snapshot taken mid-glide
    // photographs the neighbour slide through the box the oracle is about to diff: its two shots disagree
    // about which page they saw, and the result is an accusation against a pixel that was never ink.
    if (!(await instrument.isAtRest())) return false;
    const scan = await instrument.gradePage();
    if (scan === null) return false;
    remember(scan);
    drivenTargets = seen;
    return true;
  };
  const drive = await runDrive(snapshot, () => instrument.readTargets(targetSpecs));
  // A surface the traversal passed through and which unmounted again is still a surface this run saw and
  // graded; the final read alone would call it absent because the last card is nowhere near it.
  const seenByLabel = new Map();
  for (const row of [].concat(drivenTargets, await instrument.readTargets(targetSpecs))) {
    if (row.seen) seenByLabel.set(row.label, row);
  }
  drivenTargets = (await instrument.readTargets(targetSpecs)).map((r) => seenByLabel.get(r.label) || r);
  // Horizontal travel is not the only way the reader changes the page. Taking the second scan only when the
  // deck moved meant a surface reached by scrolling — which is every below-the-fold surface on a phone —
  // was revealed, graded by no scan, and reported as "not on screen".
  const revealed = drivenTargets.some((r) => r.seen &&
    !(landingTargets.find((l) => l.label === r.label) || {}).seen);
  if (drive.drove || revealed || snapshots.length) {
    remember(await instrument.gradePage());
  }
  // The hit boxes are measured whether or not the page moved. A control that never came into the contrast
  // oracle's view still has a size, and an early return here would let the widest viewport report no
  // hit-area line at all.
  if (!snapshots.length && !drive.drove && !revealed) {
    const hitArea = await gradeHitTargets(instrument, null);
    return { landing, landingTargets, drive, driven: null, drivenTargets, snapshots, hitArea };
  }
  driven = snapshots.reduce((acc, scan) => (acc ? {
    violations: mergeViolations(acc.violations, scan.violations),
    passes: mergePasses(acc.passes, scan.passes),
    incomplete: acc.incomplete || scan.incomplete,
    unresolvedContrast: [].concat(acc.unresolvedContrast || [], scan.unresolvedContrast || []),
  } : scan), null);
  if (snapshots.length && driven === null) return null; 
  const hitArea = await gradeHitTargets(instrument, null);
  // Read after the probe ran: the early return above also calls gradeHitTargets, and a value captured at
  // function entry would be the previous viewport's.
  return { landing, landingTargets, drive, driven, drivenTargets, snapshots, hitArea, hitMeasured };
};

/*
 * The hit-area probe, run on the page the contrast oracle just graded.
 *
 * The count must come from the probe itself and not from `A11Y_AUDIT_PASS_REPORT`: that env var feeds a list
 * of *axe* rule ids to `createReporter`, whose lookup is `rows.find((p) => p.id === id)`
 * (scripts/lib/a11y-report.mjs:43). A non-axe id like `hit-area` would print "0 node(s) in scope (nothing to
 * grade)", and the story's verify — a shell `grep` for the token over the run's output — would go green on a
 * run that measured nothing. A verify that cannot fail is as useless as one that cannot pass, so the probe
 * prints its own numbers here, from its own return value.
 */
/*
 * The measured hit boxes, shaped like an axe rule so they reach the verdict through the same door as every
 * other finding: baseline comparison, waivers, `--fail-on`, and the exit code. A check that reports on its
 * own channel is a check that gets overlooked, and this one exists precisely because the enforced floor had
 * no instrument behind it.
 */
// Shaped like an axe rule for the same reason hit-area is: it reaches the verdict, the baseline and the exit
// code through the one channel the report already honours, rather than a prose line somebody can read past.
const zoomRule = (reasons, m) => ({
  id: "zoom-200",
  impact: "serious",
  description: "The page is not usable at 200% reader zoom.",
  help: "Removing the scaling suppression is only half of SC 1.4.4: text has to actually double in the " +
    "reader's eyes, the feed still has to travel, and controls still have to clear the hit floors.",
  nodes: reasons.map((why) => ({
    target: "zoom 200%",
    detail: why + ` — measured text ${m.after}px vs ${m.before}px at 100% (${m.ratio.toFixed(2)}x), ` +
      `overflow ${m.overflow === null ? "unknown" : m.overflow + "px"}, travel ${m.travels ? "ok" : "lost"}, ` +
      "hit floors " + (m.floorsHeld ? "held" : "missed"),
  })),
});

const hitAreaRule = (rows) => ({
  id: "hit-area",
  impact: "serious",
  description: "Measured hit boxes below the floor that applies to each control.",
  help: "WCAG 2.5.8 needs 24x24px; DESIGN.md puts pills and icon buttons on 44px. Both are measured from " +
    "pixels — the border box plus however far a press keeps landing on the control.",
  nodes: rows.map((r) => ({
    target: r.label,
    detail: r.status === "unmeasurable"
      ? r.reason
      : `measured ${r.hit.w}x${r.hit.h}px (visible ${Math.round(r.box.w)}x${Math.round(r.box.h)}, padding ` +
        `walk +${r.expansion.left}/+${r.expansion.right}/+${r.expansion.top}/+${r.expansion.bottom})` +
        (r.clippedBy ? ` — clipped by ${r.clippedBy.tag}${r.clippedBy.id ? "#" + r.clippedBy.id : ""}` : "") +
        ` — floor ${r.floor || "none"}: ${r.floorWhy}`,
  })),
});

// e09s02's motion arm. Epic e09's exit criterion is that no surface in the reader path animates under
// reduced motion — asserted against the rendered page, not inspected in source. The probe measures the
// claim; a finding here means a computed animation-name survived the seam while the page was emulating
// `prefers-reduced-motion: reduce`, which is motion the reader cannot ask for. Same channel as hit-area:
// baseline, waivers and the exit code all see it.
const motionRule = (findings) => ({
  id: "motion-reduce",
  impact: "serious",
  description: "A reader-path surface still animates under reduced motion.",
  help: "Every reader-path animation belongs to the `riffle-motion` seam (e09s01), whose reduce block " +
    "zeroes animation and transition; a computed animation-name that survives the seam is motion a " +
    "reader with reduced motion enabled still gets.",
  nodes: findings.map((f) => ({
    target: f.label,
    detail: `<${f.tag}> animates under reduce — animation-name: ${f.animationName}; ` +
      `transition-property: ${f.transitionProperty}`,
  })),
});

// The zoom arm. WCAG 1.4.4 is satisfied by deleting two attributes; whether the page is still *usable* at
// 200% is a different question, and nothing but a measurement answers it.
//
// What is measured is the height of real text boxes in *device* pixels, because `Emulation.setPageScaleFactor`
// is pinch zoom: it scales the composited page without relayouting, so the CSS `getBoundingClientRect()` a
// stylesheet sees is byte-identical at 100% and 200% (measured: 72.93px → 72.93px, while
// `visualViewport.scale` went 1 → 2). Asserting on the CSS box would certify a page that never grew, which
// is the failure mode this story names as its most dangerous outcome. Device pixels are what the reader
// actually sees.
// What the 100% pass saw, so the zoom arm can tell "zoom broke this" from "this page never had it".
// The zoom verdict is about a *change*: a fixture with no swipe deck is not evidence that zoom destroyed
// one, and a page whose controls are all off-screen at 100% is not evidence that zoom moved them. On the
// served feed both are present, so both clauses are live there — which is the only place they matter.
const zoomContext = () => ({
  // The axes the page *offers*, not the axes the 100% pass happened to move. `drive.drove` is a verdict
  // about a traversal that can fail for reasons that have nothing to do with zoom — and keying the 200%
  // clause on it let an unrelated hiccup make the clause disappear. What may legitimately be absent is a
  // travel surface, which `axes` reports whether or not it moved.
  hadTravelAxis: !!(currentGraded && currentGraded.drive &&
    Array.isArray(currentGraded.drive.axes) && currentGraded.drive.axes.length > 0),
  hadHitPopulation: hitMeasured > 0,
});

// The floors a control cleared at 100%, keyed the way a reader would name it. The zoom arm compares
// this set against the same page position at 200%: pinch zoom does not relayout, so the DOM population
// is identical and any loss is the scale's doing. Comparing against a population read after a short
// re-drive instead measured whichever slide the drive happened to land on — controls that were
// off-viewport at 100% (and never promised) were counted as zoom losses, which is how a clean 100%
// pass reported "a control missed a floor at 200%" over a page whose floors never moved.
const clearFloorKeys = (report) => {
  const keys = new Map();
  for (const r of (report && report.rows) || []) {
    if (r.status === "measured" && r.belowFloor === false) {
      const key = r.label + "|" + r.kind;
      keys.set(key, (keys.get(key) || 0) + 1);
    }
  }
  return keys;
};
const floorLosses = (before, after) => {
  const lost = [];
  for (const [key, count] of before) {
    const still = [...((after && after.rows) || [])]
      .filter((r) => r.status === "measured" && r.belowFloor === false && (r.label + "|" + r.kind) === key);
    if (still.length < count) lost.push(key);
  }
  return lost;
};

const gradeZoom = async (instrument, mod, cdp) => {
  const context = zoomContext();
  // Park the feed at its head at 100% first — applyZoom resets scroll, so the 100% hit read taken
  // here is of the same position the 200% read below will see. Without this the comparison pairs a
  // driven-end population with a head-of-feed one.
  await instrument.applyZoom(1);
  // The reset scrolls smoothly; reading before it lands grades whichever slide the glide is passing,
  // and the two scales then grade different populations and call the difference a floor loss.
  await instrument.isAtRest();
  // The reset re-activates the intro slide and re-triggers the onboarding overlay; grade the feed,
  // not the overlay, at both scales — otherwise the 100% and 200% populations differ by construction.
  await dismissOnboarding(mod, cdp).catch(() => false);
  const hitAt100 = await instrument.hitTargets();
  const at100 = await instrument.textBoxes();
  if (!at100 || !at100.boxes || at100.boxes.length === 0) {
    // An instrument that read nothing cannot report a doubling, so this is a harness failure and not a
    // finding: a page we could not measure must never arrive as "0 violations".
    harnessFail("zoom: no text box measured at 100%, so the 200% pass had nothing to compare against");
    return;
  }
  const seen = await instrument.applyZoom(ZOOM_SCALE_FACTOR);
  await instrument.isAtRest();
  if (!(Math.abs(seen - ZOOM_SCALE_FACTOR) < 0.01)) {
    harnessFail("zoom: asked the page for scale " + ZOOM_SCALE_FACTOR + " and it reports " + seen +
      "; the run would have graded 100% and reported 200%");
    return;
  }
  // Dismiss before measuring, exactly as at 100%: the reset re-triggers the overlay, and text read
  // over the overlay compares two different populations of copy, not one population at two scales.
  await dismissOnboarding(mod, cdp).catch(() => false);
  const at200 = await instrument.textBoxes();
  if (!at200 || !at200.boxes || at200.boxes.length === 0) {
    harnessFail("zoom: the page reported no text box after scaling — the zoomed state was never measured");
    return;
  }
  // Median rather than mean or first: the population is whatever copy is on screen, and a single tall
  // heading would otherwise move the number without anything having changed.
  const growth = textGrowth(at100, at200);
  const { before, after, ratio } = growth;
  const doubled = ratio >= ZOOM_SCALE_FACTOR - 0.1;

  // Enlarged text that the layout cannot hold shows up as the document growing wider than the viewport.
  // Measured after the scale, because a snap column that reflows to fit at 100% can overflow at 200%.
  const overflowRaw = await mod.evaluate(cdp,
    "JSON.stringify([document.documentElement.scrollWidth, window.innerWidth])").catch(() => null);
  let overflow = null;
  try {
    const [sw, iw] = JSON.parse(String(overflowRaw));
    overflow = sw - iw;
  } catch { overflow = null; }

  // e06s02's probe, run again over the zoomed page at the same position, before any travel drive:
  // driving first virtualises the slides the 100% read graded, and the floors would be compared
  // across different populations — a card unmounted by travel reads as a control that lost its floor.
  await dismissOnboarding(mod, cdp).catch(() => false);
  const hit = await instrument.hitTargets();

  // The drive's own probe, not a re-implementation: if the snap column stops travelling under zoom, a
  // reader with enlarged text cannot swipe through the feed.
  const presses = process.env.A11Y_AUDIT_MAX_PRESSES;
  process.env.A11Y_AUDIT_MAX_PRESSES = "3";
  const travel = await driveFeed(mod, cdp, [], null, async () => []).catch(() => null);
  if (presses === undefined) delete process.env.A11Y_AUDIT_MAX_PRESSES;
  else process.env.A11Y_AUDIT_MAX_PRESSES = presses;
  // Only an axis that existed at 100% can be *lost* at 200%. A fixture page with no deck and no column has
  // never travelled, so failing it here would grade the fixture's shape instead of the zoom, and the real
  // feed would be the only page this clause ever spoke to. Same for the floors: controls that were already
  // off-viewport at 100% are not evidence that zoom moved them.
  const hadTravel = !!context.hadTravelAxis;
  const hadControls = !!context.hadHitPopulation;
  const travels = !hadTravel || !!(travel && travel.drove);
  const hitSkipped = hit.skipped || !hit.report;
  const lostFloors = hitSkipped || !hitAt100.report ? [] : floorLosses(clearFloorKeys(hitAt100.report), hit.report);
  const floorsHeld = !hadControls || (!hitSkipped && !!hitAt100.report && lostFloors.length === 0);

  const reasons = [];
  if (!doubled) reasons.push("text grew " + ratio.toFixed(2) + "x, not the 2x the arm claims");
  if (overflow !== null && overflow > 1) reasons.push("the page overflows its viewport by " + overflow + "px at 200%");
  if (hadTravel && !travels) reasons.push("the feed stopped travelling under zoom" +
    (travel && travel.reason ? " (" + travel.reason + ")" : ""));
  if (hadControls && !floorsHeld) {
    reasons.push(hitSkipped ? "the hit-area probe could not run over the zoomed page: " + hit.skipped
      : !hitAt100.report ? "the hit-area probe could not run at 100%, so the 200% floors have no baseline"
      : "control(s) that cleared a floor at 100% lost it at 200%: " + lostFloors.join(", "));
  }
  // The first four fields are the shape e06s03's story verify greps, so they stay adjacent and in order;
  // everything after them is detail. A line whose wording drifts makes that grep assert nothing.
  report.say(
    "zoom: " + (ZOOM_SCALE_FACTOR * 100) + "% — text " + after.toFixed(2) + "px vs " + before.toFixed(2) +
      "px at 100%, travel " + (hadTravel ? (travels ? "ok" : "lost") : "n/a") + ", hit-area floors " +
      (hadControls ? (floorsHeld ? "held" : "missed") : "n/a") +
      " (" + ratio.toFixed(2) + "x" + (overflow === null ? "" : ", overflow " + overflow.toFixed(1) + "px") + ")" +
      (reasons.length ? " — " + reasons.join("; ") : ""),
  );
  if (reasons.length) {
    // A finding the report carries, not a harness complaint: the gate measured the zoomed page correctly and
    // the page is broken. Same channel as hit-area, so baseline, waivers and --fail-on all see it.
    const rule = zoomRule(reasons, { before, after, ratio, overflow, travels, floorsHeld });
    report.violation(rule);
    await instrument.applyZoom(1);
    return rule;
  }
  // Leave the page as the run found it. A later pass that inherits scale 2 would measure a zoomed page
  // while calling it 100%.
  await instrument.applyZoom(1);
  // The rule or nothing: the caller pushes this straight into the violations list, so returning the
  // measurements here would put a non-rule object in front of the reporter.
  return reasons.length ? zoomRule(reasons, { before, after, ratio, overflow, travels, floorsHeld }) : null;
};

// e09s02 — the motion pass. The seam (e09s01) is a claim about source; this grades the claim against the
// rendered page: emulate `prefers-reduced-motion: reduce`, load the reader path, and measure every
// surface's computed animation-name/transition-property with the motion probe. The graded line comes
// from the probe's own return value, never from the pass report — a non-axe id fed through the axe
// reporter prints "0 node(s) in scope" and exits 0 while nothing was measured.
//
// The three arms of failure are deliberately different:
//   - the emulation did not apply, or the probe measured nothing -> harness failure, exit 1. A run that
//     could not measure is not a pass, and "0 animating" over an empty population is the lie this whole
//     reporter exists to prevent.
//   - surfaces animate under reduce -> a finding in the hit-area channel: the gate measured correctly
//     and the page is broken.
const gradeMotion = async (mod, cdp, instrument, feedUrl) => {
  // The fixture-driven gate tests run this same script against static fixtures that have no reader path;
  // the motion pass would measure nothing there and (correctly) call that a harness failure. They opt out
  // explicitly; a real audit never sets this, and the shell defaults it on.
  if (process.env.A11Y_MOTION_PROBE === "0") return null;
  const src = process.env.A11Y_MOTION_SRC || "";
  if (!src || !fs.existsSync(src)) {
    harnessFail("A11Y_MOTION_SRC is unset or missing; the rendered page would go unmeasured under reduce");
    return null;
  }
  const mutation = process.env.A11Y_MOTION_MUTATION === "1";
  let url = feedUrl;
  if (mutation) {
    // A11Y_MOTION_MUTATION=1 replaces the served page for the motion pass only: the other passes still
    // grade the real app, and this pass grades the mutation fixture instead, so the gate's bite is proven
    // by executing the audit, not by prose.
    const fixture = process.env.A11Y_MOTION_FIXTURE || "";
    if (!fixture || !fs.existsSync(fixture)) {
      harnessFail("A11Y_MOTION_MUTATION=1 but the mutation fixture is missing or unnamed (" + (fixture || "unset")
        + "); the gate cannot prove it bites against a page that does not exist");
      return null;
    }
    url = pathToFileURL(fixture).href;
  }
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  // Interception off before navigating, for the same reason reloadWithoutInterception disables it first:
  // a paused Fetch domain would stall the navigation the pass exists to grade.
  await cdp.send("Fetch.disable").catch(() => { /* never enabled, or already off */ });
  const loaded = new Promise((resolve) => {
    const on = (params) => {
      if (!params || !params.errorText) { if (cdp.off) cdp.off("Page.loadEventFired", on); clearTimeout(timer); resolve(true); }
    };
    cdp.on("Page.loadEventFired", on);
    const timer = setTimeout(() => resolve(false), Number(process.env.A11Y_AUDIT_RELOAD_TIMEOUT || 30000));
  });
  await cdp.send("Page.navigate", { url });
  if (!(await loaded)) {
    harnessFail("motion: the page never finished loading under emulated reduced motion");
    return null;
  }
  // The reader path has to be mounted before the probe reads it. Bounded, and allowed to return false:
  // the zero-inspected check below is the real guard, and a deck that never mounted must not fail as a
  // different error than a page the probe cannot see.
  if (!mutation) await instrument.waitForDeck();
  // Re-read the media state in-page before grading. Emulation applies per target, and a silent no-op
  // here would grade the ordinary page and call it the reduced one — the vacuous pass this story exists
  // to prevent. If the emulation did not take, the run fails as a harness failure, never as 0.
  const reduced = await mod.evaluate(cdp, "matchMedia('(prefers-reduced-motion: reduce)').matches").catch(() => false);
  if (reduced !== true) {
    harnessFail("motion: the page still reports prefers-reduced-motion is not reduce after " +
      "Emulation.setEmulatedMedia — grading now would certify a page that was never measured under reduce");
    return null;
  }
  const installed = await mod.evaluate(cdp, fs.readFileSync(src, "utf8"), 30000).catch(() => false);
  if (installed !== true) {
    harnessFail("motion: the probe did not install in the page — nothing was measured under reduce");
    return null;
  }
  const measured = await mod.evaluate(cdp, "window.__A11Y_MOTION__.measure()");
  const inspected = Number(measured && measured.inspected) || 0;
  const animating = Number(measured && measured.animating) || 0;
  // The graded line, from the probe's own return value. The shape is a contract: the story verify greps
  // `motion: N surface(s) inspected`, and a number printed only when it is bad is a number that was
  // never taken.
  report.say("motion: " + inspected + " surface(s) inspected, " + animating + " animating under reduce" +
    (mutation ? " — mutation run over " + process.env.A11Y_MOTION_FIXTURE : ""));
  if (inspected === 0) {
    // Zero inspected surfaces means the reader path never mounted or the probe is blind. Either way this
    // run has no motion evidence to stand on, and "0 animating" over an empty population is not a pass.
    harnessFail("motion: the probe measured no surfaces under reduce; a gate that measured nothing exits 1");
    return null;
  }
  if (animating === 0) return null;
  const rule = motionRule(measured.findings || []);
  report.violation(rule);
  return rule;
};

// e08s01 — the heading-outline rule. Same channel as motion/hit-area: the gate measured correctly and
// the page is broken, so the finding reaches the baseline, the waivers and the exit code.
const headingRule = (unnamed, cardH1s) => ({
  id: "heading-outline",
  impact: "serious",
  description: "The served heading outline has no audible deck boundary: a deck section is unnamed " +
    "and/or a card title renders as an <h1>.",
  help: "Every deck section must resolve aria-labelledby to its sr-only deck heading (e08s01), and " +
    "card titles live at <h3> under it; a same-level run of <h1> titles is what left a screen-reader " +
    "user unable to hear where one topic ends and the next begins.",
  nodes: [].concat(
    unnamed.map((s) => ({
      target: s.labelledby ? "section[aria-labelledby=" + s.labelledby + "]" : "section",
      detail: "deck section has no resolvable accessible name",
    })),
    cardH1s.map((t) => ({
      target: "h1",
      detail: "card title rendered as <h1>: " + (t || "(empty)"),
    })),
  ),
});

// e08s01 — the heading pass. The defect was rendered, not textual, so the gate grades the rendered
// GLOBAL outline: every visible deck section names itself, and the only <h1> on the feed surface is the
// Riffle wordmark. Same three arms as the motion pass: probe/install/load failure -> harness failure
// (exit 1); a page the probe can see but cannot clear -> a finding (exit 2).
// waitForDeck proves the snap-x container exists; the deck *sections* (the population both the
// heading and no-drag probes grade) render after the feed hydrates, so a probe installed the moment
// the container appears measures an empty page and calls it a harness failure. Poll, bounded, for at
// least one section before installing either probe — the same bounded shape as the other passes.
const waitForDeckSections = async (mod, cdp, timeoutMs = 10000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await mod.evaluate(cdp, "document.querySelectorAll('section').length > 0").catch(() => false)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
};

const gradeHeadingOutline = async (mod, cdp, instrument, feedUrl) => {
  // The fixture-driven gate tests serve static fixtures; the heading pass would measure a document
  // with no deck sections and (correctly) call that a harness failure. They grade the a11y rules, not
  // the outline, so they opt out explicitly; a real audit never sets this, and the shell defaults it on.
  if (process.env.A11Y_HEADING_PROBE === "0") return null;
  const src = process.env.A11Y_HEADING_SRC || "";
  if (!src || !fs.existsSync(src)) {
    harnessFail("A11Y_HEADING_SRC is unset or missing; the rendered outline would go unmeasured");
    return null;
  }
  const mutation = process.env.A11Y_HEADING_MUTATION === "1";
  let url = feedUrl;
  if (mutation) {
    // A11Y_HEADING_MUTATION=1 grades the mutation fixture for this pass only: the gate's bite is proven
    // by executing the audit, not by prose — the same proof shape as A11Y_MOTION_MUTATION.
    const fixture = process.env.A11Y_HEADING_FIXTURE || "";
    if (!fixture || !fs.existsSync(fixture)) {
      harnessFail("A11Y_HEADING_MUTATION=1 but the mutation fixture is missing or unnamed (" +
        (fixture || "unset") + "); the gate cannot prove it bites against a page that does not exist");
      return null;
    }
    url = pathToFileURL(fixture).href;
  }
  // Interception off before navigating, for the same reason the motion pass does it: a paused Fetch
  // domain would stall the navigation the pass exists to grade.
  await cdp.send("Fetch.disable").catch(() => { /* never enabled, or already off */ });
  const loaded = new Promise((resolve) => {
    const on = (params) => {
      if (!params || !params.errorText) { if (cdp.off) cdp.off("Page.loadEventFired", on); clearTimeout(timer); resolve(true); }
    };
    cdp.on("Page.loadEventFired", on);
    const timer = setTimeout(() => resolve(false), Number(process.env.A11Y_AUDIT_RELOAD_TIMEOUT || 30000));
  });
  await cdp.send("Page.navigate", { url });
  if (!(await loaded)) {
    harnessFail("heading: the page never finished loading; the outline was never measured");
    return null;
  }
  // The deck has to be mounted before the probe reads it — the deck sections are the population.
  if (!mutation) await instrument.waitForDeck();
  // The onboarding overlay hides the deck behind it; a fresh navigation measured without a
  // dismissal sees only the wordmark and calls that "no deck section" (measured on fresh
  // servers, where the overlay wins the race against the probe).
  if (!mutation) { await dismissOnboarding(mod, cdp).catch(() => false); await instrument.waitForDeck(); await waitForDeckSections(mod, cdp); }
  const installed = await mod.evaluate(cdp, fs.readFileSync(src, "utf8"), 30000).catch(() => false);
  if (installed !== true) {
    harnessFail("heading: the probe did not install in the page — nothing was measured");
    return null;
  }
  const measured = await mod.evaluate(cdp, "window.__HEADING_OUTLINE__.measure()");
  const sections = (measured && measured.sections) || [];
  const unnamed = sections.filter((s) => !s.named);
  // The wordmark is the feed surface's one legitimate h1 (IntroCard, both layout variants), and a
  // status-surface headline (LoadingSlide, role=status) is the loading state the decision table keeps;
  // anything else at h1 is a card title the demotion failed to reach.
  const cardH1s = ((measured && measured.h1s) || [])
    .filter((h) => h && h.surface !== true && h.text !== "Riffle")
    .map((h) => h.text);
  const inspected = Number(measured && measured.inspected) || 0;
  // The graded line, from the probe's own return value — the e09s02 contract: a number printed only
  // when it is bad is a number that was never taken.
  report.say("heading: " + ((measured && measured.headings && measured.headings.length) || 0) +
    " heading(s), " + sections.length + " deck section(s), " + unnamed.length + " unnamed, " +
    cardH1s.length + " card <h1>(s)" +
    (mutation ? " — mutation run over " + process.env.A11Y_HEADING_FIXTURE : ""));
  if (inspected === 0) {
    harnessFail("heading: the probe measured no headings and no sections; a gate that measured " +
      "nothing exits 1, never clean");
    return null;
  }
  if (!mutation && sections.length === 0) {
    // A served feed page always renders deck sections; zero means the reader path never mounted or the
    // probe is blind. Same reasoning as the motion pass's zero-inspected arm.
    harnessFail("heading: no deck section on the served page; the outline gate cannot call that clean");
    return null;
  }
  if (unnamed.length === 0 && cardH1s.length === 0) return null;
  const rule = headingRule(unnamed, cardH1s);
  report.violation(rule);
  return rule;
};

// e08s02 — the no-drag rule. Same channel as motion/heading/hit-area: the gate measured correctly
// and a served surface lost its keyboard route, so the finding reaches the baseline, waivers and exit code.
const noDragRule = (findings) => ({
  id: "no-drag-surface",
  impact: "serious",
  description: "A swipe/scroll surface on the served page has no operable route without the wheel " +
    "or a touch gesture (WCAG 2.5.7 Dragging Movements, AA).",
  help: "Every swipe-only surface must keep a keyboard-operable route (WCAG 2.5.7, AA): footer " +
    "prev/next/skip controls for the deck carousel, the skip-to-next-topic control for vertical " +
    "nav, the ?/Escape round-trip for the help overlay, and the Enter/Space-activated poster " +
    "trigger for the media dialog (e08s02).",
  nodes: (findings || []).map((f) => ({
    target: f && f.surface ? f.surface : "surface",
    detail: (f && f.detail) || "no keyboard-operable route found",
  })),
});

// e08s02 — the no-drag pass. The story's premise is that keyboard operability ALREADY exists through
// controls; this pass is the assertion that turns it from assumed to demonstrated. Same three arms as
// the motion and heading passes: probe/install/load failure -> harness failure (exit 1); a page the
// probe can see but cannot clear -> a finding (exit 2); a probe that inspected nothing is never clean.
const gradeNoDrag = async (mod, cdp, instrument, feedUrl) => {
  // The fixture-driven gate tests serve static fixtures with no deck and no app; they grade the a11y
  // rules, not the surfaces, so they opt out explicitly — the same opt-out shape heading uses.
  if (process.env.A11Y_NODRAG_PROBE === "0") return null;
  const src = process.env.A11Y_NODRAG_SRC || "";
  if (!src || !fs.existsSync(src)) {
    harnessFail("A11Y_NODRAG_SRC is unset or missing; the no-drag surfaces would go unasserted");
    return null;
  }
  const mutation = process.env.A11Y_NODRAG_MUTATION === "1";
  let url = feedUrl;
  if (mutation) {
    // A11Y_NODRAG_MUTATION=1 grades the mutation fixture for this pass only: the gate's bite is proven
    // by executing the audit, not by prose — the same proof shape as A11Y_HEADING_MUTATION.
    const fixture = process.env.A11Y_NODRAG_FIXTURE || "";
    if (!fixture || !fs.existsSync(fixture)) {
      harnessFail("A11Y_NODRAG_MUTATION=1 but the mutation fixture is missing or unnamed (" +
        (fixture || "unset") + "); the gate cannot prove it bites against a page that does not exist");
      return null;
    }
    url = pathToFileURL(fixture).href;
  }
  // Interception off before navigating, for the same reason the motion and heading passes do it: a
  // paused Fetch domain would stall the navigation the pass exists to grade.
  await cdp.send("Fetch.disable").catch(() => { /* never enabled, or already off */ });
  const loaded = new Promise((resolve) => {
    const on = (params) => {
      if (!params || !params.errorText) { if (cdp.off) cdp.off("Page.loadEventFired", on); clearTimeout(timer); resolve(true); }
    };
    cdp.on("Page.loadEventFired", on);
    const timer = setTimeout(() => resolve(false), Number(process.env.A11Y_AUDIT_RELOAD_TIMEOUT || 30000));
  });
  await cdp.send("Page.navigate", { url });
  if (!(await loaded)) {
    harnessFail("no-drag: the page never finished loading; the surfaces were never asserted");
    return null;
  }
  // The deck has to be mounted before the probe reads it — the deck sections are one surface population.
  // The mutation fixture is static HTML with no app to mount.
  if (!mutation) await instrument.waitForDeck();
  // Same overlay reason as the heading pass: the deck sections are one surface population,
  // and the onboarding overlay hides them on a fresh navigation.
  if (!mutation) { await dismissOnboarding(mod, cdp).catch(() => false); await instrument.waitForDeck(); await waitForDeckSections(mod, cdp); }
  const installed = await mod.evaluate(cdp, fs.readFileSync(src, "utf8"), 30000).catch(() => false);
  if (installed !== true) {
    harnessFail("no-drag: the probe did not install in the page — nothing was asserted");
    return null;
  }
  const measured = await mod.evaluate(cdp, "window.__NO_DRAG__.measure()").catch(() => null);
  const inspected = Number(measured && measured.inspected) || 0;
  const operable = Number(measured && measured.operable) || 0;
  const findings = (measured && measured.findings) || [];
  // The graded line, from the probe's own return value — the e09s02 contract: a number printed only
  // when it is bad is a number that was never taken.
  report.say("no-drag: " + operable + "/" + inspected + " surface(s) asserted operable"
    + (findings.length ? " — " + findings.map((f) => f.surface).join(", ") + " red" : "")
    + (mutation ? " — mutation run over " + process.env.A11Y_NODRAG_FIXTURE : ""));
  if (!measured || inspected === 0) {
    harnessFail("no-drag: the probe inspected no surfaces; a gate that asserted nothing exits 1, never clean");
    return null;
  }
  if (!mutation && inspected < 3) {
    // A served feed page always presents the vertical-route and help assertions, plus >= 1 carousel
    // section (the deck is waited for); the media surface is the one inventory entry a page may
    // legitimately lack (no media cards / all imagery failed). Fewer than 3 assertions means the
    // probe is blind, not clean.
    harnessFail("no-drag: only " + inspected + " surface assertion(s) ran; a served page asserts the " +
      "vertical route, the help round-trip, and >= 1 deck section — the probe cannot call a page " +
      "it could not see clean");
    return null;
  }
  if (findings.length === 0) return null;
  const rule = noDragRule(findings);
  report.violation(rule);
  return rule;
};

// How many controls the hit-area probe measured on this viewport's 100% pass. Module scope because the
// zoom arm reads it after gradePage returned, and a value passed through five call sites would be a
// parameter nobody else uses. Reset per viewport by gradeHitTargets itself, which is the only writer.
let hitMeasured = 0;

// What the 100% pass produced for this viewport, read by the zoom arm. Same reason as `hitMeasured`: the
// arm runs after `gradePage`, and threading a value through four call sites to reach one reader is how a
// later edit forgets to pass it.
let currentGraded = null;

const gradeHitTargets = async (instrument) => {
  const res = await instrument.hitTargets();
  if (res.skipped || !res.report) {
    // An unmeasured population is reported as a harness failure, never as zero findings.
    harnessFail(`hit-area: ${res.skipped || "no report"} — ${res.error || "the gate cannot tell you the hit box here"}`);
    return;
  }
  const rep = res.report;
  report.say(
    `hit-area: ${rep.summary.measured} box(es) measured — ${rep.summary.belowWcag} below 24px, ` +
      `${rep.summary.belowHouse} below 44px — ${rep.summary.offViewport} off-viewport, ` +
      `${rep.summary.unmeasurable} unmeasurable`,
  );
  // Recorded for the zoom arm: "0 below 24px" over an empty population is not a held floor, and the arm
  // needs to know whether the 100% pass had controls to lose. See zoomContext.
  hitMeasured = rep.summary.measured;
  const short = rep.rows.filter((r) => r.belowFloor === true || r.status === "unmeasurable");
  // Reported through the finding channel, not as a harness failure. The gate's job is to say which control
  // misses which floor and by how much; a harness failure means we could not answer the question at all, and
  // conflating the two is how a real miss gets quietly re-labelled "the check is broken" the first time it
  // inconveniences someone. An unmeasurable control *is* both: it is a finding and it is named as such.
  if (!short.length) return null;
  const rule = hitAreaRule(short);
  report.violation(rule);
  return rule;
};

const reportBaselineState = (gradedRules) => {
  if (baseline.missing) {
    report.say("baseline named by A11Y_AUDIT_BASELINE does not exist: " + baseline.file +
      "; no finding is waived on this run");
  }
  for (const row of baseline.rows.filter((r) => r.projectWide)) {
    report.say("baseline row for " + row.rule + " is project-wide (Route " + row.route +
      "): that is a suppression, not a waiver, so it waives nothing");
  }
  for (const problem of baseline.problems) {
    report.say("baseline row unreadable (" + problem + "); it waives nothing");
  }
  for (const row of staleWaivers(baseline, { viewport: vp, route: auditRoute }, gradedRules)) {
    report.say("stale baseline row: " + row.rule + " on " + row.route +
      " was not reported this run; the finding it waives is gone, so delete the row");
  }
};

// Account for every surface this viewport promised, before the verdict line, because a summary that says
// "clean" above "the surface was never graded" reads like the gate contradicts itself. Returns the count
// the caller turns into a non-zero exit.
const reportRequiredSurfaces = (targetSpecs, landingTargets, drivenTargets) => {
  let ungraded = 0;
  for (const { label, selector, copy } of targetSpecs) {
    const rows = [].concat(drivenTargets, landingTargets).filter((r) => r.label === label);
    // Name the anchor the operator wrote, not the tag the harness invented: "no node matched
    // [data-a11y-anchor=...]" would describe the gate's own bookkeeping instead of the surface that moved.
    const anchor = copy ? 'text: "' + copy + '"' : selector;
    if (rows.some((r) => r.seen)) {
      report.say("" + label + " on screen");
      continue;
    }
    ungraded += 1;
    // Two different failures, and the reader has to know which one happened: a surface that exists but
    // never came on screen means the run failed to reach it, while a selector that matches nothing means
    // the markup moved — which is what happens the day e06 recolours the flagship hint out of the class
    // string this target is addressed by.
    const why = rows.some((r) => r.state === "hidden")
      ? 'its node exists but never came on screen, even after driving and scrolling'
      : copy
        // Copy moved, so what the reader is shown changed. That is a different remedy from a class rename
        // and the line has to say which one the operator is looking at.
        ? 'no text on this page carried this copy; the words the reader is shown have changed'
        : 'no node on this page matched its selector; the markup it names has moved';
    report.say("required surface not graded: " + label + " — " + why + " (anchor " + anchor + ")");
  }
  return ungraded;
};

// Every node this instrument measured says so, pass or fail, with its number. A run that goes quiet when
// the number is good is indistinguishable from a run that never took the number, which is how a 3.02:1
// flagship hint sat behind a green gate for a whole release cycle.
const reportMeasuredContrast = (contrast, when) => {
  for (const row of [].concat(contrast.graded, contrast.violations)) {
    report.say("contrast graded from pixels" +
      (when ? " in the " + when : "") +
      (row.source === "named-target" ? " for a named surface" : " where axe could not resolve a ground") +
      ": " + row.target + " measured " + row.ratio.toFixed(2) + ":1 (floor " + row.floor + ":1), ink " +
      row.ink + " on ground " + row.ground);
  }
};

// The drive is the part of this run the reader never sees, so the report names the axis, the number of
// presses, why it stopped, and whether any slide was graded mid-traversal. "none" is not the name of an
// input axis; say that nothing was driven rather than printing the sentinel as if it were a key.
const reportDrive = (drive) => {
  if (!drive.drove) {
    report.say((drive.axis === "none" ? "nothing was driven on this page" : drive.axis + " not driven") +
      ": " + drive.reason + "; lazy-mounted cards beyond the first were not graded");
    return;
  }
  report.say("drove the " + drive.axis +
    (drive.axis === "column" ? " downward" : "") + " " + drive.presses + " press(es) — " +
    drive.stoppedBecause + (drive.dismissedOnboarding ? ", after dismissing onboarding" : "") +
    (drive.snapshots ? " — graded " + drive.snapshots + " slide(s) mid-traversal"
      : " — graded at the ends of the traversal only"));
};

const gradePage = async (instrument, mod, cdp, targetSpecs) => {
  const scans = await scanPagePair(instrument, mod, cdp, (snapshot, resolveTargets) =>
    driveFeed(mod, cdp, targetSpecs, snapshot, resolveTargets), targetSpecs);
  if (scans === null) return null;
  const { landing, landingTargets, drive, driven, drivenTargets, hitArea } = scans;
  const verdict = {
    violations: mergeViolations(landing.violations, driven && driven.violations),
    incomplete: (driven && driven.incomplete) || landing.incomplete,
    // The two scans see different slides, so a rule's coverage is the best each scan managed, not the last.
    passes: mergePasses(landing.passes, driven && driven.passes),
  };
  // Prefer the driven snapshot for on-screen anchors: the reader reached that state by using the app, so
  // it is the state the flagship surface exists to serve. Landing still counts for a viewport with no deck.
  const targets = collectContrastTargets(landing, driven, landingTargets, drivenTargets);
  const contrast = await instrument.gradeContrast([...targets.wanted.values()], targets.onScreen);
  if (contrast.violations.length > 0) verdict.violations.push(contrastViolation(contrast.violations));
  // Measured hit boxes join the same verdict as axe and the contrast oracle, so a floor miss fails the run
  // through the normal path — baseline, waivers and all — instead of a side channel that can be ignored.
  if (hitArea && hitArea.length > 0) verdict.violations.push(hitAreaRule(hitArea));
  reportMeasuredContrast(contrast);
  return { verdict, contrast, drive, hitArea, hitMeasured, landingTargets, drivenTargets };
};

// The degraded pass: the one surface class no gesture reaches, graded while the poster request is killed,
// then the page is put back. Announced before any verdict, because a fallback reached by luck and a
// fallback reached on purpose look identical in the report unless the run says what it killed — and the
// counter is read here, after the lazy card mounted, not at navigation.
const gradeDegradedPass = async (mod, cdp, instrument, page, degradedSpecs, restoreUrl) => {
  if (degradedSpecs.length === 0) return { ungraded: 0, contrast: null };
  if (interceptionPatterns.length === 0) {
    for (const spec of degradedSpecs) {
      report.say("required surface not graded: " + spec.label + " — it exists only while image requests are" +
        " killed, and this run did not enable interception (A11Y_AUDIT_FAIL_IMAGE_URLS is empty)");
    }
    return { ungraded: degradedSpecs.length, contrast: null };
  }
  await instrument.waitForDeck();
  // The panel is a *reaction*: the poster request has to fail, the viewer has to retry at the raw URL, and
  // that has to fail too. All of it happens after the deck mounts, so the first read of the page can land
  // before there is anything to see. Waiting on the copy is bounded and cheap, and it is the difference
  // between a pass that measures and a pass that reports a surface it never gave itself time to reach —
  // which is what made this run fail one time in three with "no text on this page carried this copy".
  let rows = await instrument.readTargets(degradedSpecs);
  const waitMs = Number(process.env.A11Y_AUDIT_DEGRADED_WAIT_MS || 4000);
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && !rows.some((r) => r.seen)) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    rows = await instrument.readTargets(degradedSpecs);
  }
  const seen = new Map(rows.filter((r) => r.seen).map((r) => [r.label, r]));
  // Read, then drive. The fallback sits on a media card, and at 1280x800 the row the feed opens on is the
  // intro card, so a pass that only looked where the page happened to open reported "exists but never came
  // on screen" for a surface the reader reaches on the second press. The drive is what makes the claim about
  // a whole feed rather than about one screenshot.
  if (seen.size < degradedSpecs.length) {
    const snapshot = async () => {
      for (const r of await instrument.readTargets(degradedSpecs)) {
        if (r.seen && !seen.has(r.label)) seen.set(r.label, r);
      }
      return seen.size === degradedSpecs.length;
    };
    await driveFeed(mod, cdp, degradedSpecs, snapshot, () => instrument.readTargets(degradedSpecs));
  }
  // Grade from whatever is mounted when the pass ends, plus anything still on screen from the traversal: a
  // degraded card the drive passed through unmounts behind it, and pixels can only be diffed live.
  for (const r of await instrument.readTargets(degradedSpecs)) {
    if (r.seen) seen.set(r.label, r);
  }
  const measurable = [];
  for (const row of seen.values()) {
    const still = await instrument.readTargets([{ label: row.label, selector: row.selector, copy: row.copy }]);
    if (still.some((r) => r.seen)) measurable.push(row.selector);
  }
  const contrast = measurable.length > 0 ? await instrument.gradeContrast([], new Set(measurable)) : null;
  // Both counts are printed, because a degraded pass that killed images *and* let the failure report
  // through would have mutated the feed it is grading, and the log is the only place that distinction
  // survives the run.
  report.say("image interception: " + page.intercepted + " aborted for " + interceptionPatterns.length +
    " pattern(s): " + failImageSubstrings.join(", ") +
    " — " + page.silenced + " state-mutating request(s) silenced (" + AUDIT_STATE_MUTATING_PATHS.join(", ") + ")");
  const ungraded = reportRequiredSurfaces(degradedSpecs, rows, [...seen.values()]);
  // Back to the page the operator named before anything else is graded: the degraded pass may have been
  // pinned to one deep-linked card, and the ordinary pass must judge the feed, not that card.
  if (restoreUrl) process.env.A11Y_AUDIT_URL = restoreUrl;
  if (!(await instrument.reloadWithoutInterception())) {
    harnessFail("the ordinary pass came back without axe or the contrast oracle; nothing after the degraded"
      + " pass would be graded, so this run reports nothing");
    return { ungraded: -1, contrast: null };
  }
  return { ungraded, contrast };
};

// story: e06s02 task 4 — the frozen control set. The declared controls are promised on the *pinned*
// card, so this pass deep-links to it, reads the hit-area probe, and demands an exact-label measured row
// for every declaration. Exact, because the set was frozen from measured labels: a substring match would
// pass a near miss, and the promise would then cover controls nobody verified. Returns the number of
// controls that went unmeasured (folded into the ungraded count, so a miss exits 1 through the normal
// path), or -1 when the run must stop rather than report.
const checkRequiredControls = async (mod, cdp, instrument) => {
  const specs = parseRequiredControls(splitRequiredControls(process.env.A11Y_REQUIRED_CONTROLS), vp);
  if (specs.length === 0) return 0;
  const feedUrl = process.env.A11Y_AUDIT_URL;
  const pinnedUrl = degradedTargetUrl(feedUrl, process.env.A11Y_AUDIT_FALLBACK_CARD);
  // The control set is frozen against one pinned card. Checking it against whatever deck the feed
  // happens to serve would make the promise random, so a declaration without a pinned card is a
  // harness failure, never a quiet skip.
  if (!pinnedUrl) {
    harnessFail("A11Y_REQUIRED_CONTROLS is declared but no card is pinned (A11Y_AUDIT_FALLBACK_CARD is empty); "
      + "the controls are promised on one pinned card, and a random deck cannot prove them");
    return -1;
  }
  process.env.A11Y_AUDIT_URL = pinnedUrl;
  await cdp.send("Page.navigate", { url: pinnedUrl });
  await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "pinned card");
  await instrument.waitForDeck();
  // A raw Page.navigate replaces the document, and with it the installed probe. ensureInstrumented is
  // the same prove-and-reinstall path every other pass rides, so the hit-area probe is there to read.
  await instrument.ensureInstrumented();
  const res = await instrument.hitTargets();
  if (res.skipped || !res.report) {
    harnessFail("required controls: the hit-area probe could not run on the pinned card — "
      + (res.error || res.skipped || "no report"));
    return -1;
  }
  // A declaration is promised on the pinned *card*, not on the slide the deep link lands on. The deck
  // virtualises (TopicRow mounts one slide either side of the active index) and the media pane is only
  // on some slides, so a probe of the initial fold reports a control that exists two presses away as
  // "no probe row with this exact label" — the desktop Voynich failure in CI run 52121417246, where
  // mobile happened to land on a media slide and desktop did not. So accumulate measured rows across a
  // real traversal of the pinned card, the same way the degraded pass accumulates its surface: a label
  // counts once any press leaves it measured, and the traversal does not stop early.
  const measuredLabels = new Set();
  // collect returns the raw rows it just read, because a missing label can be present on the page but
  // not yet counted: the probe grades the fold, so a control mounted on the adjacent slide reads
  // "off-viewport" until something scrolls it in. Callers that can still move the page need those
  // rows to know the control is here, just not yet measured.
  const collect = (r) => {
    const rows = (r && r.report && r.report.rows) || [];
    for (const row of rows) {
      if (row.status === "measured") measuredLabels.add(row.label);
    }
    return rows;
  };
  const missingLabels = () => missingNow().flatMap((s) => s.labels || [s.label]);
  const scrollMissingIntoView = async () => {
    await mod.evaluate(cdp, `(() => {
      const labels = ${JSON.stringify(missingLabels())};
      for (const el of document.querySelectorAll('button, a, [role="button"], img[tabindex], [tabindex]')) {
        const name = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (labels.includes(name)) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      }
      return true;
    })()`, 10_000).catch(() => false);
  };
  // The hit-area probe refuses invisible controls (computed opacity 0), and the media
  // control is exactly that until its image loads: it renders `loading="lazy"` while its
  // slide is inactive and `opacity-0` until `onLoad` fires, then fades in over 500ms.
  // Scrolling it into view and probing after a fixed 500ms therefore races the network —
  // on a slow runner the drive finished with the image still unloaded, no probe row was
  // ever produced, and the mid-drive re-probe never even saw an off-viewport row to
  // act on (CI runs 52117309433, 52193834150, 52354932789). Wait for the located
  // element itself to be loaded and visible, bounded, instead of guessing a settle.
  const waitForControlReady = async (budgetMs = 4000) => {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline && missingNow().length > 0) {
      const ready = await mod.evaluate(cdp, `(() => {
        const labels = ${JSON.stringify(missingLabels())};
        for (const el of document.querySelectorAll('button, a, [role="button"], img[tabindex], [tabindex]')) {
          const name = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!labels.includes(name)) continue;
          if (el.tagName === 'IMG' && !(el.complete && el.naturalWidth > 0)) return false;
          if (Number(getComputedStyle(el).opacity) <= 0) return false;
        }
        return true;
      })()`, 10_000).catch(() => false);
      if (ready) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  collect(res);
  const missingNow = () => specs.filter((s) => !(s.labels || [s.label]).some((l) => measuredLabels.has(l)));
  // The pinned card's media pane mounts as its media loads, so the first probe read can land before the
  // image control exists — measured with and without a settle, the population differs. Poll until every
  // declared label is measured or the deadline passes, the same bounded shape the degraded pass uses:
  // a label that never appears still fails through the normal missing path, and the deadline makes the
  // wait a number instead of a guess at how long a phone takes. This poll runs *before* the traversal
  // as well as after it: driving first scrolls the landing slide out of the viewport before its media
  // has finished loading, which is exactly how the desktop run lost the Voynich control it had on
  // screen at rest. Presence first, probe second: the hit probe returns an empty population on the
  // first read even when the control is already in the DOM (measured locally: rows=[] at t=0,
  // measured at t=500ms), and the media pane mounts only as its media loads — on a slow runner that
  // is well past an 8s deadline. So each poll scrolls a missing control that is already in the DOM
  // into the fold the probe grades (the media control is a tabbable img, not a button), then probes.
  // One re-navigation if a label is still absent after half the deadline: a fresh mount restarts the
  // media load instead of polling a document that never got one. A label counts once any probe
  // leaves it measured — accumulation, not the latest snapshot — so driving away from a slide the
  // control was measured on cannot un-measure it.
  const waitMs = Number(process.env.A11Y_AUDIT_REQUIRED_WAIT_MS || 30000);
  let renavigated = false;
  const pollMissing = async (budgetMs) => {
    const deadline = Date.now() + budgetMs;
    while (Date.now() < deadline && missingNow().length > 0) {
      if (!renavigated && Date.now() > deadline - budgetMs / 2) {
        renavigated = true;
        await cdp.send("Page.navigate", { url: pinnedUrl });
        await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "pinned card");
        await instrument.waitForDeck();
        await instrument.ensureInstrumented();
        continue;
      }
      await scrollMissingIntoView();
      await waitForControlReady();
      collect(await instrument.hitTargets().catch(() => null));
    }
  };
  await pollMissing(waitMs);
  // Drive, then poll — up to two passes. One pass can end with the deck parked on its last slide while
  // the media pane that holds a missing control is virtualised away, and the post-drive poll then
  // probes a document that no longer contains the control. A second drive resets to the first slide and
  // re-traverses, so the control gets a second chance to mount, load, and be probed where it lives.
  for (let attempt = 0; attempt < 2 && missingNow().length > 0; attempt += 1) {
    // Fresh document per pass: the viewer's imageFailed latches after the proxy and raw loads both
    // error, and a transient failure during a previous pass would otherwise keep the control
    // unmounted for every later probe of the same document.
    await cdp.send("Page.navigate", { url: pinnedUrl });
    await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "pinned card");
    await instrument.waitForDeck();
    await instrument.ensureInstrumented();
    // waitForDeck waits for the .snap-x element, not for it to have travel:
    // the pinned page can report max=0 on both axes while lazy topics and
    // slides are still laying out, and a drive that finds no travel returns
    // with no axes and never probes. Wait for real travel before driving,
    // rather than judging the pinned card on a page that had not laid out.
    const waitForTravel = async () => {
      const deadline = Date.now() + Number(process.env.A11Y_AUDIT_TRAVEL_TIMEOUT || 20000);
      while (Date.now() < deadline) {
        const deck = await mod.evaluate(cdp, DECK_PROBE).catch(() => null);
        if (deck && deck.max > 0) return true;
        const column = await mod.evaluate(cdp, COLUMN_PROBE + "()").catch(() => null);
        if (column && column.max > 0) return true;
        await new Promise((r) => setTimeout(r, 500));
      }
      return false;
    };
    await waitForTravel();
    const drivePinned = () => driveFeed(mod, cdp, [], async () => {
      const probeRes = await instrument.hitTargets().catch(() => null);
      if (process.env.A11Y_AUDIT_TRACE) process.stderr.write(
        "a11y trace: required-probe missing=" + missingNow().map((s) => s.label).join(" | ") +
        " voynich-row=" + JSON.stringify(((probeRes && probeRes.report && probeRes.report.rows) || []).filter((r) => r.label.includes("Voynich"))) + "\n");
      collect(probeRes);
      // The deck virtualises, so a slide is in the DOM for only a couple of presses. A missing label
      // that is in the document *now* will be unmounted by the next press: scroll it into the fold
      // and re-probe before the drive moves on, rather than hoping a later poll finds it still
      // mounted. CI run 52193834150 lost the Voynich control exactly here — mobile landed on a
      // media slide and measured it at rest; desktop saw it only off-viewport during the traversal
      // and the post-drive poll probed a document that no longer contained it.
      // Two presence signals, either sufficient: a probe row carrying a missing label (the probe
      // just proved it is in the document, off-viewport or not yet measurable), or a DOM check for
      // a control the probe refused entirely (the media img is opacity-0 until its image loads, so
      // on a slow runner it can produce no row at all). The DOM check alone is not enough — it
      // returned false for two seconds straight while the img was mounted, because the virtualised
      // slide is being re-rendered during the smooth scroll the probe was taken in.
      const probeRows = (probeRes && probeRes.report && probeRes.report.rows) || [];
      const seenInProbe = probeRows.some((r) => missingLabels().includes(r.label));
      const presentNow = missingNow().length > 0 && await mod.evaluate(cdp, `(() => {
        const labels = ${JSON.stringify(missingLabels())};
        for (const el of document.querySelectorAll('button, a, [role="button"], img[tabindex], [tabindex]')) {
          const name = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (labels.includes(name)) return true;
        }
        return false;
      })()`, 10_000).catch(() => false);
      if (process.env.A11Y_AUDIT_TRACE) process.stderr.write("a11y trace: required-presentNow=" + presentNow + " seenInProbe=" + seenInProbe + "\n");
      if (presentNow || seenInProbe) {
        await scrollMissingIntoView();
        await waitForControlReady();
        const reProbe = await instrument.hitTargets().catch(() => null);
        if (process.env.A11Y_AUDIT_TRACE) process.stderr.write(
          "a11y trace: required-reprobe voynich-row=" + JSON.stringify(((reProbe && reProbe.report && reProbe.report.rows) || []).filter((r) => r.label.includes("Voynich"))) + "\n");
        collect(reProbe);
      }
      return missingNow().length === 0;
    }, async () => []);
    let drove = await drivePinned();
    if (process.env.A11Y_AUDIT_TRACE) process.stderr.write("a11y trace: required-drive " + JSON.stringify({ drove: drove.drove, presses: drove.presses, axis: drove.axis, reason: drove.reason, stoppedBecause: drove.stoppedBecause }) + "\n");
    if (!drove.drove && drove.presses === 0 && missingNow().length > 0) {
      await new Promise((r) => setTimeout(r, 1000));
      drove = await drivePinned();
      if (process.env.A11Y_AUDIT_TRACE) process.stderr.write("a11y trace: required-drive-retry " + JSON.stringify({ drove: drove.drove, presses: drove.presses, axis: drove.axis, reason: drove.reason, stoppedBecause: drove.stoppedBecause }) + "\n");
    }
    await pollMissing(waitMs / 2);
  }
  const missing = missingNow();
  for (const spec of specs) {
    if (missing.includes(spec)) {
      report.say("required control not measured: " + spec.label +
        " — no probe row with this exact label on the pinned card page");
    } else {
      report.say(spec.label + " measured");
    }
  }
  // The present summary is the line the story verify greps, and it is printed only when every declared
  // control was measured: a summary that counts a miss as present is the shape a lying arm reports.
  report.say("required controls: " + specs.length + " declared, " +
    (missing.length === 0 ? specs.length + " present" : missing.length + " not measured") + " at " + vp);
  // Back to the feed the operator named before anything else is graded — the pinned card is not the
  // surface the ordinary pass exists to judge. The reload reinstalls every instrument, so the graded
  // pass that follows is not grading a bare document.
  process.env.A11Y_AUDIT_URL = feedUrl;
  if (!(await instrument.reloadWithoutInterception())) {
    harnessFail("the run came back from the pinned card without axe or the contrast oracle; nothing after "
      + "the required-control pass would be graded, so this run reports nothing");
    return -1;
  }
  return missing.length;
};

const stage = async (name, fn) => {
  const t0 = Date.now();
  try { return await fn(); } finally {
    if (process.env.A11Y_AUDIT_TIMING) process.stderr.write(`a11y timing: ${name} ${Date.now() - t0}ms\n`);
  }
};

const main = async () => {
  const mod = await loadResolver();
  const feedUrl = process.env.A11Y_AUDIT_URL;
  let launched = null;
  let cdp = null;
  try {
    // Split before the browser launches: interception is only worth enabling for a viewport that actually
    // declared a surface behind it, and enabling it for the whole run is what made the phone pass stop
    // advancing the deck — killing a poster changes the page every other surface is graded on.
    const allSpecs = parseTargetSpecs(splitList(process.env.A11Y_AUDIT_TARGETS), vp);
    const degradedSpecs = allSpecs.filter((s) => s.degraded);
    const targetSpecs = allSpecs.filter((s) => !s.degraded);
    // Point the degraded pass at one card, the same way the summary hint is pinned. A feed whose order is
    // randomised cannot be trusted to put an image card where a traversal will reach it: the same
    // registration passed at 390x844 on one run and reported "1 required surface went ungraded" on the next.
    // The ordinary pass goes back to the URL the operator asked for before it reloads.
    const degradedUrl = degradedTargetUrl(process.env.A11Y_AUDIT_URL, process.env.A11Y_AUDIT_FALLBACK_CARD);
    if (degradedSpecs.length > 0 && degradedUrl) process.env.A11Y_AUDIT_URL = degradedUrl;
    // The degraded pass kills images, which makes the viewer report the failure to a server that then
    // rewrites the pool it is grading. Both halves are wired here: the request class is paused, and the
    // paused URL is answered with a 204 instead of a failure, so the degraded branch runs locally while
    // nothing reaches the store.
    // Every pass is covered, not just the degraded one: the ordinary drive presses NEXT, SAVE and the media
    // controls on a live feed, and each of those writes server-side state the next pass reads back.
    const page = await stage('openPage', () => openPage(mod, Number(process.env.A11Y_AUDIT_CDP_PORT),
      Number(process.env.A11Y_AUDIT_WIDTH), Number(process.env.A11Y_AUDIT_HEIGHT),
      (degradedSpecs.length > 0 ? interceptionPatterns : []).concat(stateMutatingPatterns()),
      AUDIT_STATE_MUTATING_PATHS));
    launched = page.launched;
    cdp = page.cdp;
    const instrument = createInstrument({ mod, cdp, fail: harnessFail });
    if (!(await instrument.installOracle())) return;
    const degraded = await stage('degraded', () => gradeDegradedPass(mod, cdp, instrument, page, degradedSpecs, feedUrl));
    // The frozen control set is judged on the pinned card before the ordinary pass, which puts the feed
    // back; a control that went unmeasured joins the ungraded count and exits 1 through the normal path.
    const requiredMissing = await stage('required-controls', () => checkRequiredControls(mod, cdp, instrument));
    if (requiredMissing < 0) return;
    const graded = await stage('gradePage', () => gradePage(instrument, mod, cdp, targetSpecs));
    if (graded === null) return;
    const { verdict, contrast, drive } = graded;
    verdict.violations = [].concat(verdict.violations, degraded.contrast ? degraded.contrast.violations : []);
    // The degraded pass measures the fallback's text and button, and until now only its *failures* reached
    // the report. A number that is printed only when it is bad is indistinguishable from a number that was
    // never taken, which is the rule this whole reporter exists to enforce.
    if (degraded.contrast) reportMeasuredContrast(degraded.contrast, "degraded media state");
    // Zoom runs last among the passes over the driven page: it scales the composited page and drives the
    // feed again, so anything graded after it would be measured over a page a reader had pinched. Its
    // finding joins the same verdict list, which is what makes the baseline row's disappearance a fact the
    // gate reports rather than an edit.
    currentGraded = graded;
    const zoom = await stage('zoom', () => gradeZoom(instrument, mod, cdp));
    if (zoom) verdict.violations.push(zoom);
    // e09s02 — the motion pass grades the rendered page under emulated reduced motion. It runs after zoom
    // because it reloads the page: the fresh document under emulation is the surface the pass exists to
    // judge, no pinch survives the reload, and no pass is graded on it afterwards. Its finding joins the
    // same verdict list, so the gate's bite reaches the baseline and the exit code like every other rule.
    const motion = await stage('motion', () => gradeMotion(mod, cdp, instrument, feedUrl));
    if (motion) verdict.violations.push(motion);
    // e08s01 — the heading pass grades the rendered global outline on its own fresh navigation. It runs
    // after motion because motion leaves `prefers-reduced-motion` emulated on the target and reloads
    // the page; the heading pass reloads again and grades the outline, which reduced motion does not
    // change. Its finding joins the same verdict list.
    const heading = await stage('heading', () => gradeHeadingOutline(mod, cdp, instrument, feedUrl));
    if (heading) verdict.violations.push(heading);
    // e08s02 — the no-drag pass asserts the pointer-free route on its own fresh navigation, after the
    // heading pass: it dispatches keys (the ? / Escape round-trip opens and closes the help overlay),
    // so it must never run over a page another pass is mid-drive on. Its finding joins the same verdict.
    const noDrag = await stage('no-drag', () => gradeNoDrag(mod, cdp, instrument, feedUrl));
    if (noDrag) verdict.violations.push(noDrag);
    reportBaselineState(new Set(verdict.violations.map((v) => v.id)));
    const ungraded = degraded.ungraded + (requiredMissing > 0 ? requiredMissing : 0) +
      reportRequiredSurfaces(targetSpecs, graded.landingTargets, graded.drivenTargets);
    let status = report.verdict({
      violations: verdict.violations,
      incomplete: verdict.incomplete,
      passes: verdict.passes,
      unresolved: [].concat(contrast.unresolved, degraded.contrast ? degraded.contrast.unresolved : []),
      oracleRan: contrast.graded.length + contrast.violations.length + contrast.unresolved.length > 0,
    });
    reportDrive(drive);
    // A surface the run promised to grade and did not makes the run incomplete, not clean.
    if (status === 0 && ungraded > 0) {
      report.say("" + ungraded + " required surface(s) went ungraded; this run judged nothing" +
        " about them, so it cannot report clean");
      status = 1;
    }
    process.exitCode = sawHarnessFailure ? 1 : status;
  } catch (err) {
    harnessFail(String((err && err.message) || err));
  } finally {
    if (cdp) { try { cdp.close(); } catch { /* already gone */ } }
    if (launched) { try { mod.killChrome(launched); } catch { /* already gone */ } }
  }
};
await main();
