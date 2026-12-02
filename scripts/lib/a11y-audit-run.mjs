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
import fs from "node:fs";
import { findWaiver, loadBaseline, staleWaivers } from "./a11y-baseline.mjs";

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

const say = (line) => process.stdout.write(line + "\n");

// The words matter: a run that graded nothing must never be described as clean, and the operator has
// to learn which instrument went missing.
const harnessFail = (why) => {
  say("a11y: " + vp + " — harness failure: " + why);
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

const splitList = (value) => (value || "").split(",").map((s) => s.trim()).filter(Boolean);

// axe is injected AFTER navigation, and its presence is then verified. window.axe does not survive
// Page.navigate, so an injector that runs before it leaves every page grading nothing.
const injectAxe = async (mod, cdp, axePath) => {
  if (axePath && fs.existsSync(axePath)) {
    await mod.evaluate(cdp, fs.readFileSync(axePath, "utf8"), 120000);
  }
  return mod.evaluate(cdp, "typeof window.axe !== \"undefined\" && typeof window.axe.run === \"function\"");
};

// The pixel oracle's page half, installed once per navigation like axe. Losing it silently would put the
// gate back to grading gradient-grounded text by not grading it, which is the defect this closes.
const installOracle = async (mod, cdp) => {
  const source = process.env.A11Y_CONTRAST_SRC || "";
  if (!source || !fs.existsSync(source)) {
    harnessFail("A11Y_CONTRAST_SRC is unset or missing; contrast axe cannot resolve would go unmeasured");
    return false;
  }
  const installed = await mod.evaluate(cdp, fs.readFileSync(source, "utf8"), 30000);
  if (installed !== true) {
    harnessFail("the contrast oracle did not install in the page");
    return false;
  }
  return true;
};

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
const VIEW_STATE = "((selector) => { const el = document.querySelector(selector); if (!el) return 'missing';" +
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
const REVEAL = "((selector) => {" +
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

// Best-effort by design: a surface that cannot be revealed is reported as such by the caller, which is a
// fact about the run, not a reason to abandon it.
const revealIntoView = async (mod, cdp, selector) =>
  await mod.evaluate(cdp, `${REVEAL}(${JSON.stringify(selector)})`).catch(() => 'error');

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
    if (!label || !spec.slice(eq + 1).trim()) continue;
    parsed.push({ label, selector: spec.slice(eq + 1).trim() });
  }
  return parsed;
};

const readTargets = async (mod, cdp, targets) => {
  const rows = [];
  for (const { label, selector } of targets) {
    const state = await mod.evaluate(cdp, `${VIEW_STATE}(${JSON.stringify(selector)})`).catch(() => "error");
    // Carry the selector so the pixel oracle can grade this same node without re-parsing the spec.
    rows.push({ label, selector, state, seen: state === "visible" });
  }
  return rows;
};

const reportViolation = (rule) => {
  say(
    "a11y: " + vp + " — findings present: " + rule.id + " (" + (rule.impact || "unknown") +
    ") — " + rule.nodes.length + " node(s): " + rule.help,
  );
  for (const node of rule.nodes) {
    say("      " + (node.target || "(unscrolled node)") + " — " + String(node.detail).split("\n")[0]);
  }
};

const reportIncomplete = (incomplete) => {
  // `color-contrast` is reported here only when the oracle did not run. When it did, every node in that
  // bucket either became a finding or became an unresolved failure, and leaving the old line in place
  // would say "not counted as findings" about text this gate has now decided against.
  const rest = (incomplete || []).filter((i) => i.id !== "color-contrast");
  if (rest.length === 0) return;
  say(
    "a11y: " + vp + " — " + rest.length + " incomplete check(s), not counted as findings: " +
    rest.map((i) => i.id + "(" + i.nodes + ")").join(", "),
  );
};

const DECK_PROBE = "(() => {" +
  "const deck = [].slice.call(document.querySelectorAll('*')).find((e) => e.classList && e.classList.contains('snap-x'));" +
  "if (!deck) return null;" +
  "return { scrollLeft: Math.round(deck.scrollLeft), max: Math.round(deck.scrollWidth - deck.clientWidth) };" +
  "})()";

