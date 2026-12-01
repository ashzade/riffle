#!/usr/bin/env python3
"""story: e38s01 — deterministic spec-to-code coverage matrix builder (Python engine).

Parses release-plan.yaml + execution-status.yaml, greps codebase for story tags,
builds oracle-tiered coverage matrix, emits JSON + markdown + OKF wiki.

Usage: called by scripts/trace-stories.sh with positional args:
  python3 scripts/lib/trace-stories.py <repo_root> <matrix_json> <trace_md>
      <okf_dir> <strict> <mode>

Oracle tiers: Tier 1 explicit tag (high), Tier 2 file heuristic (medium), Tier 3 task ref (low).
"""

import json, os, re, subprocess, sys
from pathlib import Path
from datetime import datetime, timezone
import yaml
sys.path.insert(0, str(Path(__file__).resolve().parent))
from atomic_write import atomic_write_text  # noqa: E402

ROOT = Path(sys.argv[1])
MATRIX_JSON = Path(sys.argv[2])
TRACE_MD = Path(sys.argv[3])
OKF_DIR = Path(sys.argv[4])
STRICT = int(sys.argv[5])
MODE = sys.argv[6]

# --- 1. Parse YAML files → story inventory
_STRICT_UNIMPLEMENTED_STATUSES = frozenset({"backlog", "todo", "planned"})

UNIMPLEMENTED_STATUSES = frozenset({"backlog", "todo", "planned"})


def coverage_label(story):
    """`covered` claims implementation. A story nobody has built yet must not read that way just
    because a heuristic found its id in text — for a sliced-but-unbuilt story every link the matrix
    produces is the story's OWN spec, its task file, and bug records that merely mention the id.
    The strict gate already exempts these statuses; the descriptive label must agree with it, or a
    planned story looks satisfied in the wiki until someone reads `implementation_status`."""
    if story["status"] in UNIMPLEMENTED_STATUSES:
        return "unimplemented"
    return "covered" if story["link_count"] > 0 else "dark"

# The files this matrix is derived from. The provenance stamp is the last commit that touched them,
# so it moves when an input moved and stays put otherwise — including when this module's own generated
# output is committed (specs/ as a whole would not: the artefacts live inside specs/).
INPUT_PATHS = [
    "specs/release-plan.yaml",
    "specs/execution-status.yaml",
    "specs/epics",
    "specs/product",
]


def _generated_at() -> str:
    """Provenance stamp that does not move when nothing moved.

    These three artifacts are tracked, and scripts/test-trace-strict.sh regenerates them as part of a
    gate run. A wall-clock stamp therefore made every gate run dirty the tree, which is the same defect
    as a check that mutates what it checks (BUG-2026-11-30T02-10-00Z): with a clock in the bytes, no
    freshness comparison can ever say "current". Preference order:

      1. SOURCE_DATE_EPOCH — the reproducible-build convention, honoured for CI artefacts.
      2. the last commit that touched the matrix's inputs (see INPUT_PATHS).
      3. wall clock — only in a tree git knows nothing about.
    """
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch and epoch.isdigit():
        return datetime.fromtimestamp(int(epoch), timezone.utc).isoformat(timespec="seconds")
    try:
        proc = subprocess.run(
            ["git", "log", "-1", "--format=%cI", "--"] + INPUT_PATHS,
            cwd=str(ROOT), capture_output=True, text=True, timeout=10,
        )
        stamp = (proc.stdout or "").strip()
        if stamp:
            return datetime.fromisoformat(stamp).astimezone(timezone.utc).isoformat(timespec="seconds")
    except Exception:
        pass
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


GENERATED_AT = _generated_at()
GENERATED_DAY = GENERATED_AT.replace("T", " ").replace("+00:00", " UTC")

def _load_yaml(path: Path) -> dict:
    """Load a YAML file with PyYAML. Exits with code 1 if parse fails."""
    try:
        with open(str(path), encoding="utf-8") as f:
            return yaml.safe_load(f) or {}
    except Exception as e:
        print(f"trace-stories.py: ERROR parsing {path}: {e}", file=sys.stderr)
        sys.exit(1)

release = _load_yaml(ROOT / "specs" / "release-plan.yaml")
exec_status = _load_yaml(ROOT / "specs" / "execution-status.yaml")
# Story status lives under `stories:`; `development_status:` only holds phase
# metadata (current_iteration, phase, audit_passed). Reading the wrong key made
# every story resolve to "backlog", which made --strict skip all of them as
# unimplemented — the gate reported success while checking nothing.
dev_status = exec_status.get("stories", {})
if not isinstance(dev_status, dict):
    dev_status = {}

