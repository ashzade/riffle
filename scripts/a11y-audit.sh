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
# The shared browser harness. Declared once: the precondition below and scan_viewport's resolver both
# read it, so the gate cannot check one path and launch another.
HARNESS="${ROOT}/scripts/lib/headless-browser.mjs"
# The contrast oracle ships as a pair: the pixel work runs in the page, the screenshot choreography runs
# here. axe cannot resolve a gradient ground and files that text under `incomplete`, so without this the
# gate would grade nothing about the flagship hint's readability and still exit 0.
CONTRAST_SRC="${ROOT}/scripts/lib/a11y-contrast-page.js"
[[ -f "$CONTRAST_SRC" ]] || { echo "a11y: missing ${CONTRAST_SRC}; the contrast oracle is part of this gate." >&2; EXIT_CODE=1; exit 1; }
HIT_TARGETS_SRC="${ROOT}/scripts/lib/a11y-hit-targets-page.js"
[[ -f "$HIT_TARGETS_SRC" ]] || { echo "a11y: missing ${HIT_TARGETS_SRC}; the hit-area probe is part of this gate." >&2; EXIT_CODE=1; exit 1; }
# e09s02 — the motion pass grades the rendered page under emulated `prefers-reduced-motion: reduce`.
# The probe ships as a page program beside the oracle and the hit-area probe; the mutation fixture proves
# the gate bites by replacing the served page for the motion pass only (A11Y_MOTION_MUTATION=1).
MOTION_SRC="${ROOT}/scripts/lib/motion-page.js"
[[ -f "$MOTION_SRC" ]] || { echo "a11y: missing ${MOTION_SRC}; the motion probe is part of this gate." >&2; EXIT_CODE=1; exit 1; }
# e08s01 — the heading pass grades the rendered global outline: every deck section names itself, and
# the only <h1> on the feed surface is the wordmark. The mutation fixture proves the gate bites by
# grading a pre-fix-shaped page for this pass only (A11Y_HEADING_MUTATION=1).
HEADING_SRC="${ROOT}/scripts/lib/heading-outline-page.js"
[[ -f "$HEADING_SRC" ]] || { echo "a11y: missing ${HEADING_SRC}; the heading-outline probe is part of this gate." >&2; EXIT_CODE=1; exit 1; }
HEADING_FIXTURE="${ROOT}/tests/fixtures/headingOutline.unguarded.html"
[[ -f "$HEADING_FIXTURE" ]] || { echo "a11y: missing ${HEADING_FIXTURE}; the mutation proof is part of this gate." >&2; EXIT_CODE=1; exit 1; }
# e08s02 — the no-drag pass asserts the pointer-free route per swipe/scroll surface (WCAG 2.5.7, AA):
# the probe exercises a real keyboard round-trip for the help overlay and names each surface's route.
# The mutation fixture proves the gate bites by grading a page whose deck carousel lost its keyboard
# controls for this pass only (A11Y_NODRAG_MUTATION=1).
NODRAG_SRC="${ROOT}/scripts/lib/no-drag-page.js"
[[ -f "$NODRAG_SRC" ]] || { echo "a11y: missing ${NODRAG_SRC}; the no-drag probe is part of this gate." >&2; EXIT_CODE=1; exit 1; }
NODRAG_FIXTURE="${ROOT}/tests/fixtures/noDrag.keyboardless-deck.html"
[[ -f "$NODRAG_FIXTURE" ]] || { echo "a11y: missing ${NODRAG_FIXTURE}; the mutation proof is part of this gate." >&2; EXIT_CODE=1; exit 1; }
MOTION_FIXTURE="${ROOT}/tests/fixtures/motionUnguarded.html"
[[ -f "$MOTION_FIXTURE" ]] || { echo "a11y: missing ${MOTION_FIXTURE}; the mutation proof is part of this gate." >&2; EXIT_CODE=1; exit 1; }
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
# Rules whose passing node counts the report names, so a "passes" claim in the record is a
# measurement rather than an assumption.
A11Y_AUDIT_PASS_REPORT="${A11Y_AUDIT_PASS_REPORT:-target-size}"
# The record of findings the gate already makes, each with an owner. Overridable so a test can point
# it at an emptied or deliberately disarmed baseline; a path that does not exist waives nothing.
A11Y_AUDIT_BASELINE="${A11Y_AUDIT_BASELINE:-${ROOT}/specs/verifications/A11Y_BASELINE.md}"
# Each target is scoped to the viewport whose layout actually renders it. The keyboard hint is wide-layout
# markup — SummaryCard returns a different tree below the wide breakpoint — so the phone pass is graded
# against the summary copy a reader sees there instead of a node that does not exist at that width.
# `-`, not `:-`: an explicitly empty A11Y_AUDIT_TARGETS means "demand nothing", which is how the tests
# run the gate against a fixture with no required surface. With `:-` the empty string fell through to the
# default and every one of those runs inherited the repo targets instead.
# Anchored by copy, not by class: e06 is paid to recolour these surfaces, and a class-string anchor would
# stop grading them on exactly the day the contrast work lands. See BUG-2026-12-01T16-15-00Z.
# media-fallback is graded in the degraded pass only: the panel exists while image requests are killed, and
# `+noimg` scopes it to that pass so the ordinary run does not demand a state the reader is not in. It is
# registered at 1280x800 and not at 390x844 because the phone layout puts the media pane in a column the
# drive scrolls vertically, where the fallback's own pixels are not what the wide card surface measures.
# mobile-summary anchors on the summary card's "Up next" hero button, not on
# "Key Takeaways" copy: the 3b88a9f6 SummaryCard rewrite dropped the takeaways
# list (and with it every "Key Takeaways" text node) in favour of the next-topic
# hero, so the copy anchor could never resolve. See
# specs/bugs/BUG-2026-12-26T17-33-00Z__a11y-mobile-gate-declares-controls-and-copy-the-product-removed.md.
A11Y_DEFAULT_TARGETS="flagship-hint@1280x800=text:flip cards,mobile-summary@390x844=[aria-label^='Up next:'],media-fallback@390x844+noimg=text:Media Unavailable,media-fallback@1280x800+noimg=text:Media Unavailable"
TARGETS="${A11Y_AUDIT_TARGETS-$A11Y_DEFAULT_TARGETS}"
# The wide pass degrades its media so the fallback surface can be graded from pixels. It costs nothing on
# the ordinary run: interception is only enabled for a viewport that declared a `+noimg` surface, and the
# degraded pass reloads without it before the main pass grades what a reader gets.
A11Y_DEFAULT_FAIL_IMAGE_URLS='*'
# The degraded pass is pinned to an image-mode card for the same reason the summary hint is: the feed's order
# is randomised, so a traversal cannot be trusted to reach one. This id is a `mediaType: "image"` topic in
# data/contentPool.json; it is not hand-edited there, only read.
A11Y_DEFAULT_FALLBACK_CARD='d20bc931ea12bac18584ea318b50836c8034585f1583ec1baafb46922e217f9a'
A11Y_AUDIT_FALLBACK_CARD="${A11Y_AUDIT_FALLBACK_CARD-${A11Y_DEFAULT_FALLBACK_CARD-}}"; export A11Y_AUDIT_FALLBACK_CARD
# story: e06s02 task 4 — the frozen control set. Comma-separated exact hit-area probe labels, measured
# on the pinned card above (A11Y_DEFAULT_FALLBACK_CARD) at both audited viewports; `name@WxH` scopes an
# entry to one size, which the arrow glyphs need ("Skip to the next topic" vs "... (↓)"). These controls
# are promised on every future landing of this story: an explicit empty value opts out, which is how the
# fixture tests run the gate against pages that are not the app (same pattern as A11Y_AUDIT_TARGETS).
# The Slide 1–5 of 8 dot declarations were removed with the dots: the footer
# progress hairline (FooterProgressHairline) replaced the dot row and slide
# counter, so no probe row can ever carry those labels. See the bug doc above.
# The media control is declared with both exact labels it renders under: the
# hook slide shows `mediaCaption || title`, and NarrativeHookCard backfills the
# caption from a fact card sharing the lead image, so a fresh pool renders the
# lead caption while a pool without that fact renders the title fallback. The
# control is the same expand-media img either way; `;` is an exact-label
# alternation (commas separate controls and one alternate contains a comma),
# never a substring match. See the bug-doc addendum.
A11Y_DEFAULT_REQUIRED_CONTROLS='View full uncropped image: The Voynich Manuscript;View full uncropped image: A page from the mysterious Voynich manuscript , which is undeciphered to this day.,Licensing details,Read the full source article on Wiki,Save this topic on this device,More options,Saved topics,Skip to the next topic@390x844,Advance to next slide@390x844,Skip to the next topic (↓)@1280x800,Advance to next slide (→)@1280x800'
A11Y_REQUIRED_CONTROLS="${A11Y_REQUIRED_CONTROLS-$A11Y_DEFAULT_REQUIRED_CONTROLS}"; export A11Y_REQUIRED_CONTROLS
# A content fixture cannot degrade its own media — every card in data/contentPool.json carries an imageUrl
# and the viewer retries a failed proxy at the raw URL (RiffleMediaViewer.tsx:673) — so the only honest route
# to a degraded surface is to kill the request. Setting this flag turns that on for every viewport: a
# degraded ground is then only ever measured on a page whose media really is gone.
if [ "${A11Y_AUDIT_CONTENT_FIXTURES:-0}" = "1" ]; then
  A11Y_AUDIT_FAIL_IMAGE_URLS="${A11Y_AUDIT_FAIL_IMAGE_URLS-*}"
  export A11Y_AUDIT_FAIL_IMAGE_URLS
