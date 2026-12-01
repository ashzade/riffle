// The accessibility baseline: a record of findings the gate already makes, each with an owner, so that a
// red run means "new" rather than "this gate is useless and someone should switch it off".
//
// The shape is borrowed from specs/verifications/FEED_AUDIT_BASELINE.md, which does the same job for the
// legibility gate. One deliberate difference: that gate's waiver lives in .impeccable/config.json, whose
// vocabulary is impeccable rules and routes and has nowhere to put a WCAG success criterion or an owning
// story. Putting a11y waivers there would drop exactly the two columns that make a waiver accountable, so
// the record and the waiver are the same table, in the same markdown file, and this module is the parser.
//
// Two rules govern what counts as a waiver:
//
//   1. A row only waives the rule id at the viewport it was measured on, on the route it was measured
//      on. The feed changes shape between 390x844 and 1280x800 — the flagship hint exists in one layout
//      and not the other — so a number measured on one surface says nothing about another.
//   2. A row whose scope is everything waives nothing. `*` in the Route column is a suppression dressed
//      as a waiver, which is the defect the cream-palette bug record already had to write down once.
import fs from "node:fs";

// Routes that mean "everywhere". An audited pathname of `/` is a real route and is not in this set; the
// fixture server and a single-page app can both legitimately live there.
const PROJECT_WIDE = new Set(["*", "**", "all", "any", "everywhere", "project-wide"]);

