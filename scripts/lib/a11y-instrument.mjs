// story: e05s02
//
// The instruments, and the page reads they produce.
//
// `a11y-audit-run.mjs` is choreography: open a viewport, drive it the way a reader does, grade what the
// reader reached, say what came back. Everything that puts code into a browser lives here instead, so the
// driver reads as the sequence it performs rather than as a list of `Runtime.evaluate` calls.
//
// Two instruments, because one is not enough. axe-core runs rules over the accessibility tree and cannot
// take a colour difference across a gradient, so text painted on one lands in its `incomplete` bucket —
// which the gate used to print and discard. The pixel oracle grades exactly that text, from pixels.
//
// Both are installed *after* navigation and their presence is then verified: `window.axe` and the oracle do
// not survive `Page.navigate`, so an installer that runs before it leaves every page grading nothing. A
// harness failure is reported through `fail`, which the driver wires to its own exit code — losing an
// instrument is not a clean run, it is an unmeasured one.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { atRest, RESET_SCROLL } from "./a11y-drive.mjs";
import { ANCHOR_BY_TEXT, VIEW_STATE } from "./a11y-page-programs.mjs";

const splitList = (value) => (value || "").split(",").map((s) => s.trim()).filter(Boolean);

// One browser per viewport. Two concurrently open tabs is what made feed-audit.sh exit 1 with a harness
// error that read like a verdict, so each viewport gets its own process and its own target.
// One browser per viewport. Two concurrently open tabs is what made feed-audit.sh exit 1 with a harness
// error that read like a verdict, so each viewport gets its own process and its own target.
// A browser we did not launch is a browser we cannot name. `openPageTarget` polls the port for *any*
// DevTools endpoint, so a Chromium left on it by a run that was killed mid-flight answers first and this
// viewport is graded inside someone else's window. That is not a slow run, it is a wrong one: the report
// would call whatever the stale browser was showing `1280x800`, at whatever size it happened to be.
const assertPortFree = async (port) => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (res.ok) throw new Error(`a browser we did not launch is already answering on CDP port ${port}`);
  } catch (err) {
    if (err && /did not launch/.test(String(err.message))) throw err;
    /* nothing listening — the port is ours */
  }
};

// `blockSubstrings`: URLs the run silences with a 204 instead of killing. A degraded pass trips the app's own
// failure reporting, and the server answers that by persisting the asset as broken and re-resolving the
// card's media — so an audit that killed images would leave the *next* pass grading a feed no reader sees.
// The gate observes; it does not get to change what it is grading.
// Endpoints whose POST would change what the next audit pass grades. A degraded pass kills the poster, and
// the viewer answers a failed proxied image by reporting it (RiffleMediaViewer.tsx:123 → POST
// /api/media/failure); the server records the asset as broken, re-resolves the card, and persists the pool —
// so an audit that let those requests through leaves the repository's data/*.json rewritten by the gate.
// Measured before this guard: one `bash scripts/a11y-audit.sh` moved data/contentPool.json,
// mediaFailures.json, feedDecisions.json, analytics.json, metrics.json and mediaIndex.json, because the drive
// presses real controls on a real feed. That matters twice over: the next run measures a deck the last run
// edited — the impression feed decisions reorder is the same ordering the next pass is served — and a
// developer running the gate at a desk is writing analytics for a device nobody owns. The gate observes; it
// does not get to change what it observes. These are silenced with a 204 rather than killed, so the
// viewer's own degraded branch still runs: only the write to the server is prevented.
export const AUDIT_STATE_MUTATING_PATHS = [
  "/api/media/failure",
  "/api/media/signal",
  "/api/telemetry/event",
  "/api/telemetry/batch",
  "/api/metrics/event",
  "/api/bookmarks",
];
// A `resourceType` narrows a paused pattern to one request class; a fetch() POST is `Fetch`, an XHR is
// `XHR`, and neither is matched by the image pattern the degraded pass installs.
export const stateMutatingPatterns = (paths = AUDIT_STATE_MUTATING_PATHS) =>
  paths.flatMap((p) => [{ urlPattern: "*" + p, resourceType: "Fetch" }, { urlPattern: "*" + p, resourceType: "XHR" }]);