// The phone feed is a vertical snap column (`overflow-y-scroll snap-y` on the topic row), roughly eleven
// screens tall, and its cards mount lazily just like the desktop deck's slides. The largest vertically
// scrollable element is the one the reader actually moves through.
const COLUMN_PROBE = "(() => {" +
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

const pressKey = async (cdp, key, keyCode) => {
  const base = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode };
  // keyDown + char + keyUp, the three events Chrome emits for one press of a non-character key. The
  // `char` record carries no `text` field on purpose: filling it in for ArrowRight would type the literal
  // string "ArrowRight" into whatever the reader happens to have focused.
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, base));
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "char" }, base));
  await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, base));
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The feed opens on the intro row, whose key handler swallows ArrowRight until the reader leaves it — so
// a drive phase that pressed straight into it reported "the deck did not move", against a deck that moves
// perfectly well. The affordance is matched on its visible text rather than a class: IntroCard renders a
// plain <button> with no stable hook, and a guessed `.start-exploring-btn` matched nothing at all. Text
// is what the reader is actually given, and the pattern is operator-configurable so a copy change is a
// one-line flag rather than a code edit.
const dismissOnboarding = async (mod, cdp) => {
  const pattern = JSON.stringify(process.env.A11Y_AUDIT_DISMISS_TEXT || "start exploring");
  const clicked = await mod.evaluate(
    cdp,
    "(() => { const want = " + pattern + ".toLowerCase();" +
    "const b = [].slice.call(document.querySelectorAll('button')).find((x) => (x.textContent || '').toLowerCase().includes(want));" +
    "if (!b) return false; b.click(); return true; })()",
  );
  // Leaving the intro row scrolls the feed to topic zero, and that scroll is animated; pressing keys
  // through the transition lands on the row the app has already stopped considering active.
  if (clicked === true) await sleep(Number(process.env.A11Y_AUDIT_DISMISS_SETTLE_MS || 1500));
  return clicked === true;
};

/**
 * Advance the deck to its end with real key events, scrolling each required surface into view first.
 *
 *
 * Dispatched through CDP `Input.dispatchKeyEvent`, so the page receives trusted input and its own
 * keydown handler runs exactly as it does for a reader. A synthetic `new KeyboardEvent(...)` was the
 * tempting shortcut and is deliberately not used: the drive phase must fail loudly when it stops
 * matching how the app is really operated, and a fabricated event would keep "working" against a
 * handler that had moved on.
 *
 * Reports how far it got rather than assuming. A deck that never appears or never moves is a fact the
 * report needs, because that is the difference between "graded the summary slide" and "assumed there
 * was nothing to reach".
 */
// Drive the app the way a reader moves through it, on every axis the page actually offers.
//
// Two things make this more than "press right until the scrollbar ends". The deck virtualises — TopicRow
// mounts one slide either side of the active index — so `scrollWidth` is three slides wide no matter how far
// in the reader is: the only honest stop signal is the app refusing to move, because its own handler clamps
// at the last card. And the phone layout is not the desktop layout turned narrow: TopicRow renders a vertical
// snap column there, so ArrowDown is what steps the cards. A gate that presses one key and stops when its
// target happens to be visible grades one screen of a ten-screen feed and reports the rest as clean.
const driveAxis = async (mod, cdp, axis, targetSpecs) => {
  const maxPresses = Number(process.env.A11Y_AUDIT_MAX_PRESSES || 40);
  const settleMs = Number(process.env.A11Y_AUDIT_SETTLE_MS || 260);
  const probe = axis === "deck" ? DECK_PROBE : COLUMN_PROBE + "()";
  const key = axis === "deck" ? ["ArrowRight", 39] : ["ArrowDown", 40];
  const read = () => mod.evaluate(cdp, probe).catch(() => null);
  const offsetOf = (t) => (t ? (axis === "deck" ? t.scrollLeft : t.scrollTop) : 0);

  const first = await read();
  if (!first || first.max <= 0) return { axis, drove: false, presses: 0, stoppedBecause: "no travel" };
  let last = offsetOf(first);
  let presses = 0;
  let stalled = 0;
  let stoppedBecause = "the press budget ran out";
  while (presses < maxPresses) {
    // Bring any named surface into view before the press. On a phone the card the gate is after is often
    // already mounted but below the fold, and pressing only moves it further away.
    for (const { selector } of targetSpecs) await revealIntoView(mod, cdp, selector);
    await pressKey(cdp, key[0], key[1]);
    presses += 1;
    await sleep(settleMs);
    const now = await read();
    if (!now) { stoppedBecause = axis + " left the DOM"; break; }
    // The carousel smooth-scrolls, so a read taken straight after a key can still see the old offset. One
    // non-move is a race; two in a row is the app saying there is nothing further to go to.
    if (offsetOf(now) <= last) {
      stalled += 1;
      if (stalled >= 2) { stoppedBecause = "the " + axis + " stopped advancing"; break; }
    } else {
      stalled = 0;
    }
    last = offsetOf(now);
  }
  return { axis, drove: last > offsetOf(first), presses, stoppedBecause };
};