// Rule ids in a markdown record get written `like this`, and an emphasis marker must not be able to turn a
// waiver into a silently unreadable row. Cells are un-adorned before they are compared.
const plain = (cell) => {
  // Trim first: the anchors below are end-of-cell, and a markdown cell is padded with spaces.
  let v = cell.trim();
  // A cell that is nothing but stars is the suppression token PROJECT_WIDE looks for. Un-adorn it and the
  // row becomes a 6-field row, which fails for a different reason than the one the disarm test names.
  if (/^\*+$/.test(v)) return v;
  // Every marker, not only the outermost pair. A record cell spells its evidence as inline code — "ink
  // `#8c9790` on ground `#ffffff`" — and stripping just the ends printed "ground `#ffffff at", half a
  // markdown sentence, in the line that quotes the waiver to a reviewer.
  v = v.replace(/[`*_]/g, "");
  return v.trim();
};

const RULE_ID = /^[a-z][a-z0-9-]*$/;
const VIEWPORT = /^\d+x\d+$/;
const SC = /^\d+(\.\d+)+$/;

// A findings row is the seven canonical columns, optionally preceded by a row number. The table is found
// by its header rather than by row shape: the record also carries tables for measurements that pass, and
// reading those as waivers would turn "we measured this and it is fine" into "we agree not to check".
const HEADER = ["rule", "wcag sc", "viewport", "measured", "source", "route", "owner"];

const headerCells = (cells) => {
  const body = /^#$/i.test(cells[0]) ? cells.slice(1) : cells;
  return body.length === HEADER.length && body.every((c, i) => c.toLowerCase() === HEADER[i]);
};

const toRow = (cells, line, problems) => {
  const body = /^\d+$/.test(cells[0]) ? cells.slice(1) : cells;
  if (body.length !== HEADER.length) {
    // A table row with the wrong arity is not a waiver. Say so rather than guessing which column shifted.
    problems.push("line " + line + ": expected " + HEADER.length + " fields (" + HEADER.join(", ") + "), saw " + body.length);
    return null;
  }
  const [rule, sc, viewport, measured, source, route, owner] = body;
  if (!RULE_ID.test(rule)) {
    problems.push("line " + line + ": " + JSON.stringify(rule) + " is not an axe rule id");
    return null;
  }
  if (!SC.test(sc)) problems.push("line " + line + ": " + JSON.stringify(sc) + " is not a WCAG success criterion");
  if (!(VIEWPORT.test(viewport) || viewport === "any")) {
    problems.push("line " + line + ": viewport " + JSON.stringify(viewport) + " must be WxH or 'any'");
  }
  if (!owner || !/e\d|\bwontfix\b/i.test(owner)) {
    problems.push("line " + line + ": row for " + rule + " names no owning epic in its Owner column");
  }
  return { rule, sc, viewport, measured, source, route, owner, line, projectWide: PROJECT_WIDE.has(route) };
};

// Parse the findings table out of the baseline record. Anything outside that one table is prose or another
// measurement, and prose is where the reasoning for a waiver belongs.
export const parseBaseline = (text) => {
  const rows = [];
  const problems = [];
  const lines = String(text || "").split("\n");
  let inFindingsTable = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) {
      inFindingsTable = false;
      continue;
    }
    const cells = line.split("|").map(plain).filter((c) => c.length > 0);
    if (cells.length === 0) continue;
    if (headerCells(cells)) {
      inFindingsTable = true;
      continue;
    }
    if (!inFindingsTable) continue;
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue; // separator row
    const row = toRow(cells, i + 1, problems);
    if (row) rows.push(row);
  }
  return { rows, problems };
};

// Read the record from disk. A missing file is reported, not treated as an empty list, so the run can say
// "nothing was waived because there was no baseline" instead of looking quiet about it.
export const loadBaseline = (file) => {
  if (!file) return { file: "", rows: [], problems: [], missing: false };
  let text;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch {
    return { file, rows: [], problems: [], missing: true };
  }
  const parsed = parseBaseline(text);
  return { file, rows: parsed.rows, problems: parsed.problems, missing: false };
};

// The waiver for one finding on one surface, or null. Project-wide rows never match: refusing them is the
// point of keeping the route column at all.
// The ratio a finding actually measured, whichever instrument worded it. axe writes "insufficient color
// contrast of 3.02"; the pixel oracle writes "measured 3.02:1 (floor 4.5:1)". Both put the number first.
const NODE_RATIO = /(?:measured|contrast of|contrast ratio of)[^\d]*(\d+\.\d+)/;
// A row is ratio-scoped when it writes its Measured cell as ratios ("3.02:1"). A cell like
// "maximum-scale=1.0, user-scalable=no" describes a tag, not a number, so that row stays rule-level.
const rowRatios = (measured) =>
  [...String(measured || "").matchAll(/(\d+\.\d+)\s*:1/g)].map((m) => m[1]);
const nodeRatios = (nodes) =>
  (nodes || [])
    .map((n) => String((n && n.detail) || "").match(NODE_RATIO))
    .filter(Boolean)
    .map((m) => m[1]);

/**
 * Does a matching row cover this finding?
 *
 * Keying rows by rule id is what keeps server-driven deck drift from turning CI red. On its own it would
 * also waive a second, worse violation added next week — green on exactly the change the gate exists to
 * catch. So a row that records ratios waives those ratios and nothing else, and a finding that carries no
 * ratio against a ratio-bearing row is not waived either: the gate does not fail open.
 */
export const waiverCovers = (row, nodes) => {
  const allowed = rowRatios(row.measured);
  if (allowed.length === 0) return { covered: true, why: "" };
  const seen = nodeRatios(nodes);
  if (seen.length === 0) {
    return {
      covered: false,
      why: "the baseline records " + allowed.join(", ") + " for this rule but the finding carried no measured ratio",
    };
  }
  const extra = [...new Set(seen.filter((r) => !allowed.includes(r)))];
  if (extra.length === 0) return { covered: true, why: "" };
  return {
    covered: false,
    why: "the baseline waives " + allowed.join(", ") + "; this run also measured " + extra.join(", "),
  };
};

export const findWaiver = (baseline, { rule, viewport, route }, nodes = []) => {
  const row = (baseline.rows || []).find(
    (r) =>
      !r.projectWide &&
      r.rule === rule &&
      (r.viewport === viewport || r.viewport === "any") &&
      r.route === route,
  );
  if (!row) return null;
  const { covered, why } = waiverCovers(row, nodes);
  return covered ? row : { ...row, uncoveredBy: why };
};

// Rows that could apply to this surface and matched nothing. A waiver outliving its fix is a hole in the
// record, so the run reports them for deletion rather than letting them quietly accumulate.
export const staleWaivers = (baseline, { viewport, route }, usedRules) =>
  (baseline.rows || []).filter(
    (row) =>
      !row.projectWide &&
      row.route === route &&
      (row.viewport === viewport || row.viewport === "any") &&
      !usedRules.has(row.rule),
  );