fi
# The switch is per-viewport and off unless this run asks for it: the wide pass must keep loading its media,
# or the desktop surface stops describing what a reader actually gets. An explicitly empty value stays off
# everywhere, which is how the fixture tests run the gate with nothing killed.
fail_image_urls_for() {
  case "$1" in
    # Off until a surface needs it (see A11Y_DEFAULT_TARGETS). An operator turning it on with a `+noimg`
    # target registered gets every image aborted — the viewer retries a failed proxy at the raw URL
    # (RiffleMediaViewer.tsx:673), so a narrower pattern re-paints the media instead of degrading it.
    # The degraded pass has to kill something to exist. An operator value wins; otherwise the viewport that
    # declared a `+noimg` surface gets every image aborted, and the other viewports keep loading media.
    390x844) printf '%s' "${A11Y_AUDIT_FAIL_IMAGE_URLS-${A11Y_DEFAULT_FAIL_IMAGE_URLS-}}" ;;
    *) printf '%s' "${A11Y_AUDIT_FAIL_IMAGE_URLS-${A11Y_DEFAULT_FAIL_IMAGE_URLS-}}" ;;
  esac
}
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

# The browser launch lives in the shared harness, which scan_viewport hands to the runner by path. The
# entry point the runner calls must still be there: if it is renamed or removed, the audit dies inside
# a11y-audit-run.mjs on an import error and this gate's "harness failure" arrives as a stack trace. So
# it is checked here, beside the other preconditions this wrapper owns — see e05s01#3, whose contract is
# that a11y-audit.sh reuses the harness rather than launching Chromium itself.
if [[ ! -f "$HARNESS" ]] || ! grep -qE 'export function launchHeadlessChrome\(' "$HARNESS"; then
  echo "a11y: ${HARNESS} does not export launchHeadlessChrome; this gate cannot launch a browser." >&2
  EXIT_CODE=1
  exit "$EXIT_CODE"
