#!/usr/bin/env python3
# story: e04s03 — reads the directives that gate this story
# story: BUG-2026-07-26-story-verify-never-executed
"""Emit executable story-level verify directives from epic capsules.

Tier-2 half of the verify arc (GH #106). Tier 1 is SKILL.md -> verify:, run by
run-skill-verify.sh. This walks specs/epics/*/epic.yaml plus any
*-tasks.yaml siblings and prints one TSV record per story that declares a
verify command:

    <story_id>\t<source_path>\t<status>\t<verify_command>

Newlines inside a folded/literal YAML block are collapsed to single spaces so
each record stays on one line for the bash caller.
"""

import glob
import os
import sys

try:
    import yaml
except ImportError:  # pragma: no cover - resolved by scripts/lib/python-env.sh
    sys.exit("extract-story-verify: PyYAML missing — pip install -r requirements.txt")

FIELD_SEPARATOR = "\t"
UNKNOWN_STATUS = "unknown"


def _flatten(command):
    """Collapse a multi-line YAML scalar into one whitespace-normalized line."""
    return " ".join(str(command).split())


def _story_records(stories, source_path):
    """Yield (id, source, status, verify) for each story declaring a verify."""
    for story in stories or []:
        if not isinstance(story, dict):
            continue
        verify = story.get("verify")
        story_id = story.get("id")
        if not verify or not story_id:
            continue
        status = story.get("status") or UNKNOWN_STATUS
        yield (str(story_id), source_path, str(status), _flatten(verify))


def _load_yaml(path):
    """Parse a YAML file, reporting the offending path on failure."""
    with open(path, encoding="utf-8") as handle:
        try:
            return yaml.safe_load(handle)
        except yaml.YAMLError as exc:
            raise SystemExit(
                f"extract-story-verify: cannot parse {path}: {exc}\n"
                "  Expected valid YAML; fix the capsule before running the gate."
            )


def _tasks_records(tasks_path):
    """Extract verify records from a *-tasks.yaml, which nests under `tasks:`."""
    doc = _load_yaml(tasks_path)
    if not isinstance(doc, dict):
        return []
    # `story_id:` is the key these files actually use (`story:`/`id:` are the other shapes seen in
    # the wild). With none of them the story identity fell through to the per-task `id:`, which is a
    # bare integer — so task-level records were labelled "1", "2", "3", every story's task 3 looked
    # like the same record to the memo, and `-t <story>` matched nothing.
    story_id = doc.get("story_id") or doc.get("story") or doc.get("id")
    records = list(_story_records(doc.get("stories"), tasks_path))
    for task in doc.get("tasks") or []:
        if not isinstance(task, dict) or not task.get("verify"):
            continue
        # A task's bare integer id is unique only inside its own story, so records from every
        # capsule collided on "1", "2", "3": the memo treated story A's task 3 and story B's task 3
        # as the same verdict, and `-t e01s02` could never select a task-level directive.
        task_id = task.get("id")
        if task_id is not None and story_id:
            qualified = f"{story_id}#{task_id}"
        else:
            qualified = story_id or (str(task_id) if task_id is not None else "")
        if not qualified:
            continue
        status = task.get("status") or doc.get("status") or UNKNOWN_STATUS
        records.append(
            (qualified, tasks_path, str(status), _flatten(task["verify"]))
        )
    return records


def collect_records(repo_root):
    """Gather every story/task verify directive across all epic capsules."""
    records = []
    # specs/epics/ AND specs/epics/archive/. land-branch.sh moves a completed capsule into
    # archive/, so scanning only the live directory silently dropped every archived story's
    # verify: key — after e01 and e04 closed, this extractor found zero story-level directives
    # and scripts/run-story-verify.sh still printed "Results: 0 PASS, 0 FAIL, 0 SKIP" and exited
    # 0. A done story's directives are its acceptance contract; they stay runnable after the epic
    # closes, which is what makes them worth running on every land.
    capsule_roots = [
        os.path.join(repo_root, "specs", "epics"),
        os.path.join(repo_root, "specs", "epics", "archive"),
    ]
    epic_glob = os.path.join(repo_root, "specs", "epics", "*", "epic.yaml")
    for capsule_root in capsule_roots:
        for epic_path in sorted(glob.glob(os.path.join(capsule_root, "*", "epic.yaml"))):
            doc = _load_yaml(epic_path)
            if isinstance(doc, dict):
                records.extend(_story_records(doc.get("stories"), epic_path))

    for capsule_root in capsule_roots:
        for tasks_path in sorted(glob.glob(os.path.join(capsule_root, "*", "*-tasks.yaml"))):
            records.extend(_tasks_records(tasks_path))
    return records


def main():
    repo_root = sys.argv[1] if len(sys.argv) > 1 else "."
    for record in collect_records(repo_root):
        rel = os.path.relpath(record[1], repo_root)
        print(FIELD_SEPARATOR.join([record[0], rel, record[2], record[3]]))


if __name__ == "__main__":
    main()