// The one scale primitive that does what its name claims on the Chromium this repository pins, chosen by
// measurement rather than by documentation (e06s03 task 2):
//
//   Emulation.setTextZoom            -> rejected: "'Emulation.setTextZoom' wasn't found" (-32601).
//   Emulation.setPageScaleFactor     -> accepted with `pageScaleFactor`, rejected with `scale` (-32602).
//   setDeviceMetricsOverride{scale:2}-> accepted, and does nothing observable: text boxes, innerWidth and
//                                       visualViewport.scale all stay exactly as they were. This is the arm
//                                       that would have certified the page at 100% while reporting 200%.
//   setDeviceMetricsOverride{w*2,h*2}-> relayouts, but changes innerWidth to 780x1688, which is a bigger
//                                       *device*, not a zoomed one, and would break the viewport self-check.
//
// `pageScaleFactor` is pinch zoom: it scales the visual viewport without touching layout, so
// `getBoundingClientRect().height` is identical at 100% and 200% (measured: 72.93 -> 72.93 while
// `visualViewport.scale` went 1 -> 2). What doubles is the height in *device* pixels, which is the only
// thing a reader can see, so a zoom assertion that compares CSS boxes measures nothing.
export const ZOOM_SCALE_FACTOR = 2;
export const TEXT_BOX_PROBE = `(function(){
  var s = (window.visualViewport && window.visualViewport.scale) || 1;
  var els = Array.prototype.slice.call(document.querySelectorAll('p,h1,h2,h3,span,div'))
    .filter(function(e){
      var t = (e.textContent || '').trim();
      if (t.length < 20) return false;
      var r = e.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) return false;
      // A box that contains a box is not a text box; only the innermost element holding the run counts.
      return !Array.prototype.some.call(e.children, function(c){ return (c.textContent || '').trim().length >= 20; });
    }).slice(0, 12);
  return JSON.stringify({
    scale: s,
    boxes: els.map(function(e){
      var r = e.getBoundingClientRect();
      return { css: +r.height.toFixed(2), device: +(r.height * s).toFixed(2) };
    }),
    inner: [window.innerWidth, window.innerHeight],
    visual: window.visualViewport ? [window.visualViewport.width, window.visualViewport.height] : null,
  });
})()`;

// The doubling test, as a function of two measurements rather than buried in the pass that takes them. The
// reason it is exported and separate: the case that matters most is a zoom arm that *lies* — one that applies
// a primitive the build ignores, or asserts on CSS pixels that never moved — and a browser-backed test cannot
// conjure a Chromium that ignores its own override. Feeding this function the two reports it would see in
// that case is the only way to prove the check is about the reader's eyes and not about the call returning.
export const textGrowth = (at100, at200) => {
  const median = (rows) => {
    const v = (rows || []).map((b) => b.device).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  };
  const before = median(at100 && at100.boxes);
  const after = median(at200 && at200.boxes);
  return { before, after, ratio: before > 0 ? after / before : 0 };
};

