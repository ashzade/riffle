// Page driver for scripts/a11y-audit.sh: one viewport, one browser, one page, one verdict on stdout.
//
// This lives in a module rather than inside a `node -e` heredoc for the same reason the rest of
// scripts/lib is a module — the audit is a program with a dozen failure modes, and a program written
// inside a shell string cannot be read, linted, or split into functions that each do one thing.
//
// Every path and URL reaches this file through the environment and is read with process.env. Nothing
// operator-supplied is interpolated into evaluated source: a checkout path containing a quote would
// otherwise have been syntax — or code — rather than a filename.

import { pathToFileURL } from "node:url";
import fs from "node:fs";

const vp = process.env.A11Y_AUDIT_WIDTH + "x" + process.env.A11Y_AUDIT_HEIGHT;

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

// Named surfaces are reported per viewport, so a target this viewport does not render is recorded as
// absent instead of silently passing.
const reportTargets = async (mod, cdp, targets) => {
  for (const spec of targets) {
    const eq = spec.indexOf("=");
    if (eq < 1) continue;
    const label = spec.slice(0, eq);
    const selector = JSON.stringify(spec.slice(eq + 1));
    const seen = await mod.evaluate(cdp, "Boolean(document.querySelector(" + selector + "))");
    say("a11y: " + vp + " — " + label + (seen ? " present" : " absent from DOM (not graded)"));
  }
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
  if (incomplete.length === 0) return;
  // Reported, never counted. axe cannot decide these from static DOM — gradient grounds, for instance —
  // and quietly folding them into either bucket would misstate the verdict.
  say(
    "a11y: " + vp + " — " + incomplete.length + " incomplete check(s), not counted as findings: " +
    incomplete.map((i) => i.id + "(" + i.nodes + ")").join(", "),
  );
};

const reportVerdict = (verdict) => {
  const violations = verdict.violations || [];
  for (const rule of violations) reportViolation(rule);
  reportIncomplete(verdict.incomplete || []);
  if (violations.length === 0) {
    say("a11y: " + vp + " — clean — no WCAG AA findings");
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

const main = async () => {
  const mod = await loadResolver();
  let launched = null;
  let cdp = null;
  try {
    const page = await openPage(mod, Number(process.env.A11Y_AUDIT_CDP_PORT),
      Number(process.env.A11Y_AUDIT_WIDTH), Number(process.env.A11Y_AUDIT_HEIGHT));
    launched = page.launched;
    cdp = page.cdp;
    const verdict = await gradePage(mod, cdp);
    if (verdict === null) return;
    await reportTargets(mod, cdp, splitList(process.env.A11Y_AUDIT_TARGETS));
    process.exitCode = reportVerdict(verdict);
  } catch (err) {
    harnessFail(String((err && err.message) || err));
  } finally {
    if (cdp) { try { cdp.close(); } catch { /* already gone */ } }
    if (launched) { try { mod.killChrome(launched); } catch { /* already gone */ } }
  }
};

await main();