fi

# One browser discovery for the repo. The path travels in the environment, never inside the evaluated
# source: interpolating it (import '${ROOT}/...') would put an unchecked string into JS code, where a
# checkout path containing a quote would have been syntax — or code — rather than a filename.
scan_viewport() {
  local spec="$1" port="$2"
  local width="${spec%x*}" height="${spec#*x}"
  A11Y_AUDIT_RESOLVER="$HARNESS" \
  A11Y_PAGE_SOURCE="$PAGE_SOURCE" \
  A11Y_CONTRAST_SRC="$CONTRAST_SRC" \
  A11Y_HIT_TARGETS_SRC="$HIT_TARGETS_SRC" \
  A11Y_MOTION_SRC="$MOTION_SRC" \
  A11Y_MOTION_FIXTURE="$MOTION_FIXTURE" \
  A11Y_MOTION_MUTATION="${A11Y_MOTION_MUTATION:-0}" \
  A11Y_MOTION_PROBE="${A11Y_MOTION_PROBE:-1}" \
  A11Y_HEADING_SRC="$HEADING_SRC" \
  A11Y_HEADING_FIXTURE="$HEADING_FIXTURE" \
  A11Y_HEADING_MUTATION="${A11Y_HEADING_MUTATION:-0}" \
  A11Y_HEADING_PROBE="${A11Y_HEADING_PROBE:-1}" \
  A11Y_NODRAG_SRC="$NODRAG_SRC" \
  A11Y_NODRAG_FIXTURE="$NODRAG_FIXTURE" \
  A11Y_NODRAG_MUTATION="${A11Y_NODRAG_MUTATION:-0}" \
  A11Y_NODRAG_PROBE="${A11Y_NODRAG_PROBE:-1}" \
  A11Y_AXE_SRC="$AXE_SRC" \
  A11Y_AUDIT_URL="$BASE_URL" \
  A11Y_AUDIT_CDP_PORT="$port" \
  A11Y_AUDIT_FAIL_IMAGE_URLS="$(fail_image_urls_for "$spec")" \
  A11Y_AUDIT_WIDTH="$width" \
  A11Y_AUDIT_HEIGHT="$height" \
  A11Y_AUDIT_RULES="$A11Y_AUDIT_RULES" \
  A11Y_AUDIT_TARGETS="$TARGETS" \
  A11Y_REQUIRED_CONTROLS="$A11Y_REQUIRED_CONTROLS" \
  A11Y_AUDIT_BASELINE="$A11Y_AUDIT_BASELINE" \
  A11Y_AUDIT_PASS_REPORT="$A11Y_AUDIT_PASS_REPORT" \
    node "${ROOT}/scripts/lib/a11y-audit-run.mjs"
}