# --- 2. Build story inventory
stories: dict[str, dict] = {}
unresolved_capsules: list[str] = []
epics = release.get("epics", [])
if not isinstance(epics, list):
    epics = []
for epic in epics:
    if not isinstance(epic, dict):
        continue
    eid = epic.get("id", ""); ebcp = epic.get("bcps", 0)
    etitle = epic.get("title", ""); ewsjf = epic.get("wsjf", 0)
    capsule_dir = epic.get("capsule_dir", "")
    if capsule_dir:
        capsule_path = ROOT / "specs" / capsule_dir / "epic.yaml"
        # land-branch.sh moves completed capsules to specs/epics/archive/ while
        # release-plan.yaml keeps the original capsule_dir. Without this
        # fallback every archived epic silently drops its stories.
        if not capsule_path.exists():
            archived = ROOT / "specs" / "epics" / "archive" / Path(capsule_dir).name / "epic.yaml"
            if archived.exists():
                capsule_path = archived
        if not capsule_path.exists() and eid:
            unresolved_capsules.append(f"{eid}:{capsule_dir}")
        if capsule_path.exists():
            cap = _load_yaml(capsule_path)
            for s in cap.get("stories", []) or []:
                if isinstance(s, dict):
                    sid = s.get("id", "")
                    stories[sid] = {"id": sid, "title": s.get("title", ""),
                        "epic_id": eid, "epic_title": etitle,
                        "bcp": s.get("bcp", 0), "wsjf": float(ewsjf),
                        "description": s.get("description", "")}
    file_key = epic.get("file", "")
    if file_key and not capsule_dir:
        legacy_path = ROOT / "specs" / file_key
        if not legacy_path.exists() and eid:
            unresolved_capsules.append(f"{eid}:{file_key}")
        if legacy_path.exists():
            leg = _load_yaml(legacy_path)
            for s in leg.get("stories", []) or []:
                if isinstance(s, dict):
                    sid = s.get("id", "")
                    stories[sid] = {"id": sid, "title": s.get("title", ""),
                        "epic_id": eid, "epic_title": etitle,
                        "bcp": s.get("bcp", 0), "wsjf": float(ewsjf),
                        "description": s.get("description", "")}

# --- 3. Scan codebase for story tags
# Only files git would track (tracked + untracked-not-ignored): gitignored trees such as
# other sessions' .claude/worktrees/ copies or specs/verifications/reports/ are not code
# (BUG-2026-11-03-trace-indexes-other-worktrees, BUG-2026-11-03-wiki-indexes-ignored-reports).
EXCLUDE_DIRS = {".git", "node_modules", ".cursor", ".gemini", ".pi", ".venv", "venv", ".tox", "__pycache__", "site-packages", ".mypy_cache", ".pytest_cache", ".ruff_cache"}
EXCLUDE_PREFIXES = ("specs/archive/", "specs/codebase-wiki/")
TAG_SUFFIXES = {".md", ".sh", ".py", ".js", ".ts", ".yaml", ".yml"}
# A tag is a comment annotation — `# story: eNNsNN`, `// story:`, `/* story:` or the JSDoc `* story:`
# continuation — so the pattern is anchored at a comment marker. A bare `story:\s*` also matched YAML keys: specs/state.yaml's
# `active_story: e04s03` was indexed as an explicit Tier-1 tag for that story, and moving the ledger
# pointer to e04s04 silently deleted e04s03's only explicit link. Key-shaped text is data, not a tag.
TAG_RE = re.compile(r"(?:#|//|/\*|\*)\s*story:\s*(e\d{2}s\d{2})")