const driveDeck = async (mod, cdp, targetSpecs) => {
  const settleMs = Number(process.env.A11Y_AUDIT_SETTLE_MS || 260);
  const deck = await mod.evaluate(cdp, DECK_PROBE).catch(() => null);
  const column = await mod.evaluate(cdp, COLUMN_PROBE + "()").catch(() => null);
  const dismissed = await dismissOnboarding(mod, cdp);
  const axes = [];
  if (deck && deck.max > 0) axes.push("deck");
  if (column && column.max > 0) axes.push("column");
  if (!axes.length) {
    return {
      drove: false, axis: deck || column ? "deck" : "none", presses: 0, dismissedOnboarding: dismissed,
      reason: !deck && !column
        ? "no swipe deck or scrollable column on the page"
        : "neither the deck nor the column reported travel",
    };
  }

  const runs = [];
  for (const axis of axes) runs.push(await driveAxis(mod, cdp, axis, targetSpecs));

  // Landing pass: the traversal leaves the page at its last card, so give every named surface one more
  // scroll into view and let the caller grade it where it lives.
  for (const { selector } of targetSpecs) await revealIntoView(mod, cdp, selector);
  await sleep(settleMs);

  const drove = runs.some((r) => r.drove);
  const moved = runs.filter((r) => r.drove);
  return {
    drove,
    axis: moved.length ? moved.map((r) => r.axis).join("+") : axes[0],
    axes,
    presses: runs.reduce((n, r) => n + r.presses, 0),
    stoppedBecause: runs.map((r) => r.axis + ": " + r.stoppedBecause).join(", "),
    dismissedOnboarding: dismissed,
    reason: drove ? "" : "the " + axes.join(" and the ") + " did not move for the reader's keys",
  };
};

const mergeViolations = (a, b) => {
  const byId = new Map();
  for (const rule of [].concat(a || [], b || [])) {
    if (!byId.has(rule.id)) {
      byId.set(rule.id, { id: rule.id, impact: rule.impact, help: rule.help, nodes: (rule.nodes || []).slice() });
      continue;
    }
    const merged = byId.get(rule.id);
    const seen = new Set(merged.nodes.map((n) => n.target));
    for (const node of rule.nodes || []) {
      if (!seen.has(node.target)) merged.nodes.push(node);
    }
  }
  return [...byId.values()];
};

// Rules whose pass counts the report names, as opposed to only the rules that failed. `target-size` is here
// because ADR-0001 obligation 8 says the product's targets pass "on an unenforced convention": the record
// has to say how many were measured, or e06 inherits the assumption instead of the number.
const PASS_REPORT = splitList(process.env.A11Y_AUDIT_PASS_REPORT || "target-size");

const mergePasses = (a, b) => {
  const byId = new Map();
  for (const rule of [].concat(a || [], b || [])) {
    byId.set(rule.id, Math.max(byId.get(rule.id) || 0, rule.nodes || 0));
  }
  return [...byId.entries()].map(([id, nodes]) => ({ id, nodes }));
};