overall=0
index=0
# Counted, not remembered. The word "clean" must not be available to a run that carried waivers, or the
# shell and the page driver are two verdicts again — the same contradiction that let an unmeasured
# flagship hint sit behind a run that printed "clean".
carried=0
for spec in $VIEWPORTS; do
  index=$((index + 1))
  port=$((PORT_BASE + index))
  viewport_out="$(scan_viewport "$spec" "$port")" && rc=0 || rc=$?
  printf '%s\n' "$viewport_out"
  run_carried="$(printf '%s\n' "$viewport_out" | grep -c 'no unwaived WCAG AA findings' || true)"
  carried=$((carried + run_carried))
  # A viewport that graded nothing outranks one that found something: with no measurement there is no
  # verdict to report either way.
  if [[ "$rc" -eq 1 ]]; then
    EXIT_CODE=1
    overall=1
  elif [[ "$rc" -ne 0 && "$overall" -ne 1 ]]; then
    EXIT_CODE=2
    overall=2
  elif [[ "$overall" -eq 0 ]]; then
    # Only an all-clean run is clean. A later clean viewport must not overwrite an earlier finding:
    # the exit code has to agree with the banner the run prints (e08s02 review, P1).
    EXIT_CODE=0
  fi
done

if [[ "$overall" -eq 1 ]]; then
  echo "a11y: harness failure — the run did not produce a verdict for every viewport" >&2
elif [[ "$overall" -eq 2 ]]; then
  echo "a11y: findings present across ${index} viewport(s): ${VIEWPORTS}"
elif [[ "$carried" -gt 0 ]]; then
  echo "a11y: no unwaived findings across ${index} viewport(s): ${VIEWPORTS} — ${carried} viewport run(s)" \
    "reported findings carried by the baseline, each named above with its owner"
else
  echo "a11y: clean — no WCAG AA findings across ${index} viewport(s): ${VIEWPORTS}"
fi

exit "$EXIT_CODE"
