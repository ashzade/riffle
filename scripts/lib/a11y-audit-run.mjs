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

// The words matter: a run that graded nothing must never be described as clean, and the operator has
// to learn which instrument went missing.
const harnessFail = (why) => {
  report.say("harness failure: " + why);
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

// A named surface the reader meets at any point in the run has been met. Prefer the driven row's selector
// when both snapshots saw it — the driven state is the one the reader ends in — but a slide that
// virtualises out on the way there was still measured, and saying otherwise would be a false alarm.
const seenSelectors = (rows) => {
  const byLabel = new Map();
  for (const row of rows) if (row.seen && !byLabel.has(row.label)) byLabel.set(row.label, row.selector);
  return [...byLabel.values()];
};

const splitList = (value) => (value || "").split(",").map((s) => s.trim()).filter(Boolean);

// A target is declared `label=selector`, or `label@390x844=selector` when the surface only exists at one
// size. The keyboard hint behind the flagship contrast promise is wide-layout markup — SummaryCard returns
// a different tree on a phone — so one cross-viewport selector asked the mobile run to grade a node the
// product never renders there.
const parseTargetSpecs = (specs, viewport) => {
  const parsed = [];
  for (const spec of specs) {
    const eq = spec.indexOf("=");
    if (eq < 1) continue;
    const head = spec.slice(0, eq);
    const at = head.indexOf("@");
    const label = at < 1 ? head : head.slice(0, at);
    const scope = at < 1 ? "" : head.slice(at + 1);
    if (scope && scope !== viewport) continue;
    const value = spec.slice(eq + 1).trim();
    if (!label || !value) continue;
    // `text:` addresses the surface by its copy. A class anchor is a handle e06 is paid to repaint, and
    // when it does, the gate quietly stops grading the surface it exists to protect.
    parsed.push(value.indexOf("text:") === 0
      ? { label, selector: null, copy: value.slice(5).trim() }
      : { label, selector: value });
  }
  return parsed;
};

// Rules whose pass counts the report names, as opposed to only the rules that failed. `target-size` is here
// because ADR-0001 obligation 8 says the product's targets pass "on an unenforced convention": the record
// has to say how many were measured, or e06 inherits the assumption instead of the number.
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

const main = async () => {
  const mod = await loadResolver();
  let launched = null;
  let cdp = null;
  try {
    const page = await openPage(mod, Number(process.env.A11Y_AUDIT_CDP_PORT),
      Number(process.env.A11Y_AUDIT_WIDTH), Number(process.env.A11Y_AUDIT_HEIGHT));
    launched = page.launched;
    cdp = page.cdp;
    const instrument = createInstrument({ mod, cdp, fail: harnessFail });
    if (!(await instrument.installOracle())) return;
    const targetSpecs = parseTargetSpecs(splitList(process.env.A11Y_AUDIT_TARGETS), vp);
    const scans = await scanPagePair(instrument, (snapshot, resolveTargets) =>
      driveFeed(mod, cdp, targetSpecs, snapshot, resolveTargets), targetSpecs);
    if (scans === null) return;
    const { landing, landingTargets, drive, driven, drivenTargets } = scans;

    const verdict = {
      violations: mergeViolations(landing.violations, driven && driven.violations),
      incomplete: (driven && driven.incomplete) || landing.incomplete,
      // The two scans see different slides, so a rule's coverage is the best each scan managed, not the last.
      passes: mergePasses(landing.passes, driven && driven.passes),
    };

    // The oracle grades the union of nodes axe declined in either scan, deduped by selector, plus every
    // named surface that is actually on screen. That second list is not redundant with the first: axe
    // silently omits off-viewport text and text whose colour it cannot parse, so the flagship hint can sit
    // in none of its buckets while remaining the most important thing this gate is supposed to measure.
    const wanted = new Map();
    for (const node of [].concat(landing.unresolvedContrast || [], (driven && driven.unresolvedContrast) || [])) {
      if (node.target && !wanted.has(node.target)) wanted.set(node.target, node);
    }
    // Prefer the driven snapshot: the reader reached that state by using the app, so it is the state the
    // flagship surface exists to serve. The landing snapshot still counts for a viewport with no deck.
    const onScreen = seenSelectors([].concat(landingTargets || [], drivenTargets || []));
    const contrast = await instrument.gradeContrast([...wanted.values()], onScreen);

    if (contrast.violations.length > 0) {
      verdict.violations.push({
        id: "color-contrast",
        impact: "serious",
        help: "Text must meet minimum contrast against the background actually painted behind it",
        nodes: contrast.violations.map((row) => ({
          target: row.target,
          detail: "measured " + row.ratio.toFixed(2) + ":1 (floor " + row.floor + ":1) — ink " + row.ink +
            " on ground " + row.ground + " across " + row.inkPixels + " glyph pixel(s); " +
            (row.source === "named-target"
              ? "the gate measures named surfaces from pixels whatever axe reported"
              : "axe could not resolve this background"),
        })),
      });
    }

    // Every node this instrument measured says so, pass or fail, with its number. A run that goes quiet
    // when the number is good is indistinguishable from a run that never took the number, which is how a
    // 3.02:1 flagship hint sat behind a green gate for a whole release cycle.
    for (const row of [].concat(contrast.graded, contrast.violations)) {
      report.say("contrast graded from pixels" +
        (row.source === "named-target" ? " for a named surface" : " where axe could not resolve a ground") +
        ": " + row.target + " measured " + row.ratio.toFixed(2) + ":1 (floor " + row.floor + ":1), ink " +
        row.ink + " on ground " + row.ground);
    }
    reportBaselineState(new Set(verdict.violations.map((v) => v.id)));
    const ungraded = reportRequiredSurfaces(targetSpecs, landingTargets, drivenTargets);

    let status = report.verdict({
      violations: verdict.violations,
      incomplete: verdict.incomplete,
      passes: verdict.passes,
      unresolved: contrast.unresolved,
      oracleRan: contrast.graded.length + contrast.violations.length + contrast.unresolved.length > 0,
    });

    if (!drive.drove) {
      // "none" is not the name of an input axis; say that nothing was driven at all rather than printing
      // the sentinel as if it were a key the reader could have pressed.
      report.say((drive.axis === "none" ? "nothing was driven on this page" : drive.axis + " not driven") +
        ": " + drive.reason + "; lazy-mounted cards beyond the first were not graded");
    } else {
      report.say("drove the " + drive.axis +
        (drive.axis === "column" ? " downward" : "") + " " + drive.presses + " press(es) — " +
        drive.stoppedBecause + (drive.dismissedOnboarding ? ", after dismissing onboarding" : "") +
        // Grading mid-traversal is the only way a virtualised slide gets measured at all, so a run that did
        // it says so; a run that graded only from the ends of the traversal says that too.
        (drive.snapshots ? " — graded " + drive.snapshots + " slide(s) mid-traversal" : " — graded at the ends of the traversal only"));
    }

    // A surface the run promised to grade and did not makes the run incomplete, not clean.
    if (status === 0 && ungraded > 0) {
      report.say("" + ungraded + " required surface(s) went ungraded; this run judged nothing" +
        " about them, so it cannot report clean");
      status = 1;
    }

    process.exitCode = status;
  } catch (err) {
    harnessFail(String((err && err.message) || err));
  } finally {
    if (cdp) { try { cdp.close(); } catch { /* already gone */ } }
    if (launched) { try { mod.killChrome(launched); } catch { /* already gone */ } }
  }
};

await main();