const reportPasses = (passes) => {
  for (const id of PASS_REPORT) {
    const hit = (passes || []).find((p) => p.id === id);
    // A rule that ran on nothing is announced as such. Silence here would read as "plenty passed".
    say("a11y: " + vp + " — measured and passing: " + id + " — " + (hit ? hit.nodes : 0) +
      (hit && hit.nodes > 0 ? " node(s) met the threshold" : " node(s) in scope (nothing to grade)") +
      "; this is a measurement, not a waiver");
  }
};

// The only function allowed to call a viewport clean, and it takes the unresolved-contrast count so the
// claim is impossible to make while the gate still owes a measurement. Before this, an unresolved run
// printed "clean — no WCAG AA findings" and "the AA promise was not measured" in the same breath: two
// verdicts, one of them false.
const reportVerdict = ({ violations, incomplete, unresolved, oracleRan, passes }) => {
  reportPasses(passes);
  // A waived finding is still printed. The moment a waiver silences the line it waives, the record stops
  // being a record and becomes a mute button, which is how the gate gets switched off for good.
  const open = [];
  const waived = [];
  for (const rule of violations) {
    const waiver = findWaiver(baseline, { rule: rule.id, viewport: vp, route: auditRoute }, rule.nodes);
    if (!waiver) open.push(rule);
    else if (waiver.uncoveredBy) {
      // The row matched the rule and the row did not match the defect. Saying so is the difference
      // between "we carry this one" and "we carry anything this rule can report".
      say("a11y: " + vp + " — finding NOT waived: " + rule.id + " (" + rule.nodes.length +
        " node(s)) — " + waiver.uncoveredBy + "; owner " + waiver.owner);
      open.push(rule);
    } else waived.push({ rule, waiver });
  }
  for (const rule of open) reportViolation(rule);
  for (const { rule, waiver } of waived) {
    say("a11y: " + vp + " — finding waived by the baseline: " + rule.id + " (" + rule.nodes.length +
      " node(s)) — SC " + waiver.sc + ", recorded as " + waiver.measured + " at " + waiver.source +
      ", owner " + waiver.owner);
  }
  if (!oracleRan) reportIncomplete(incomplete);

  if (unresolved.length > 0) {
    say("a11y: " + vp + " — contrast unresolved on " + unresolved.length +
      " node(s): the AA promise was not measured, so this is not a pass");
    for (const row of unresolved) {
      say("      " + (row.target || "(no selector)") + " — " + row.reason);
    }
    // Outranks a finding. A red run at least means the instrument finished its work; this one did not.
    return 1;
  }
  if (open.length === 0 && waived.length === 0) {
    say("a11y: " + vp + " — clean — no WCAG AA findings");
    return 0;
  }
  if (open.length === 0) {
    // Not clean. The findings exist and are carried by named owners; say which, so a green run here is
    // still a run somebody can read the reason for.
    say("a11y: " + vp + " — no unwaived WCAG AA findings — " + waived.length +
      " carried by " + baseline.file + " with the owners named above");
    return 0;
  }
  return 2;
};

// One browser per viewport. Two concurrently open tabs is what made feed-audit.sh exit 1 with a harness
// error that read like a verdict, so each viewport gets its own process and its own target.
const openPage = async (mod, port, width, height) => {
  const launched = mod.launchHeadlessChrome(port, { width, height });
  const cdp = mod.makeCdp(await mod.openPageTarget(port));
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: process.env.A11Y_AUDIT_URL });
  await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "page load");
  return { launched, cdp };
};

// The deck is fetched, not rendered: on a warm local server it mounts ~2.7s after `readyState`. Waiting
// for it — rather than sleeping a guessed amount — is what keeps a cold server from being graded as an
// empty page. A page with no deck pays the timeout once and moves on.
const waitForDeck = async (mod, cdp) => {
  const timeout = Number(process.env.A11Y_AUDIT_DECK_TIMEOUT || 8000);
  try {
    await mod.waitForPage(cdp, "Boolean([].slice.call(document.querySelectorAll('*')).find((e) => e.classList && e.classList.contains('snap-x')))", timeout, "deck");
    return true;
  } catch {
    return false;
  }
};