export const openPage = async (mod, port, width, height, intercept, blockSubstrings = [], opts = {}) => {
  await assertPortFree(port);
  const launched = mod.launchHeadlessChrome(port, { width, height });
  const cdp = mod.makeCdp(await mod.openPageTarget(port));
  await cdp.ready;
  await cdp.send("Page.enable");
  // Request interception, for the one class of surface a drive cannot reach: the media fallback. Every card
  // in data/contentPool.json carries an imageUrl, so the degraded state never happens on a fresh snapshot,
  // and hand-editing that file is banned. Killing the image request at the protocol is the only way to
  // grade the text the reader sees when media fails.
  //
  // Protocol facts read from devtools-protocol v1.3 rather than assumed: Fetch.enable pauses a matched
  // request until the client calls failRequest/fulfillRequest/continueRequest, so a pattern that matches
  // something nobody resolves hangs the page load; urlPattern takes */? wildcards and omitting it means
  // "*", which is why an over-broad pattern would abort the document itself.
  const patterns = (intercept || []).filter((p) => p && p.urlPattern);
  const aborted = [];
  const silenced = [];
  if (patterns.length > 0) {
    const blocked = (url) => blockSubstrings.some((needle) => String(url || "").includes(needle));
    cdp.on("Fetch.requestPaused", (params) => {
      const pausedUrl = params.request && params.request.url;
      // Only writes are silenced. `/api/bookmarks` is a GET the app needs to render its saved drawer, and a
      // 204 there would change the page the gate is grading — the opposite of the point. `method` is read
      // from the paused event rather than from a RequestPattern `methods` field, because the event carries it
      // with no dependence on which CDP revision the browser speaks.
      const method = String((params.request && params.request.method) || "").toUpperCase();
      const writes = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
      if (blocked(pausedUrl) && writes) {
        cdp.send("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: [] })
          .then(() => { silenced.push(pausedUrl); })
          .catch(() => { /* already resumed or the target is gone */ });
        return;
      }
      if (blocked(pausedUrl)) {
        // A read the operator asked to leave alone: let it through untouched.
        cdp.send("Fetch.continueRequest", { requestId: params.requestId })
          .catch(() => { /* already resumed or the target is gone */ });
        return;
      }
      cdp.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "Failed" })
        .then(() => { aborted.push(pausedUrl); })
        .catch(() => { /* already resumed or the target is gone: nothing left to fail */ });
    });
    await cdp.send("Fetch.enable", { patterns });
  }
  // `--window-size` is the OS window, not the viewport: headless hands back 500x644 for a request of
  // 390x844, which is neither the phone the gate claims to grade nor anything a reader holds. Device
  // metrics are the override that actually changes `innerWidth`, `matchMedia`, and the layout the reader
  // gets, so the viewport is set here and then verified below.
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width, height, deviceScaleFactor: 1, mobile: width < 1024,
  });
  await cdp.send("Page.navigate", { url: process.env.A11Y_AUDIT_URL });
  await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "page load");
  // Prove the window is the size the report is about to claim. A DevTools endpoint on the requested port
  // can belong to a browser this run did not launch — a previous run killed mid-flight leaves one behind —
  // and then `openPageTarget` attaches to *that* window and every number below is labelled with the wrong
  // viewport. Checking the inner size costs one round-trip and rules the whole class out.
  const box = await mod.evaluate(cdp, "JSON.stringify([window.innerWidth, window.innerHeight])");
  const [wide, high] = JSON.parse(String(box) || "[0,0]");
  if (wide !== width || high !== height) {
    mod.killChrome(launched);
    throw new Error(`asked for a ${width}x${height} viewport and the browser reports ${wide}x${high}; ` +
      "another Chromium is answering on CDP port " + port);
  }
  // The zoom arm runs AFTER the viewport self-check, never before it, and the order is the point. Scaling
  // is emulated with `pageScaleFactor`, which leaves innerWidth/innerHeight at the requested size (measured:
  // 390x844 while visualViewport.scale reports 2), so the check stays exactly as strict as it was and needs
  // no scaled expectation. Putting the arm before the check would mean a browser that *did* perturb the
  // reported size got zoomed on its way past the guard that exists to catch exactly that.
  if (opts.pageScaleFactor && opts.pageScaleFactor !== 1) {
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: opts.pageScaleFactor });
    // The arm is not trusted because the call returned: the page itself has to agree it is zoomed, or a
    // build that ignores the override would report 200% while grading 100%.
    const back = await mod.evaluate(cdp, "(window.visualViewport && window.visualViewport.scale) || 0");
    const seen = Number(back);
    if (!(Math.abs(seen - opts.pageScaleFactor) < 0.01)) {
      mod.killChrome(launched);
      throw new Error("zoom arm asked for scale " + opts.pageScaleFactor + " and the page reports " + seen +
        "; reporting 200% over a page that did not zoom is worse than not measuring");
    }
  }
  // Counted, not remembered: a run that intercepted nothing has not reached the fallback it claims to
  // grade, and the counter is what tells "the mechanism is off" from "the mechanism worked". Read through
  // getters — the array grows after this object is handed back, so a snapshot would freeze the count at
  // whatever the page had aborted by launch time, which is nothing.
  return {
    launched, cdp,
    get intercepted() { return aborted.length; },
    // Counted for the same reason as `intercepted`: "the write never happened" and "the write was blocked"
    // are different claims, and only the second one is a fact about this run.
    get silenced() { return silenced.length; },
    get silencedUrls() { return silenced.slice(); },
    get abortedUrls() { return aborted.slice(); },
  };
};

