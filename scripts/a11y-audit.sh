#!/usr/bin/env bash
# story: e05s01
# e05 gate: grade the reading surface against WCAG 2.2 AA with axe-core and fail on findings.
#
# Why this script exists: ADR-0001 commits the reader surface to WCAG 2.2 AA and lists eleven
# obligations. scripts/feed-audit.sh — the only accessibility-adjacent gate in the repo — runs a real
# browser but says so itself at :209: "Accessibility is *not* judged here: impeccable is an
# anti-pattern detector, not an accessibility checker." So the promise and its enforcement were
# pointing at different things, and CI asserted "every ADR is referenced" without ever asking whether
# the promise held.
#
# Exit codes are the same contract as feed-audit.sh, and the distinction is the point:
#   0  clean — every graded viewport returned a verdict and nothing failed
#   1  harness failure — the run graded nothing, so nothing may be called clean
#   2  findings present
# A gate that could only ever print "harness failure" would be indistinguishable from one that passed,
# which is the e04 post-deploy-smoke failure initiative i02 keeps re-meeting.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_URL="${A11Y_AUDIT_URL:-http://localhost:3000/feed}"
PORT_BASE="${A11Y_AUDIT_CDP_PORT:-9334}"
AXE_SRC="${A11Y_AXE_SRC:-${ROOT}/node_modules/axe-core/axe.min.js}"
PAGE_SOURCE="${ROOT}/scripts/lib/a11y-axe-page.js"
# The WCAG generations to grade, as axe *tag* names — ADR-0001 names the level, and axe selects rules by
# the tags they carry. They are applied in the page world (scripts/lib/a11y-axe-page.js) because that is
# where axe.run reads them; this default is injected as data, so one declaration governs both.
A11Y_AUDIT_RULES="${A11Y_AUDIT_RULES:-wcag2a,wcag2aa,wcag22aa}"
# Two viewports, always both. e02's layout contract makes the app a phone-first swipe deck below 1024px
# and a wide read at or above it, with different type sizes and different controls per branch, so a
# single-viewport audit measures a product that does not exist. The narrow scan is also what proves the
# mobile half is not silently skipped: at 390x844 the flagship keyboard hint is absent from the DOM
# (src/components/cards/SummaryCard.tsx:507 renders it inside the `if (isWide)` branch at :467), and the
# report says so rather than implying it was graded.
VIEWPORTS="${A11Y_AUDIT_VIEWPORTS:-390x844 1280x800}"
# Named surfaces to report on, as label=selector. The default is the flagship keyboard hint: a CSS
# attribute match on its Tailwind arbitrary-value class, because the class contains [ ] # and / and
# cannot be written as a plain selector without escaping.
TARGETS="${A11Y_AUDIT_TARGETS:-flagship-hint=p[class*=\"text-[#5B6B61]/70\"]}"
# A cold `tsx server.ts` + Vite boot answers slower than a dead port refuses, so the preflight wait is
# operator-tunable — the same knob feed-audit.sh documents.
A11Y_AUDIT_TIMEOUT="${A11Y_AUDIT_TIMEOUT:-10}"

# Preflight: axe only criticises what it can see. With nothing answering, Chrome renders its own error
# page, axe finds no violations in it, and the gate reports a clean surface over a dead app.
if ! curl -sf --max-time "$A11Y_AUDIT_TIMEOUT" -o /dev/null "$BASE_URL"; then
  echo "a11y: no server answering at ${BASE_URL}." >&2
  echo "a11y: start it with \`npm run dev\`, or point A11Y_AUDIT_URL at the running app." >&2
  EXIT_CODE=1
  exit "$EXIT_CODE"
fi

if [[ ! -f "$PAGE_SOURCE" ]]; then
  echo "a11y: missing ${PAGE_SOURCE}; the page-world audit script is part of this gate." >&2
  EXIT_CODE=1
  exit "$EXIT_CODE"
fi

