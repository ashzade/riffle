#!/usr/bin/env bash
# sync-bugs-registry.sh — rebuild specs/bugs/registry.yaml + OKF concept bundles
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/python-env.sh"
source "$(dirname "${BASH_SOURCE[0]}")/lib/skill-common.sh"
resolve_repo_root
# --bugs <dir> (or BP_BUGS_ROOT) redirects the whole operation at a fixture tree so a harness can
# exercise the destructive paths without risking the real registry. Same reasoning as BP_SPECS_ROOT
# in sync-status-from-epics.sh.
BUGS="$REPO_ROOT/specs/bugs"
while [ $# -gt 0 ]; do
  case "$1" in
    --bugs) BUGS="${2:-}"; shift 2 ;;
    *) echo "sync-bugs-registry: unknown flag: $1" >&2; exit 2 ;;
  esac
done
BUGS="${BP_BUGS_ROOT:-$BUGS}"
[ -d "$BUGS" ] || { echo "sync-bugs-registry: no such bugs directory: $BUGS" >&2; exit 2; }
mkdir -p "$BUGS"

$PYTHON - "$BUGS" "$REPO_ROOT" <<'PY'
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[2]) / "scripts" / "lib"))
from atomic_write import atomic_write_text

bugs_dir = Path(sys.argv[1])
repo_root = Path(sys.argv[2])

# ---- Phase 1: Build registry.yaml ----
entries = []
skipped = []

# Two on-disk conventions exist. Frontmatter is what this script emits; the **bold**-key header is
# what every real specs/bugs/BUG-*.md actually uses (14 of them, hand-written across the e01–e04
# arcs). A parser that recognises only the first silently produces zero entries — and used to
# overwrite the registry with that empty list.
BOLD = re.compile(r"^\*\*(Date|Severity|Priority|Scope|Status|Story|found by|component):\*\*\s*(.*)$", re.M | re.I)
# A third convention: `- key: value` bullet metadata directly under the H1 (the two oldest reports).
BULLET = re.compile(r"^-\s+(bug_id|date|severity|priority|scope|status|summary|story):\s+(.*)$", re.M | re.I)
ID_RE = re.compile(r"BUG-(\S+?)(?:__|:|$)")


def _story(raw):
    """`e04s03 — why the ledger could not attribute anything` -> `e04s03`.

    Reports carry a bare id, or an id followed by an em-dash clause. The registry keeps the id so a
    `grep -q '<story>'` gate reads provenance rather than prose.
    """
    return re.match(r"\s*([A-Za-z0-9][A-Za-z0-9-]*)", raw or "").group(1) if re.match(r"\s*[A-Za-z0-9]", raw or "") else ""


def parse_frontmatter(text):
    if not text.startswith("---"):
        return None
    end = text.find("---", 3)
    if end < 0:
        return None
    data = {}
    for line in text[3:end].splitlines():
        if ":" not in line:
            continue
        k, _, v = line.partition(":")
        data[k.strip()] = v.strip().strip('"').strip("'")
    return data


def heading_fields(text, path):
    """H1 title + bug id, from either `# BUG-<id> — title` or `# <title>` with the id in the filename."""
    heading = ""
    for line in text.splitlines():
        if line.startswith("# "):
            heading = line[2:].strip()
            break
    m = ID_RE.search(heading) or ID_RE.search(path.stem)
    bug_id = m.group(1) if m else path.stem.replace("BUG-", "")
    title = heading
    for pat in (rf"^BUG-{re.escape(bug_id)}\s*[—:\-]\s*", rf"^BUG-{re.escape(bug_id)}\s*"):
        title = re.sub(pat, "", title)
    return bug_id, title.strip() or path.stem


def parse_bullet_metadata(text, path):
    fields = {}
    for key, value in BULLET.findall(text):
        fields[key.lower()] = value.strip().strip('"').strip("'")
    if not fields:
        return None
    bug_id, title = heading_fields(text, path)
    return {
        "bug_id": fields.get("bug_id") or bug_id,
        "title": fields.get("summary") or title,
        "date": fields.get("date", ""),
        "severity": (fields.get("severity") or "medium").split()[0].lower(),
        "priority": fields.get("priority") or "P2",
        "scope": fields.get("scope") or "general",
        "status": fields.get("status") or "open",
        "story": _story(fields.get("story", "")),
    }


def parse_bold_header(text, path):
    fields = {}
    for key, value in BOLD.findall(text):
        fields[key.lower()] = value.strip()
    if not fields:
        return None
    bug_id, title = heading_fields(text, path)
    # Two spellings in the wild: **Severity:** high, and **Severity:** P2 — prose on the same line.
    sev = fields.get("severity", "medium")
    data = {
        "bug_id": bug_id,
        "title": title,
        "date": fields.get("date", ""),
        "severity": sev.split()[0].strip("·").lower() if sev else "medium",
        "priority": fields.get("priority") or "P2",
        "scope": fields.get("scope") or fields.get("component") or "general",
        "status": fields.get("status") or "open",
        "story": _story(fields.get("story", "")),
    }
    if not data["bug_id"]:
        return None
    return data


reports = [p for p in sorted(bugs_dir.glob("BUG-*.md")) if ".okf" not in p.name]