// Returns the verdict, or null when the run graded nothing. The two nulls are distinguished above, in
// the order they can happen, because "axe absent" and "axe returned nothing" need different fixes.
const gradePage = async (mod, cdp) => {
  if (!(await injectAxe(mod, cdp, process.env.A11Y_AXE_SRC || ""))) {
    harnessFail("axe global absent after navigation; the page was never graded");
    return null;
  }
  // Rules arrive as data on a page global, so the buckets live in exactly one place.
  const rules = JSON.stringify(splitList(process.env.A11Y_AUDIT_RULES));
  await mod.evaluate(cdp, "window.__A11Y_RULES__ = " + rules);
  const verdict = await mod.evaluate(cdp, fs.readFileSync(process.env.A11Y_PAGE_SOURCE, "utf8"), 180000);
  if (!verdict || verdict.ok !== true) {
    harnessFail("the page-world audit returned no verdict (" + (verdict && verdict.reason) + ")");
    return null;
  }
  return verdict;
};

/**
 * Grade the contrast axe declined, from the pixels it was rendered into.
 *
 * Returns `{ violations, unresolved, graded }`. `unresolved` is the list this instrument could not
 * decide, and the caller turns a non-empty list into exit 1: an unmeasured AA promise may not print the
 * same verdict as a measured pass. Nodes axe named that are simply gone from the DOM now are dropped
 * rather than failed — virtualised slides unmount, and blaming that on the page would be a false
 * accusation.
 */
