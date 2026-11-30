#!/usr/bin/env python3
"""ledger-block.py — splice one story record into the cycle-time ledger.

The ledger (specs/metrics/cycle-times.yaml) is a spec file, and tests/specYamlParses.test.ts
`safe_load`s every YAML under specs/. `record-cycle-time.sh append` used to concatenate a
`---`-delimited frontmatter bundle plus a markdown body per story, which meant two things at once:
the file was never a single YAML document (a second append made it a stream that no `safe_load` can
read), and the prose body broke parsing on its own — the first record was already unparseable.

Records are delimited by comment sentinels instead, inside one document:

    stories:
      # --- begin: e04s03 ---
      - id: e04s03
        ...
      # --- end: e04s03 ---

so the ledger parses, a re-append replaces its record rather than duplicating it, and the file stays
readable. `stories:` is a *sequence*, not a map: scripts/build-receipts.sh and
scripts/generate-allure-report.sh both do `for s in (doc.get("stories") or [])`, and iterating a map
hands them bare key strings, which crashes on the first record. If a block is ever malformed, the splice is refused and `append` exits non-zero: a ledger
that cannot be parsed is worse than a ledger that was not written.
"""
import argparse
import sys

BEGIN = "# --- begin: "
END = "# --- end: "
HEADER = (
    "# Delivery ledger — one record per story, written by scripts/record-cycle-time.sh append.\n"
    "# Every value below is derived from git commit history (git-hours model, 120-min idle\n"
    "# threshold). Aggregation tags: Σ additive (sum → total) · ⌀ median/p75 (never sum) ·\n"
    "# % rate (ratio over a window) · · static (identity).\n"
    "# A record's commit_range is its own first commit → the HEAD at write time; unattributed\n"
    "# commits carry no `Story:` trailer and appear only in `report`'s unattributed bucket.\n"
    "\n"
    "stories:\n"
)


def carries(doc, story):
    """True when `doc` holds `story` as a record of the `stories:` sequence (never as a map key)."""
    if not isinstance(doc, dict):
        return False
    records = doc.get("stories")
    if not isinstance(records, list):
        return False
    return any(isinstance(r, dict) and r.get("id") == story for r in records)


def block_span(lines, story):
    begin, end = BEGIN + story + " ---", END + story + " ---"
    starts = [i for i, l in enumerate(lines) if l.strip() == begin]
    ends = [i for i, l in enumerate(lines) if l.strip() == end]
    if not starts:
        return None
    if len(starts) != 1:
        raise SystemExit(f"ledger has {len(starts)} begin sentinels for {story}; expected 1")
    after = [i for i in ends if i > starts[0]]
    if not after:
        raise SystemExit(f"ledger has an unterminated record for {story}")
    return starts[0], after[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", required=True)
    ap.add_argument("--story", required=True)
    ap.add_argument("--parse-only", action="store_true")
    ap.add_argument("--block-file", help="path holding the record to splice (default: read stdin)")
    ap.add_argument("--rebuild", action="store_true",
                    help="replace the whole ledger with this single record")
    args = ap.parse_args()

    try:
        import yaml
    except ImportError:
        print("ledger-block: PyYAML is required to write the ledger", file=sys.stderr)
        return 1

    if args.parse_only:
        with open(args.file, encoding="utf-8") as fh:
            text = fh.read()
        try:
            doc = yaml.safe_load(text)
        except Exception as exc:
            print(f"ledger-block: {args.file} does not parse: {exc}", file=sys.stderr)
            return 1
        if not carries(doc, args.story):
            print(f"ledger-block: {args.file} carries no record for {args.story} under stories:",
                  file=sys.stderr)
            return 1
        return 0

    if args.block_file:
        with open(args.block_file, encoding="utf-8") as fh:
            block = fh.read()
    else:
        block = sys.stdin.read()

    if not block.endswith("\n"):
        block += "\n"
    # The record arrives as one string; the splice works line by line, so a whole bundle in a single
    # list element would never be found by the sentinel scan.
    block_lines = block.splitlines(keepends=True)
    lines_in_block = block.rstrip("\n").split("\n")
    if lines_in_block[0].strip() != BEGIN + args.story + " ---":
        print(f"ledger-block: the record for {args.story} does not begin with its sentinel", file=sys.stderr)
        return 1
    if lines_in_block[-1].strip() != END + args.story + " ---":
        print(f"ledger-block: the record for {args.story} is truncated: {lines_in_block[-1]!r}", file=sys.stderr)
        return 1
    if any(l.strip() == END + args.story + " ---" for l in lines_in_block[1:-1]):
        print(f"ledger-block: the record for {args.story} contains its own end sentinel", file=sys.stderr)
        return 1

    try:
        with open(args.file, encoding="utf-8") as fh:
            lines = fh.readlines()
    except FileNotFoundError:
        lines = []

    if args.rebuild:
        # The caller saw a pre-sentinel ledger (a legacy `append` bundle). Such a file cannot be
        # spliced — its records carry no delimiters — so the whole ledger is re-derived.
        out = [HEADER] + block_lines
    else:
        span = block_span(lines, args.story)
        if span:
            out = lines[: span[0]] + block_lines + lines[span[1] + 1 :]
        else:
            out = lines
            if not out:
                out = [HEADER]
            elif not any(l.startswith("stories:") for l in out):
                out = out + ["\n", HEADER]
            out = out + block_lines
        if not block_span(out, args.story):
            print(f"ledger-block: no sentinel pair for {args.story} after splicing", file=sys.stderr)
            return 1

    text = "".join(out)
    try:
        doc = yaml.safe_load(text)
    except Exception as exc:
        print(f"ledger-block: refusing to write {args.file}: the result does not parse: {exc}", file=sys.stderr)
        return 1
    if not carries(doc, args.story):
        print(f"ledger-block: refusing to write {args.file}: {args.story} is not a stories: record",
              file=sys.stderr)
        return 1

    with open(args.file, "w", encoding="utf-8") as fh:
        fh.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