export const createInstrument = ({ mod, cdp, fail }) => {
  // axe is injected AFTER navigation, and its presence is then verified. window.axe does not survive
  // Page.navigate, so an injector that runs before it leaves every page grading nothing.
  const installAxe = async (axePath) => {
    if (axePath && fs.existsSync(axePath)) {
      await mod.evaluate(cdp, fs.readFileSync(axePath, "utf8"), 120000);
    }
    return mod.evaluate(cdp, "typeof window.axe !== \"undefined\" && typeof window.axe.run === \"function\"");
  };

  // The pixel oracle's page half, installed once per navigation like axe. Losing it silently would put the
  // gate back to grading gradient-grounded text by not grading it, which is the defect this closes.
  const installOracle = async () => {
    const source = process.env.A11Y_CONTRAST_SRC || "";
    if (!source || !fs.existsSync(source)) {
      fail("A11Y_CONTRAST_SRC is unset or missing; contrast axe cannot resolve would go unmeasured");
      return false;
    }
    const installed = await mod.evaluate(cdp, fs.readFileSync(source, "utf8"), 30000);
    if (installed !== true) {
      fail("the contrast oracle did not install in the page");
      return false;
    }
    // The hit-area probe rides the same install path as the oracle for one reason: both are graded after
    // every navigation, and an instrument that survives the first load but not the reload grades nothing
    // and reports a pass. e06s02 measures the box a finger hits; without a re-install the mobile pass —
    // which reloads with interception off — would come back with an empty population.
    const hitSource = process.env.A11Y_HIT_TARGETS_SRC || "";
    if (!hitSource || !fs.existsSync(hitSource)) {
      fail("A11Y_HIT_TARGETS_SRC is unset or missing; hit boxes would go unmeasured");
      return false;
    }
    const hitInstalled = await mod.evaluate(cdp, fs.readFileSync(hitSource, "utf8"), 30000);
    if (hitInstalled !== true) {
      fail("the hit-area probe did not install in the page");
      return false;
    }
    return true;
  };

  // The deck is fetched, not rendered: on a warm local server it mounts ~2.7s after `readyState`. Waiting
  // for it — rather than sleeping a guessed amount — is what keeps a cold server from being graded as an
  // empty page. A page with no deck must NOT pay the full timeout: the deck-less fixtures made every
  // viewport burn 8s of pure polling (measured: 9.5s for a single-viewport clean run, 18.9s for two).
  // So the wait resolves early, in-page, once the document is demonstrably idle: readyState complete, no
  // DOM mutation for 700ms, and no resource started in the last 700ms (a deck fetch in flight keeps the
  // wait open even during a mutation-free gap). The timeout remains the ceiling for a page that never
  // settles.
  const waitForDeck = async () => {
    const timeout = Number(process.env.A11Y_AUDIT_DECK_TIMEOUT || 8000);
    const idleMs = Number(process.env.A11Y_AUDIT_DECK_IDLE_MS || 700);
    const expression = `(async () => {
      const hasDeck = () => Boolean(document.querySelector('.snap-x'));
      if (hasDeck()) return true;
      let lastChange = Date.now();
      const observer = new MutationObserver(() => { lastChange = Date.now(); });
      observer.observe(document.documentElement || document, { childList: true, subtree: true, attributes: true });
      const deadline = Date.now() + ${timeout};
      try {
        while (Date.now() < deadline) {
          if (hasDeck()) return true;
          const entries = performance.getEntriesByType('resource');
          const newest = entries.length ? entries[entries.length - 1].startTime : 0;
          const idle = document.readyState === 'complete'
            && Date.now() - lastChange >= ${idleMs}
            && performance.now() - newest >= ${idleMs};
          if (idle) return false;
          await new Promise((r) => setTimeout(r, 100));
        }
        return hasDeck();
      } finally { observer.disconnect(); }
    })()`;
    try {
      return (await mod.evaluate(cdp, expression, timeout + 5000)) === true;
    } catch {
      return false;
    }
  };

  // A copy anchor is resolved to a tagged node and the tag is what the rest of the run addresses, so the
  // visibility read, the reveal and the pixel oracle all land on the same element. The copy stays in the
  // row: when nothing matches, the report has to name what the reader was supposed to see.
  const resolveTarget = async (target) => {
    if (!target.copy) return target.selector;
    const selector = await mod.evaluate(cdp, `${ANCHOR_BY_TEXT}(${JSON.stringify(target.label)},${JSON.stringify(target.copy)})`)
      .catch(() => null);
    return typeof selector === "string" ? selector : null;
  };

  const readTargets = async (targets) => {
    const rows = [];
    for (const { label, selector, copy } of targets) {
      const resolved = await resolveTarget({ label, selector, copy });
      const state = resolved === null
        ? "missing"
        : await mod.evaluate(cdp, `${VIEW_STATE}(${JSON.stringify(resolved)})`).catch(() => "error");
      rows.push({ label, copy, selector: resolved, state, seen: state === "visible" });
    }
    return rows;
  };

  // Returns the verdict, or null when the run graded nothing. The two nulls are distinguished above, in
  // the order they can happen, because "axe absent" and "axe returned nothing" need different fixes.
  const gradePage = async () => {
    // ensureInstrumented installs axe (and the oracle) when missing and proves presence; re-evaluating
    // the whole axe bundle here on every scan — landing, each mid-traversal snapshot, the final scan —
    // paid a full 638K parse per scan for an instrument that was already in the page.
    if (!(await ensureInstrumented())) {
      fail("axe global absent after navigation; the page was never graded");
      return null;
    }
    // Rules arrive as data on a page global, so the buckets live in exactly one place.
    const rules = JSON.stringify(splitList(process.env.A11Y_AUDIT_RULES));
    await mod.evaluate(cdp, "window.__A11Y_RULES__ = " + rules);
    const verdict = await mod.evaluate(cdp, fs.readFileSync(process.env.A11Y_PAGE_SOURCE, "utf8"), 180000);
    if (!verdict || verdict.ok !== true) {
      fail("the page-world audit returned no verdict (" + (verdict && verdict.reason) + ")");
      return null;
    }
    return verdict;
  };

  // Re-install on demand. The page can be replaced underneath a run — a dev server hot-reload from an edit
  // in another window is the common one — and both instrumentation halves live in the document. Without
  // this, the reload leaves the rest of the pass grading a page with no axe and no oracle, and every
  // measurement comes back "could not locate the node": noise that reads like a page defect and buries the
  // real finding.
  const ensureInstrumented = async () => {
    // Three instruments, three presence checks. The hit-area probe is installed beside the oracle, so a
    // document that came back with axe and the oracle but not the probe would grade contrast and report an
    // empty hit-area population — "nothing to grade" read as "nothing failed".
    const present = await mod.evaluate(cdp,
      "JSON.stringify([typeof window.axe !== 'undefined', typeof window.__A11Y_ORACLE__ !== 'undefined'," +
      " typeof window.__A11Y_HIT_TARGETS__ !== 'undefined'])", 10000)
      .then((raw) => { try { return JSON.parse(String(raw)); } catch { return null; } })
      .catch(() => null);
    if (!present) return false;
    const [hasAxe, hasOracle, hasHit] = present;
    if (hasAxe && hasOracle && hasHit) return true;
    // Install only what is missing. When axe is absent (e.g. A11Y_AXE_SRC points at a missing file)
    // every prior call re-evaluated the oracle and hit-area probes that were already installed, once
    // per scan; the axe attempt itself is a cheap presence check in that case.
    const axeOk = hasAxe || (await installAxe(process.env.A11Y_AXE_SRC || ""));
    const oracleOk = hasOracle && hasHit ? true : (await installOracle());
    return axeOk && oracleOk;
  };

  const gradeContrast = async (nodes, namedSelectors) => {
    await ensureInstrumented();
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

  // A scan is only honest on a page that has stopped moving: the feed's deck smooth-scrolls, and a snapshot
  // taken mid-glide photographs the neighbour slide through the box the contrast oracle is about to diff.
  // The instrument owns the transport, so the wait is exposed here rather than reaching for `mod`/`cdp`.
  const isAtRest = async () => atRest(mod, cdp);

  // Leave the degraded pass the way it was entered. Fetch.disable alone would leave the already-loaded page
  // with its killed media, so the ordinary pass would grade a feed pretending its posters failed. One
  // navigation with interception off puts every other surface back on the page the reader actually meets.
  // Back to the page a reader gets — and put the instrumentation back. Both halves live in the document, so
  // a reload without this leaves the *ordinary* pass grading an uninstrumented page: every axe rule reports
  // no finding because axe is gone, and every pixel measurement fails to locate its node because the oracle
  // is. That reads as a clean run, which is the worst way for a harness to break.
  const reloadWithoutInterception = async () => {
    await cdp.send("Fetch.disable").catch(() => { /* never enabled, or already off */ });
    // Wait for the *new* document before installing anything. `waitForDeck` alone is not enough: the deck
    // from the page being replaced is still on screen when navigation starts, so the install ran against the
    // outgoing document and the fresh one came up with no axe and no oracle. Every contrast measurement then
    // threw "could not locate the node" and the pass reported 2 unresolved nodes — which is a harness
    // failure, but a harness failure that reads like a page problem.
    const loaded = new Promise((resolve) => {
      const on = (params) => {
        if (!params || !params.errorText) { if (cdp.off) cdp.off("Page.loadEventFired", on); clearTimeout(timer); resolve(true); }
      };
      cdp.on("Page.loadEventFired", on);
      const timer = setTimeout(() => resolve(false), Number(process.env.A11Y_AUDIT_RELOAD_TIMEOUT || 30000));
    });
    await cdp.send("Page.navigate", { url: process.env.A11Y_AUDIT_URL });
    await loaded;
    await waitForDeck();
    // Install, then prove it survived. A document still swapping underneath the evaluate loses whatever the
    // previous line put in it, and a silently uninstrumented page is the failure mode this whole function
    // exists to avoid: the pass would grade nothing and call the surface missing.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await installAxe(process.env.A11Y_AXE_SRC || "") && (await installOracle())) return true;
      await new Promise((r) => setTimeout(r, 1500));
    }
    return false;
  };

  /*
   * The hit-area probe's numbers, read from the page this instrument installed.
   *
   * It returns a distinguishable shape rather than throwing, because the caller must be able to tell "no
   * control failed" from "no control was measured". The second is a harness failure; reading it as the first
   * is precisely the bug e06s02 exists to close.
   */
  // The reader-perceived size of the copy, in device pixels. Split from the zoom arm because the 100%
  // measurement has to be taken before anything is scaled, and a ratio needs both halves.
  const textBoxes = () => mod.evaluate(cdp, TEXT_BOX_PROBE, 30000)
    .then((raw) => { try { return JSON.parse(String(raw)); } catch { return null; } })
    .catch(() => null);

  // Zoom to the requested page scale and prove the page agrees. Returns the scale the page reports, so the
  // caller can say what it measured rather than what it asked for.
  const applyZoom = async (scale) => {
    // Scale and scroll are one state. Page zoom keeps the CSS layout size and magnifies the composite, so a
    // page parked mid-traversal at 100% is parked somewhere else entirely at 200% — and the pass that reads
    // it next would grade ink and controls that are off-screen. Put the feed back at its head first, on both
    // scroll shapes (see RESET_SCROLL in a11y-drive.mjs).
    await mod.evaluate(cdp, RESET_SCROLL).catch(() => 0);
    await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
    const back = await mod.evaluate(cdp, "(window.visualViewport && window.visualViewport.scale) || 0");
    return Number(back);
  };

  const hitTargets = () => {
    const expression =
      `typeof window.__A11Y_HIT_TARGETS__ === "undefined"` +
      ` ? JSON.stringify({ skipped: "the probe is not installed" })` +
      ` : (function () { try { return JSON.stringify({ report: window.__A11Y_HIT_TARGETS__.measure() }); }` +
      ` catch (e) { return JSON.stringify({ error: String(e) }); } })()`;
    return mod.evaluate(cdp, expression, 30000)
      .then((raw) => (typeof raw === "string" ? JSON.parse(raw) : { skipped: "the probe returned no JSON" }))
      .catch((err) => ({ skipped: "evaluation failed: " + (err && err.message ? err.message : String(err)) }));
  };

  return { installAxe, installOracle, ensureInstrumented, waitForDeck, readTargets, gradePage, gradeContrast, isAtRest,
    reloadWithoutInterception, hitTargets, textBoxes, applyZoom };
};

// The two scans see different slides: a violation is the union (the same node graded twice is one finding),
// and a rule's coverage is the best either scan managed, not the last.
  export const mergeViolations = (a, b) => {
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

  export const mergePasses = (a, b) => {
    const byId = new Map();
    for (const rule of [].concat(a || [], b || [])) {
      byId.set(rule.id, Math.max(byId.get(rule.id) || 0, rule.nodes || 0));
    }
    return [...byId.entries()].map(([id, nodes]) => ({ id, nodes }));
  };