const gradeContrast = async (mod, cdp, nodes, namedSelectors) => {
  const oracle = await import(pathToFileURL(
    process.env.A11Y_CONTRAST_MODULE || new URL("./a11y-contrast.mjs", import.meta.url).pathname
  ).href);
  const results = await oracle.measureUnresolvedContrast(mod, cdp, nodes);
  // Then the surfaces the gate was told to protect, measured whether or not axe had an opinion about them.
  // A named target axe already handed over as undecidable is not measured twice; a named target axe filed
  // in no bucket at all is precisely the case this exists to catch.
  // Named surfaces are measured unconditionally, even when axe reported the same element in its own
  // violations. That is deliberate: axe's number comes from a colour model it assembled from computed
  // styles, this one comes from the pixels, and on the live feed they are the only independent check on each
  // other. When the two disagree, the disagreement is the finding.
  const done = new Set(results.map((r) => r.target));
  for (const selector of namedSelectors) {
    if (done.has(selector)) continue;
    done.add(selector);
    results.push(await oracle.measureTarget(mod, cdp, selector));
  }
  const violations = [];
  const unresolved = [];
  const graded = [];
  for (const row of results) {
    if (row.absent) continue;
    if (typeof row.ratio === "number") {
      if (row.ratio < row.floor) violations.push(row);
      else graded.push(row);
    } else {
      unresolved.push(row);
    }
  }
  return { violations, unresolved, graded };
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
    if (!(await installOracle(mod, cdp))) return;

    // Scan 1: the page exactly as it loads. This is everything the previous gate did, and it is kept
    // because it is what a first-time reader actually sees.
    await waitForDeck(mod, cdp);
    const landing = await gradePage(mod, cdp);
    if (landing === null) return;
    const targetSpecs = parseTargetSpecs(splitList(process.env.A11Y_AUDIT_TARGETS), vp);
    const landingTargets = await readTargets(mod, cdp, targetSpecs);

    // Scan 2: after driving. The summary slide mounts lazily, so this is the only way its text and its
    // contrast ever get measured at all.
    const drive = await driveDeck(mod, cdp, targetSpecs);
    // Snapshot which surfaces are on screen the instant the drive stops, before anything else touches the
    // page. axe runs for seconds and scrolls as it goes, and reading afterwards made the report contradict
    // itself: the drive phase had stopped on "every required surface was on screen", and the very next line
    // said the hint was not, because by then axe had scrolled it away.
    const drivenTargets = await readTargets(mod, cdp, targetSpecs);
    // Horizontal travel is not the only way the reader changes the page. Taking the second scan only when
    // the deck moved meant a surface reached by scrolling — which is every below-the-fold surface on a
    // phone — was revealed, graded by no scan, and reported as "not on screen".
    const revealed = drivenTargets.some((r) => r.seen &&
      !(landingTargets.find((l) => l.label === r.label) || {}).seen);
    let driven = null;
    if (drive.drove || revealed) {
      driven = await gradePage(mod, cdp);
      if (driven === null) return;
    }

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
    const onScreen = [].concat(drivenTargets || [], landingTargets || [])
      .filter((r) => r.seen)
      .map((r) => r.selector);
    const contrast = await gradeContrast(mod, cdp, [...wanted.values()], onScreen);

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

    // Every node this instrument measured says so, pass or fail, with its number. A run that goes quiet when
    // the number is good is indistinguishable from a run that never took the number, which is how a 3.02:1
    // flagship hint sat behind a green gate for a whole release cycle.
    for (const row of [].concat(contrast.graded, contrast.violations)) {
      say("a11y: " + vp + " — contrast graded from pixels" +
        (row.source === "named-target" ? " for a named surface" : " where axe could not resolve a ground") +
        ": " + row.target + " measured " + row.ratio.toFixed(2) + ":1 (floor " + row.floor + ":1), ink " +
        row.ink + " on ground " + row.ground);
    }
    // The state of the record itself, announced before the verdict so a green run cannot be read as "the
    // baseline is fine" when the baseline is missing, malformed, or holding rows that waive nothing.
    if (baseline.missing) {
      say("a11y: " + vp + " — baseline named by A11Y_AUDIT_BASELINE does not exist: " + baseline.file +
        "; no finding is waived on this run");
    }
    for (const row of baseline.rows.filter((r) => r.projectWide)) {
      say("a11y: " + vp + " — baseline row for " + row.rule + " is project-wide (Route " + row.route +
        "): that is a suppression, not a waiver, so it waives nothing");
    }
    for (const problem of baseline.problems) {
      say("a11y: " + vp + " — baseline row unreadable (" + problem + "); it waives nothing");
    }
    const gradedRules = new Set(verdict.violations.map((v) => v.id));
    for (const row of staleWaivers(baseline, { viewport: vp, route: auditRoute }, gradedRules)) {
      say("a11y: " + vp + " — stale baseline row: " + row.rule + " on " + row.route +
        " was not reported this run; the finding it waives is gone, so delete the row");
    }

    // Every surface this viewport promised to grade is accounted for before the verdict line, because a
    // summary that says "clean" above "the surface was never graded" reads like the gate contradicts itself.
    let ungraded = 0;
    for (const { label, selector } of targetSpecs) {
      const rows = [].concat(drivenTargets, landingTargets).filter((r) => r.label === label);
      if (rows.some((r) => r.seen)) {
        say("a11y: " + vp + " — " + label + " on screen");
        continue;
      }
      ungraded += 1;
      const why = rows.some((r) => r.state === "hidden")
        ? "its node exists but never came on screen, even after driving and scrolling"
        : "no node on this page matched its selector; the markup it names has moved";
      say("a11y: " + vp + " — required surface not graded: " + label + " — " + why +
        " (selector " + selector + ")");
    }

    let status = reportVerdict({
      violations: verdict.violations,
      incomplete: verdict.incomplete,
      passes: verdict.passes,
      unresolved: contrast.unresolved,
      oracleRan: contrast.graded.length + contrast.violations.length + contrast.unresolved.length > 0,
    });

    if (!drive.drove) {
      say("a11y: " + vp + " — " + drive.axis + " not driven: " + drive.reason +
        "; lazy-mounted cards beyond the first were not graded");
    } else {
      say("a11y: " + vp + " — drove the " + drive.axis +
        (drive.axis === "column" ? " downward" : "") + " " + drive.presses + " press(es) — " +
        drive.stoppedBecause + (drive.dismissedOnboarding ? ", after dismissing onboarding" : ""));
    }

    // A surface the run promised to grade and did not makes the run incomplete, not clean.
    if (status === 0 && ungraded > 0) {
      say("a11y: " + vp + " — " + ungraded + " required surface(s) went ungraded; this run judged nothing" +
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
