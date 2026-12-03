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
import { pathToFileURL } from "node:url";
import { loadBaseline, staleWaivers } from "./a11y-baseline.mjs";
import { createReporter } from "./a11y-report.mjs";
import { driveFeed } from "./a11y-drive.mjs";
import { createInstrument, mergePasses, mergeViolations, openPage } from "./a11y-instrument.mjs";
import { contrastViolation, collectContrastTargets, degradedTargetUrl, parseTargetSpecs, seenSelectors } from "./a11y-surface.mjs";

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
const scanPagePair = async (instrument, runDrive, targetSpecs) => {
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
  if (!snapshots.length && !drive.drove && !revealed) return { landing, landingTargets, drive, driven: null, drivenTargets, snapshots };
  driven = snapshots.reduce((acc, scan) => (acc ? {
    violations: mergeViolations(acc.violations, scan.violations),
    passes: mergePasses(acc.passes, scan.passes),
    incomplete: acc.incomplete || scan.incomplete,
    unresolvedContrast: [].concat(acc.unresolvedContrast || [], scan.unresolvedContrast || []),
  } : scan), null);
  if (snapshots.length && driven === null) return null;
  return { landing, landingTargets, drive, driven, drivenTargets, snapshots };
};

// Say what the record itself looks like, before the verdict line, so a green run cannot be read as "the
// baseline is fine" when the baseline is missing, malformed, or holding rows that waive nothing.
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
const reportMeasuredContrast = (contrast) => {
  for (const row of [].concat(contrast.graded, contrast.violations)) {
    report.say("contrast graded from pixels" +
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
  const scans = await scanPagePair(instrument, (snapshot, resolveTargets) =>
    driveFeed(mod, cdp, targetSpecs, snapshot, resolveTargets), targetSpecs);
  if (scans === null) return null;
  const { landing, landingTargets, drive, driven, drivenTargets } = scans;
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
  reportMeasuredContrast(contrast);
  return { verdict, contrast, drive, landingTargets, drivenTargets };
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
  const rows = await instrument.readTargets(degradedSpecs);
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
  report.say("image interception: " + page.intercepted + " aborted for " + interceptionPatterns.length +
    " pattern(s): " + failImageSubstrings.join(", "));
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
    const page = await openPage(mod, Number(process.env.A11Y_AUDIT_CDP_PORT),
      Number(process.env.A11Y_AUDIT_WIDTH), Number(process.env.A11Y_AUDIT_HEIGHT),
      degradedSpecs.length > 0 ? interceptionPatterns : []);
    launched = page.launched;
    cdp = page.cdp;
    const instrument = createInstrument({ mod, cdp, fail: harnessFail });
    if (!(await instrument.installOracle())) return;
    const degraded = await gradeDegradedPass(mod, cdp, instrument, page, degradedSpecs, feedUrl);
    const graded = await gradePage(instrument, mod, cdp, targetSpecs);
    if (graded === null) return;
    const { verdict, contrast, drive } = graded;
    verdict.violations = [].concat(verdict.violations, degraded.contrast ? degraded.contrast.violations : []);
    reportBaselineState(new Set(verdict.violations.map((v) => v.id)));
      const ungraded = degraded.ungraded +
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
