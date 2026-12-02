// story: e05s02
//
// How the accessibility audit talks about what it saw: one line per measurement on stdout, in the shape
// `scripts/a11y-audit.sh` and the CI log both grep.
//
// Three rules govern every line here, and they are the reason reporting lives apart from the driving:
//
//   1. A number is printed whether it passes or fails. A run that goes quiet when the ratio is good is
//      indistinguishable from a run that never took the ratio — which is how a 3.02:1 flagship hint sat
//      behind a green gate for a whole release cycle (BUG-2026-12-01T15-40-00Z).
//   2. A waiver is a named, scoped, measured thing, never a silence. A carried finding stays printed with
//      its owner; a baseline that waives nothing says so; a row whose finding has gone stale says so.
//   3. What could not be measured is announced, and outranks anything that was. "clean" is reserved for a
//      run that finished its work.
//
// The reporter is built with the viewport, the parsed baseline and the audited route, because all three are
// facts about the run rather than environment this module should reach for. `passReport` is the list of rules
// worth printing even when they pass — the gate's evidence that a threshold was measured, not waived.
import { findWaiver } from "./a11y-baseline.mjs";

export const createReporter = ({ viewport, baseline, route, passReport = [], write = (line) => process.stdout.write(line + "\n") }) => {
  const say = (line) => write("a11y: " + viewport + " — " + line);

  const violation = (rule) => {
    say("findings present: " + rule.id + " (" + (rule.impact || "unknown") + ") — " +
      rule.nodes.length + " node(s): " + rule.help);
    for (const node of rule.nodes) {
      say("      " + (node.target || "(unscrolled node)") + " — " + String(node.detail).split("\n")[0]);
    }
  };

  const incomplete = (rows) => {
    // `color-contrast` is reported here only when the oracle did not run. When it did, every node in that
    // bucket either became a finding or became an unresolved failure, and leaving the old line in place
    // would say "not counted as findings" about text this gate has now decided against.
    const rest = (rows || []).filter((i) => i.id !== "color-contrast");
    if (rest.length === 0) return;
    say(rest.length + " incomplete check(s), not counted as findings: " +
      rest.map((i) => i.id + "(" + i.nodes + ")").join(", "));
  };

  const passes = (rows) => {
    for (const id of passReport) {
      const hit = (rows || []).find((p) => p.id === id);
      // A rule that ran on nothing is announced as such. Silence here would read as "plenty passed".
      say("measured and passing: " + id + " — " + (hit ? hit.nodes : 0) +
        (hit && hit.nodes > 0 ? " node(s) met the threshold" : " node(s) in scope (nothing to grade)") +
        "; this is a measurement, not a waiver");
    }
  };

  // The only function allowed to call a viewport clean, and it takes the unresolved-contrast count so the
  // claim is impossible to make while the gate still owes a measurement. Before this, an unresolved run
  // printed "clean — no WCAG AA findings" and "the AA promise was not measured" in the same breath: two
  // verdicts, one of them false.
  const verdict = ({ violations, incomplete: incompleteRows, unresolved, oracleRan, passes: passRows }) => {
    passes(passRows);
    // A waived finding is still printed. The moment a waiver silences the line it waives, the record stops
    // being a record and becomes a mute button, which is how the gate gets switched off for good.
    const open = [];
    const waived = [];
    for (const rule of violations) {
      const waiver = findWaiver(baseline, { rule: rule.id, viewport, route }, rule.nodes);
      if (!waiver) open.push(rule);
      else if (waiver.uncoveredBy) {
        // The row matched the rule and the row did not match the defect. Saying so is the difference
        // between "we carry this one" and "we carry anything this rule can report".
        say("finding NOT waived: " + rule.id + " (" + rule.nodes.length + " node(s)) — " +
          waiver.uncoveredBy + "; owner " + waiver.owner);
        open.push(rule);
      } else waived.push({ rule, waiver });
    }
    for (const rule of open) violation(rule);
    for (const { rule, waiver } of waived) {
      say("finding waived by the baseline: " + rule.id + " (" + rule.nodes.length + " node(s)) — SC " +
        waiver.sc + ", recorded as " + waiver.measured + " at " + waiver.source + ", owner " + waiver.owner);
    }
    if (!oracleRan) incomplete(incompleteRows);

    if (unresolved.length > 0) {
      say("contrast unresolved on " + unresolved.length +
        " node(s): the AA promise was not measured, so this is not a pass");
      for (const row of unresolved) say("      " + (row.target || "(no selector)") + " — " + row.reason);
      // Outranks a finding. A red run at least means the instrument finished its work; this one did not.
      return 1;
    }
    if (open.length === 0 && waived.length === 0) {
      say("clean — no WCAG AA findings");
      return 0;
    }
    if (open.length === 0) {
      // Not clean. The findings exist and are carried by named owners; say which, so a green run here is
      // still a run somebody can read the reason for.
      say("no unwaived WCAG AA findings — " + waived.length + " carried by " + baseline.file +
        " with the owners named above");
      return 0;
    }
    return 2;
  };

  return { say, violation, incomplete, passes, verdict };
};