def _list_repo_files() -> list[str]:
    """Repo-relative paths git would track; outside a git repo, walk minus .claude/."""
    try:
        out = subprocess.run(
            ["git", "-C", str(ROOT), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            capture_output=True, text=True, check=True).stdout
        return sorted({p for p in out.split("\0") if p and (ROOT / p).is_file()})
    except (OSError, subprocess.CalledProcessError):
        files = []
        for root_dir, dirs, names in os.walk(str(ROOT)):
            dirs[:] = sorted(d for d in dirs if d not in EXCLUDE_DIRS | {".claude"})
            files += [str(Path(root_dir, f).relative_to(ROOT)) for f in sorted(names)]
        return files

def _is_excluded(rel_path: str) -> bool:
    """True if path is in an excluded dir or under an excluded prefix."""
    return bool(EXCLUDE_DIRS & set(rel_path.split("/"))) or rel_path.startswith(EXCLUDE_PREFIXES)

repo_files = _list_repo_files()
def _scan_tags(rel_paths: list[str]) -> list[tuple[str, int, str]]:
    """(file, line, story_id) for each line tagged `story: eNNsNN`; last tag on a line wins."""
    hits = []
    for rel in rel_paths:
        if Path(rel).suffix not in TAG_SUFFIXES or rel.split("/")[0] == ".git":
            continue
        try: text = (ROOT / rel).read_text(encoding="utf-8", errors="replace")
        except OSError: continue
        for n, line in enumerate(text.split("\n"), 1):
            sids = TAG_RE.findall(line)
            if sids: hits.append((rel, n, sids[-1]))
    return hits

tag_inventory: list[dict] = []
tagged_sids: set[str] = set()
tag_index: dict[str, list] = {}
if not (tag_hits := _scan_tags(repo_files)):
    print(f"trace-stories.py: tag scan found no matches (ROOT={ROOT})", file=sys.stderr)
for fpath, fline, sid in tag_hits:
    tag_inventory.append({"file": fpath, "line": fline, "story_id": sid})
    tagged_sids.add(sid)
    tag_index.setdefault(sid, []).append({"file": fpath, "line": fline})

# --- 4. Oracle tiers
all_files = [rel for rel in repo_files if not _is_excluded(rel)]

# Tier 2 asks "which file probably implements this story?" from the title alone. Three ways that goes
# wrong at once, all observed in this repo (see BUG-2026-12-01T18-00-00Z):
#
#   1. Substring matching. `"and" in "landing"` is true, so `and`/`the`/`red` from a sentence-shaped
#      title lit up arbitrary filenames.
#   2. A fixed bar of two words against titles of eight to twelve significant words. Two hits out of
#      eleven is not agreement; it is a coin flip with extra steps.
#   3. No notion of what could implement anything. The scan ran over `specs/` and `docs/` too, so a
#      story's Tier-2 "implementation" was largely its own epic capsule and unrelated bug records —
#      prose *about* work rather than the work.
#
# Fixes: whole-token comparison (camelCase and snake_case split first), stopword filtering, and a
# candidate set limited to buildable paths.

# Words that carry no signal about what a file does. Length alone cannot separate them from real
# nouns: "gate" and "floor" are meaningful, "there" and "across" are not.
_STOPWORDS = frozenset("""
the and with for that this from into onto when then than over under its are was were has have had
can will must not but all any one two per via use used uses gives give make makes made keep keeps
let lets say says see seen new now out own owns some such only also both each them they their there
which while where after before across against about above below upon does did done being been still
again more most other others same very rather quite shall should would could may might need needs
want wants gets put puts set sets run runs it of to in on at as is be by or an a
""".split())

# Paths that describe work instead of implementing it. Task YAMLs still appear as Tier 3, which is the
# honest tier for them: provenance, not code.
_PROSE_PREFIXES = ("specs/", "docs/")


def _tokens(text: str) -> list[str]:
    """Filename and title words, split on separators AND camelCase boundaries."""
    split = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", text)
    return [t for t in re.split(r"[^a-zA-Z0-9]+", split.lower()) if t]


def heuristic_match(story_title: str, file_path: str) -> bool:
    if file_path.startswith(_PROSE_PREFIXES):
        return False
    sig = [w for w in _tokens(story_title) if len(w) > 3 and w not in _STOPWORDS]
    if len(sig) < 2:
        sig = [w for w in _tokens(story_title) if len(w) > 2 and w not in _STOPWORDS]
    if len(sig) < 2:
        return False
    file_tokens = set(_tokens(Path(file_path).stem))
    return sum(1 for w in sig if w in file_tokens) >= 2

def find_task_references(story_id: str) -> list[dict]:
    refs = []
    epics_dir = ROOT / "specs" / "epics"
    if not epics_dir.exists(): return refs
    for task_yaml in epics_dir.rglob("*tasks.yaml"):
        try:
            content = task_yaml.read_text(encoding="utf-8")
            if f"story_id: {story_id}" in content or story_id in content:
                refs.append({"file": str(task_yaml.relative_to(ROOT)), "type": "task_yaml"})
        except Exception: pass
    return refs

def story_status(story_id: str) -> str:
    """Status string for a story id from execution-status.yaml `stories:`.

    `stories:` maps id → dict, so the raw value cannot be compared to "done"
    directly; a bare string is still accepted for hand-written fixtures.
    """
    entry = dev_status.get(story_id)
    if isinstance(entry, dict):
        return entry.get("status", "backlog")
    if isinstance(entry, str):
        return entry
    return "backlog"


matrix_stories = []
dark_stories = []
for sid, sinfo in sorted(stories.items()):
    links = []
    sid_status = story_status(sid)
    if sid in tag_index:
        for t in tag_index[sid]:
            links.append({"file": t["file"], "line": t["line"], "confidence": "high", "method": "explicit_tag"})
    for fpath in all_files:
        if heuristic_match(sinfo["title"], fpath):
            if not any(l["file"] == fpath for l in links):
                links.append({"file": fpath, "line": 0, "confidence": "medium", "method": "file_heuristic"})
    for tr in find_task_references(sid):
        existing = {l["file"] for l in links}
        if tr["file"] not in existing:
            links.append({"file": tr["file"], "line": 0, "confidence": "low", "method": "task_reference"})
    matrix_stories.append({
        "id": sid, "title": sinfo["title"], "epic_id": sinfo["epic_id"],
        "epic_title": sinfo["epic_title"], "bcp": sinfo["bcp"], "wsjf": sinfo["wsjf"],
        "status": sid_status, "links": links, "link_count": len(links)
    })
    if len(links) == 0 and sid_status != "backlog":
        dark_stories.append(sid)

orphan_tags = [sid for sid in sorted(tagged_sids) if sid not in stories]
stale_tags = [sid for sid in sorted(tagged_sids) if sid in stories and story_status(sid) == "done"]

# --- 5. Emit matrix JSON
matrix = {
    "generated_at": GENERATED_AT,
    "matrix_version": "1.0",
    "stories": matrix_stories,
    "summary": {
        "total_stories": len(stories),
        "tagged_stories": len(tagged_sids & set(stories.keys())),
        "dark_stories": dark_stories, "dark_count": len(dark_stories),
        "orphan_tags": orphan_tags, "orphan_count": len(orphan_tags),
        "stale_tags": stale_tags, "stale_count": len(stale_tags),
        "oracle_stats": {
            "high": sum(1 for s in matrix_stories for l in s["links"] if l["confidence"] == "high"),
            "medium": sum(1 for s in matrix_stories for l in s["links"] if l["confidence"] == "medium"),
            "low": sum(1 for s in matrix_stories for l in s["links"] if l["confidence"] == "low")
        }
    }
}
MATRIX_JSON.parent.mkdir(parents=True, exist_ok=True)
atomic_write_text(MATRIX_JSON, json.dumps(matrix, indent=2), encoding="utf-8")

# --- 6. Emit TRACEABILITY_LATEST.md
lines = ["# Traceability Matrix", "",
    f"**Generated:** {GENERATED_DAY}",
    f"**Total stories:** {len(stories)}",
    f"**Tagged stories:** {len(tagged_sids & set(stories.keys()))}",
    f"**Dark stories:** {len(dark_stories)}",
    f"**Orphan tags:** {len(orphan_tags)}",
    f"**Stale tags:** {len(stale_tags)}",
    "", "## Oracle Stats", "",
    f"- **High** (explicit tag): {matrix['summary']['oracle_stats']['high']}",
    f"- **Medium** (file heuristic): {matrix['summary']['oracle_stats']['medium']}",
    f"- **Low** (task reference): {matrix['summary']['oracle_stats']['low']}",
    "", "## Story Coverage", "",
    "| Story | Title | Epic | BCP | WSJF | Status | Links |",
    "|-------|-------|------|-----|------|--------|-------|"]
for s in matrix_stories:
    lines.append(f"| {s['id']} | {s['title'][:60]} | {s['epic_id']} | {s['bcp']} | {s['wsjf']} | {s['status']} | {s['link_count']} |")
lines.append("")
if dark_stories:
    lines.append("## Dark Stories (no code links)\n")
    for ds in dark_stories:
        si = stories.get(ds, {})
        lines.append(f"- **{ds}**: {si.get('title', 'Unknown')} (status: {story_status(ds)})")
    lines.append("")
if orphan_tags:
    lines.append("## Orphan Tags (tag in code, no matching story)\n")
    for ot in orphan_tags: lines.append(f"- `{ot}`")
    lines.append("")
if stale_tags:
    lines.append("## Stale Tags (story done, tag still in code)\n")
    for st in stale_tags: lines.append(f"- `{st}`")
    lines.append("")
TRACE_MD.parent.mkdir(parents=True, exist_ok=True)
atomic_write_text(TRACE_MD, "\n".join(lines))

# --- 7. Emit OKF bundle (specs/codebase-wiki/)
OKF_DIR.mkdir(parents=True, exist_ok=True)
idx_lines = ["---", "type: Index",
    f"generated_at: {GENERATED_AT}",
    f"total_concepts: {len(stories)}", "---", "",
    "# Codebase Wiki — Story Traceability", "",
    "Auto-generated OKF bundle from trace-stories.sh.", "",
    "| Story | Title | Confidence | Links |",
    "|-------|-------|------------|-------|"]
for s in matrix_stories:
    confs = {l["confidence"] for l in s["links"]}
    mc = "high" if "high" in confs else ("medium" if "medium" in confs else ("low" if confs else "none"))
    idx_lines.append(f"| [{s['id']}](./{s['id']}.md) | {s['title'][:60]} | {mc} | {s['link_count']} |")
idx_lines.append("")
atomic_write_text(OKF_DIR / "index.md", "\n".join(idx_lines))
for s in matrix_stories:
    concept = ["---", f"type: Story", f"id: {s['id']}", f"epic: {s['epic_id']}",
        f"bcps: {s['bcp']}", f"wsjf: {s['wsjf']}",
        f"implementation_status: {s['status']}"]
    max_confs = {l["confidence"] for l in s["links"]}
    conf = "high" if "high" in max_confs else ("medium" if "medium" in max_confs else ("low" if max_confs else "none"))
    concept.extend([f"coverage_status: {coverage_label(s)}",
        f"confidence: {conf}", "links:"])
    for l in s["links"]:
        concept.extend([f"  - file: {l['file']}", f"    line: {l['line']}",
            f"    confidence: {l['confidence']}", f"    method: {l['method']}"])
    concept.extend(["---", "", f"# {s['id']}: {s['title']}", "",
        f"**Epic:** {s['epic_id']} — {s.get('epic_title', 'Unknown')}",
        f"**Status:** {s['status']}",
        f"**BCP:** {s['bcp']} | **WSJF:** {s['wsjf']}", ""])
    if s["links"]:
        concept.append("## Implemented In\n")
        for l in s["links"]:
            concept.append(f"- `{l['file']}` (line {l['line']}, confidence: {l['confidence']}, method: {l['method']})")
    else:
        concept.append("*No code links found — this is a dark story.*")
    concept.append("")
    atomic_write_text(OKF_DIR / f"{s['id']}.md", "\n".join(concept))

# --- 8. Strict mode
if STRICT:
    # Floor assertion — anti-vacuity guard derived from the source of truth.
    # A hardcoded minimum (the old `_MIN_STORY_BASELINE = 50`) can be lowered to
    # hide a degenerate matrix, and it says nothing about *which* stories went
    # missing. Instead, every capsule declared in release-plan.yaml must resolve
    # to an epic.yaml (live or archived, see the archive fallback above): an
    # unarchived, moved or renamed capsule drops that epic's stories, and the
    # matrix silently shrinks. That is now a STRICT FAIL naming the epic.
    #
    # This is not "strict requires implemented stories": an unimplemented story
    # is legitimately skipped below (see BUG-2026-07-06T205700 and
    # scripts/test-trace-strict.sh).
    if unresolved_capsules:
        print(f"trace-stories.py: STRICT FAIL — declared capsules did not resolve (live or archived): {', '.join(unresolved_capsules)}", file=sys.stderr)
        sys.exit(2)
    if not stories:
        print("trace-stories.py: STRICT FAIL — the matrix resolved 0 stories; release-plan.yaml and its capsules produced nothing to verify", file=sys.stderr)
        sys.exit(2)
    if matrix_stories:
        wsjf_sorted = sorted(set(s["wsjf"] for s in matrix_stories), reverse=True)
        cutoff_idx = max(0, len(wsjf_sorted) // 4 - 1)
        p0_threshold = wsjf_sorted[cutoff_idx] if cutoff_idx < len(wsjf_sorted) else 0
        # Only flag stories expected to have implementation — skip backlog/todo/planned
        uncovered_p0 = [s["id"] for s in matrix_stories
            if s["wsjf"] >= p0_threshold and len(s["links"]) == 0
            and s["status"] not in _STRICT_UNIMPLEMENTED_STATUSES]
        if uncovered_p0:
            print(f"trace-stories.sh: STRICT FAIL — P0 stories with 0% coverage: {', '.join(uncovered_p0)}", file=sys.stderr)
            sys.exit(2)

sys.exit(0)
