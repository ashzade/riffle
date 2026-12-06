#!/usr/bin/env python3
"""YAML helpers for bigpowers specs.

BUG-2026-07-03-yaml-roundtrip-corruption: this used to hand-roll a
"_parse_simple_yaml" reader with no concept of YAML lists or block
scalars, and re-serialize with a matching hand-rolled dumper. Any file
with a `- item` sequence (every epics[] list, every stories[] list) or
a block scalar (`note: >`) got silently flattened and destroyed on the
very first `set` call. It now uses PyYAML's safe_load/safe_dump for a
real, information-preserving round trip.
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from atomic_write import atomic_write_text  # noqa: E402


def set_path(path: Path, dotted_key: str, value: str) -> None:
    """Surgically set one dotted-path key, preserving everything else in the file.

    BUG-2026-12-06T18-25-00Z: this used to safe_load/safe_dump the whole document,
    which stripped every comment (five documents cite release-plan.yaml's header by
    line number) and normalized quoting for a one-line change. It now edits the
    target line in place as text. If the key path does not exist yet, it falls back
    to the round-trip dump (destructive, but the file has no authored comments to
    lose in that case because the key itself is new).
    """
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    if _set_line(path, dotted_key, value, text):
        return
    _set_by_roundtrip(path, dotted_key, value, text)


def _format_scalar(value: str, quoted: bool) -> str:
    """Render a new value the way the file's own style would."""
    v = value.strip()
    needs_quotes = quoted or any(c in v for c in ":#{}[],&*!|>'\"%@`") or v != v.strip()
    if v.lower() in ("true", "false"):
        return v.lower()
    try:
        int(v)
        float(v)
        return v  # bare number stays bare
    except ValueError:
        pass
    if needs_quotes:
        return '"' + v.replace('\\', '\\\\').replace('"', '\\"') + '"'
    return v


def _set_line(path: Path, dotted_key: str, value: str, text: str) -> bool:
    """Line-oriented set that preserves comments, quoting, and untouched bytes.

    Returns False when the key path is not found (caller falls back to a dump).
    """
    import re

    parts = dotted_key.split(".")
    lines = text.split("\n")

    def key_line(idx: int, key: str, indent: int) -> int | None:
        pat = re.compile(r"^(\s*)(" + re.escape(key) + r"):")
        for i in range(idx, len(lines)):
            m = pat.match(lines[i])
            if m and len(m.group(1)) == indent:
                return i
            if m and len(m.group(1)) < indent:
                return None  # dedented past the parent
        return None

    # Walk the path, tracking the indent of the current level.
    idx = 0
    indent = 0
    for part in parts[:-1]:
        found = key_line(idx, part, indent)
        if found is None:
            return False
        # Children of this key sit deeper; find the first child line's indent.
        m = re.match(r"^(\s*)", lines[found])
        child_indent = indent + 2
        for j in range(found + 1, len(lines)):
            if lines[j].strip() == "" or lines[j].lstrip().startswith("#"):
                continue
            child_indent = len(re.match(r"^(\s*)", lines[j]).group(1))
            break
        idx = found + 1
        indent = child_indent if child_indent > indent + 0 else indent + 2

    last = parts[-1]
    target = key_line(idx, last, indent)
    if target is None:
        return False

    m = re.match(r"^(\s*" + re.escape(last) + r":\s*)(.*?)(\s*[#].*)?$", lines[target])
    if m is None:
        return False
    head, _old, comment = m.group(1), m.group(2), m.group(3) or ""
    quoted = _old.startswith(('"', "'"))
    lines[target] = head + _format_scalar(value, quoted) + (" " + comment.strip() if comment.strip() else "")
    atomic_write_text(path, "\n".join(lines))
    return True


def _set_by_roundtrip(path: Path, dotted_key: str, value: str, text: str) -> None:
    """Fallback for keys that do not exist yet.

    A missing TOP-LEVEL key is appended as a text line so the rest of the file
    keeps its comments; anything deeper falls back to the full-document dump.
    """
    parts = dotted_key.split(".")
    if len(parts) == 1:
        atomic_write_text(path, text.rstrip("\n") + f"\n{parts[0]}: {_format_scalar(value, False)}\n")
        return
    loaded: Any = yaml.safe_load(text) if text.strip() else {}
    data: dict[str, Any] = loaded if isinstance(loaded, dict) else {}

    parts = dotted_key.split(".")
    cur: Any = data
    for part in parts[:-1]:
        if part not in cur or not isinstance(cur[part], dict):
            cur[part] = {}
        cur = cur[part]
    last = parts[-1]

    if value.lower() in ("true", "false"):
        cur[last] = value.lower() == "true"
    else:
        try:
            cur[last] = int(value)
        except ValueError:
            try:
                cur[last] = float(value)
            except ValueError:
                cur[last] = value.strip('"').strip("'")

    # sort_keys=False preserves author-intended ordering (e.g. epics[]
    # sequencing by WSJF priority) instead of alphabetizing every key.
    # atomic_write_text: a reader must never see this file truncated (#181).
    atomic_write_text(
        path,
        yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100),
    )


def validate_file(path: Path, required_keys: list[str]) -> list[str]:
    if not path.exists():
        return [f"missing: {path}"]
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as e:
        return [f"{path}: PARSE ERROR: {str(e).splitlines()[0]}"]
    errors: list[str] = []
    for key in required_keys:
        parts = key.split(".")
        cur: Any = data
        for part in parts:
            if not isinstance(cur, dict) or part not in cur:
                errors.append(f"{path}: missing key '{key}'")
                break
            cur = cur[part]
    return errors


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: yaml-tools.py set <file> <dotted.key> <value>", file=sys.stderr)
        return 2
    cmd = sys.argv[1]
    if cmd == "set":
        _, _, file, key, val = sys.argv
        set_path(Path(file), key, val)
        return 0
    if cmd == "validate":
        root = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("specs")
        errors: list[str] = []
        errors += validate_file(root / "state.yaml", ["active_flow"])
        errors += validate_file(
            root / "release-plan.yaml", ["release", "release.version", "epics"]
        )
        errors += validate_file(
            root / "execution-status.yaml", ["development_status"]
        )
        if errors:
            for e in errors:
                print(e)
            return 1
        print("OK")
        return 0
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