# One browser discovery for the repo. The path travels in the environment, never inside the evaluated
# source: interpolating it (import '${ROOT}/...') would put an unchecked string into JS code, where a
# checkout path containing a quote would have been syntax — or code — rather than a filename.
scan_viewport() {
  local spec="$1" port="$2"
  local width="${spec%x*}" height="${spec#*x}"
  A11Y_AUDIT_RESOLVER="${ROOT}/scripts/lib/headless-browser.mjs" \
  A11Y_PAGE_SOURCE="$PAGE_SOURCE" \
  A11Y_AXE_SRC="$AXE_SRC" \
  A11Y_AUDIT_URL="$BASE_URL" \
  A11Y_AUDIT_CDP_PORT="$port" \
  A11Y_AUDIT_WIDTH="$width" \
  A11Y_AUDIT_HEIGHT="$height" \
  A11Y_AUDIT_RULES="$A11Y_AUDIT_RULES" \
  A11Y_AUDIT_TARGETS="$TARGETS" \
    node --input-type=module -e '
      import { pathToFileURL } from "node:url";
      import fs from "node:fs";

      const vp = process.env.A11Y_AUDIT_WIDTH + "x" + process.env.A11Y_AUDIT_HEIGHT;
      const say = (line) => process.stdout.write(line + "\n");
      const harnessFail = (why) => {
        // The words matter: a run that graded nothing must never be described as clean, and the
        // operator has to learn which instrument went missing.
        say("a11y: " + vp + " — harness failure: " + why);
        process.exitCode = 1;
      };

      const resolver = process.env.A11Y_AUDIT_RESOLVER;
      if (!resolver) {
        harnessFail("A11Y_AUDIT_RESOLVER unset; scripts/lib/headless-browser.mjs was never located");
        process.exit(1);
      }
      const mod = await import(pathToFileURL(resolver).href);
      const rules = (process.env.A11Y_AUDIT_RULES || "").split(",").map((s) => s.trim()).filter(Boolean);

      let launched = null;
      let cdp = null;
      try {
        launched = mod.launchHeadlessChrome(Number(process.env.A11Y_AUDIT_CDP_PORT), {
          width: Number(process.env.A11Y_AUDIT_WIDTH),
          height: Number(process.env.A11Y_AUDIT_HEIGHT),
        });
        cdp = mod.makeCdp(await mod.openPageTarget(Number(process.env.A11Y_AUDIT_CDP_PORT)));
        await cdp.ready;
        await cdp.send("Page.enable");
        await cdp.send("Page.navigate", { url: process.env.A11Y_AUDIT_URL });
        await mod.waitForPage(cdp, "document.readyState === \"complete\"", 30000, "page load");

        // axe is injected AFTER navigation, and its presence is then verified. window.axe does not
        // survive Page.navigate, so an injector that runs before it leaves every page grading nothing.
        const axePath = process.env.A11Y_AXE_SRC || "";
        if (axePath && fs.existsSync(axePath)) {
          await mod.evaluate(cdp, fs.readFileSync(axePath, "utf8"), 120000);
        }
        const instrument = await mod.evaluate(
          cdp,
          "typeof window.axe !== \"undefined\" && typeof window.axe.run === \"function\"",
        );
        if (!instrument) {
          harnessFail("axe global absent after navigation; the page was never graded");
          process.exit(1);
        }

        // Rules arrive as data on a page global, so the buckets live in exactly one place.
        await mod.evaluate(cdp, "window.__A11Y_RULES__ = " + JSON.stringify(rules));
        const pageSource = fs.readFileSync(process.env.A11Y_PAGE_SOURCE, "utf8");
        const verdict = await mod.evaluate(cdp, pageSource, 180000);

        if (!verdict || verdict.ok !== true) {
          harnessFail("the page-world audit returned no verdict (" + (verdict && verdict.reason) + ")");
          process.exit(1);
        }

        // Named surfaces are reported per viewport, so a target that this viewport does not render is
        // recorded as absent instead of silently passing.
        for (const spec of (process.env.A11Y_AUDIT_TARGETS || "").split(",").filter(Boolean)) {
          const eq = spec.indexOf("=");
          if (eq < 1) continue;
          const label = spec.slice(0, eq);
          const selector = JSON.stringify(spec.slice(eq + 1));
          const seen = await mod.evaluate(
            cdp,
            "Boolean(document.querySelector(" + selector + "))",
          );
          say("a11y: " + vp + " — " + label + (seen ? " present" : " absent from DOM (not graded)"));
        }

        const incomplete = verdict.incomplete || [];
        const violations = verdict.violations || [];
        for (const rule of violations) {
          say(
            "a11y: " + vp + " — findings present: " + rule.id + " (" + (rule.impact || "unknown") +
            ") — " + rule.nodes.length + " node(s): " + rule.help,
          );
          for (const node of rule.nodes) {
            say("      " + (node.target || "(unscrolled node)") + " — " + String(node.detail).split("\n")[0]);
          }
        }
        if (incomplete.length > 0) {
          // Reported, never counted. axe cannot decide these from static DOM — gradient grounds, for
          // instance — and quietly folding them into either bucket would misstate the verdict.
          say(
            "a11y: " + vp + " — " + incomplete.length + " incomplete check(s), not counted as findings: " +
            incomplete.map((i) => i.id + "(" + i.nodes + ")").join(", "),
          );
        }
        if (violations.length === 0) {
          say("a11y: " + vp + " — clean — no WCAG AA findings");
          process.exitCode = 0;
        } else {
          process.exitCode = 2;
        }
      } catch (err) {
        harnessFail(String((err && err.message) || err));
        process.exitCode = 1;
      } finally {
        if (cdp) { try { cdp.close(); } catch { /* already gone */ } }
        if (launched) { try { mod.killChrome(launched); } catch { /* already gone */ } }
      }
    '
}

overall=0
index=0
for spec in $VIEWPORTS; do
  index=$((index + 1))
  port=$((PORT_BASE + index))
  rc=0
  scan_viewport "$spec" "$port" || rc=$?
  # A viewport that graded nothing outranks one that found something: with no measurement there is no
  # verdict to report either way.
  if [[ "$rc" -eq 1 ]]; then
    EXIT_CODE=1
    overall=1
  elif [[ "$rc" -ne 0 && "$overall" -ne 1 ]]; then
    EXIT_CODE=2
    overall=2
  else
    EXIT_CODE=0
  fi
done

if [[ "$overall" -eq 0 ]]; then
  echo "a11y: clean — no WCAG AA findings across ${index} viewport(s): ${VIEWPORTS}"
elif [[ "$overall" -eq 2 ]]; then
  echo "a11y: findings present across ${index} viewport(s): ${VIEWPORTS}"
else
  echo "a11y: harness failure — the run did not produce a verdict for every viewport" >&2
fi

exit "$EXIT_CODE"