for path in reports:
    text = path.read_text(encoding="utf-8")
    data = parse_frontmatter(text) or parse_bold_header(text, path) or parse_bullet_metadata(text, path)
    if data is None:
        skipped.append(path.name)
        continue
    bug_id = data.get("bug_id") or path.stem.replace("BUG-", "")
    entry = {
        "bug_id": bug_id,
        "date": data.get("date", ""),
        "severity": data.get("severity", "medium"),
        "priority": data.get("priority", "P2"),
        "scope": data.get("scope", "general"),
        "summary": data.get("title") or path.stem,
        "status": data.get("status", "open"),
        # The story is the finding's provenance. e04s02's task gate asserts
        # `grep -q 'e04s02' specs/bugs/registry.yaml`, which the hand-written registry satisfied only
        # because its summary prose happened to mention the story id. A field keeps that promise
        # without smuggling provenance into prose, and every BUG-*.md now declares one.
        "story": data.get("story", ""),
        "file": f"specs/bugs/{path.name}",
    }
    for opt in ("files_changed", "approach", "risk_level", "commit_message"):
        if data.get(opt):
            entry[opt] = data[opt]
    entries.append(entry)

out = bugs_dir / "registry.yaml"

# Fail closed. Phase 1 above `continue`s past every BUG-*.md that does not open with a `---`
# frontmatter block, and the real specs/bugs/*.md files are written with **bold** key headers, not
# frontmatter. Left unchecked, a run that parsed nothing would replace a populated registry with
# `bugs:` and report success — the same destructive fail-open this repo has now fixed twice in
# scripts/generate-allure-report.sh and scripts/sync-status-from-epics.sh. Refuse, and say what to do.
existing = out.read_text(encoding="utf-8") if out.exists() else ""
existing_entries = len(re.findall(r"^\s*-\s+(?:bug_)?id:", existing, flags=re.M))
if not entries:
    # Parsed nothing. That is a failure whether or not a registry exists to protect — an empty
    # `bugs:` is the same verdict of "no bugs ever happened", and a run against a directory with no
    # reports in it means the directory was wrong, not that the backlog is empty.
    reason = (
        f"the registry holds {existing_entries} entries"
        if existing_entries
        else "the registry is empty too, so this run had no input"
    )
    print(
        f"sync-bugs-registry: REFUSING to write {out} — parsed 0 of {len(reports)} BUG-*.md and "
        f"{reason}. Unparseable: {', '.join(skipped) or '(none)'}",
        file=sys.stderr,
    )
    sys.exit(1)
elif existing_entries and len(entries) < existing_entries:
    # A rebuild that loses rows is a parse gap, not a deletion. Say so instead of shipping it.
    print(
        f"sync-bugs-registry: REFUSING to shrink {out} — parsed {len(entries)} of "
        f"{existing_entries} existing entries. Unparseable: {', '.join(skipped) or '(none)'}",
        file=sys.stderr,
    )
    sys.exit(1)

def q(value):  # single-quoted YAML scalar; summaries are prose, so keep each on one line
    text = " ".join(str(value).split())
    return "'" + text.replace("'", "") + "'"


lines = [
    "# AUTO-GENERATED by sync-bugs-registry.sh from specs/bugs/BUG-*.md headers.",
    "# Schema matches the hand-written registry it replaced: bug_id/date/severity/priority/",
    "# scope/summary/status/story/file, read by scripts/generate-allure-report.sh via simple_yaml.",
    "bugs:",
]
for e in entries:
    # bug_id and date carry colons (2026-11-30T01-10-00Z); unquoted, lib/simple_yaml.py reads the
    # part before the first colon as the value and mangles the id.
    lines.append(f"- bug_id: {q(e['bug_id'])}")
    if e.get("date"):
        lines.append(f"  date: {q(e['date'])}")
    lines.append(f"  severity: {e['severity']}")
    lines.append(f"  priority: {q(e['priority'])}")
    lines.append(f"  scope: {q(e['scope'])}")
    lines.append(f"  summary: {q(e['summary'])}")
    lines.append(f"  status: {q(e['status'])}")
    if e.get("story"):
        lines.append(f"  story: {q(e['story'])}")
    lines.append(f"  file: {e['file']}")
    for opt in ("files_changed", "approach", "risk_level", "commit_message"):
        if e.get(opt):
            lines.append(f"  {opt}: {q(e[opt])}")
lines.append("")
atomic_write_text(out, "\n".join(lines))
print(f"sync-bugs-registry: {len(entries)} bugs -> {out}")

# ---- Phase 2: Emit OKF concept bundles (e45s03) ----
okf_count = 0
for e in entries:
    bug_id = e["bug_id"]
    slug = bug_id.replace("BUG-", "").lower()
    bundle_path = bugs_dir / f"{bug_id}.okf.md"

    title_escaped = e["summary"].replace('"', "'")
    refs = f"    - {e['file']}"

    bundle = f"""---
okf_kind: concept
okf_version: "0.1"
type: Bug
id: "{bug_id}"
title: "{title_escaped}"
category: bug
tier: extended
severity: {e["severity"]}
status: {e["status"]}
generator: scripts/sync-bugs-registry.sh
references:
{refs}
---

# {title_escaped}

**Bug:** {bug_id} | **Severity:** {e["severity"]} | **Status:** {e["status"]} | **Scope:** {e.get("scope", "general")}
**Tier:** extended

See `specs/bugs/{bug_id}.md` for full investigation and fix details.
"""
    atomic_write_text(bundle_path, bundle)
    okf_count += 1

print(f"sync-bugs-registry: {okf_count} OKF concept bundles -> {bugs_dir}/")
PY
