#!/usr/bin/env python3
# story: e01s01
"""feed-audit mutation battery.

Every control here is a claim of the form "if I break this specific thing in the source, this
specific test fails". A test that cannot fail is not evidence, so this harness is the evidence that
the controls in tests/feedAuditGate.test.ts bite.

It restores from memory: each touched file is read once at start and written back after every
mutation, so an interrupted run cannot leave the tree dirty and no git command is needed.

Controls live in tests/fixtures/feedAuditGate.controls.json as
  {id, desc, file, old, new, pattern}
where `pattern` is a --test-name-pattern regex, run against `test_file` when the control names one
and tests/feedAuditGate.test.ts otherwise. Controls that exercise tests/legibilityFloor.test.ts say
so explicitly; without that field the battery would silently run the wrong file and report a control
as biting on the strength of tests that never looked at the mutation.

Verdicts:
  BITES              the mutated source made the named test fail        -> what we want
  DOES-NOT-BITE      the test passed on broken source -> vacuous control
  SKIPPED            the test skipped (no browser, etc.) -> the control proved nothing
  NO-OP              `old` was not found in the file -> control is stale, fix it
  PATTERN-MATCHED-NO-TESTS   the pattern names nothing -> the control tests nothing
The last four are all failures of this harness's own premise and are counted, not hidden.
Exit code is 0 only when every control bites.

History note: the first version of this harness lived in /tmp, restored from a /tmp snapshot, and
its controls file was deleted. The release record cited "32 controls, all biting" from a run nobody
could repeat. This file exists so the number in the docs is reproducible; the count is whatever the
current controls produce, not a carry-forward of that claim.
"""
import json
import os
import re
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEST_FILE = os.path.join("tests", "feedAuditGate.test.ts")
CONTROLS = os.path.join("tests", "fixtures", "feedAuditGate.controls.json")
TALLY = re.compile(r"^ℹ (tests|fail|skipped) (\d+)$")


def path(rel):
    return os.path.join(REPO, rel)


def read(rel):
    with open(path(rel), encoding="utf-8") as fh:
        return fh.read()


def write(rel, text):
    with open(path(rel), "w", encoding="utf-8") as fh:
        fh.write(text)


def run_named(pattern, test_file=TEST_FILE):
    """Return (tests_ran, tests_failed, tests_skipped). Tallies come from the reporter's own lines:
    counting leading glyphs conflates 'nothing ran' with 'a test failed', which is how the first
    harness mis-reported nine biting controls as no-matches."""
    proc = subprocess.run(
        ["npx", "tsx", "--test", f"--test-name-pattern={pattern}", test_file],
        cwd=REPO, capture_output=True, text=True, timeout=900,
    )
    tallies = {}
    for line in (proc.stdout + proc.stderr).splitlines():
        m = TALLY.match(line)
        if m:
            tallies[m.group(1)] = int(m.group(2))
    return tallies.get("tests"), tallies.get("fail", 0), tallies.get("skipped", 0)


def main():
    controls = json.loads(read(CONTROLS))
    files = sorted({c["file"] for c in controls})
    originals = {f: read(f) for f in files}

    def restore():
        for f, text in originals.items():
            if read(f) != text:
                write(f, text)

    biting, broken = 0, []
    try:
        for c in controls:
            restore()
            src = read(c["file"])
            if c["old"] not in src:
                broken.append((c["id"], "NO-OP", c["desc"]))
                print(f"{c['id']:>3} NO-OP  ({c['desc']})")
                continue
            write(c["file"], src.replace(c["old"], c["new"], 1))
            ran, failed, skipped = run_named(c["pattern"], c.get("test_file", TEST_FILE))
            if not ran:
                broken.append((c["id"], "PATTERN-MATCHED-NO-TESTS", c["desc"]))
                print(f"{c['id']:>3} PATTERN-MATCHED-NO-TESTS  ({c['desc']})")
                continue
            if skipped and not failed:
                # A control whose test skipped proves nothing. Counting it as biting would be the
                # same move as a gate that reports clean over a dead server.
                broken.append((c["id"], "SKIPPED", c["desc"]))
                print(f"{c['id']:>3} SKIPPED ({skipped})  ({c['desc']})")
                continue
            if failed:
                biting += 1
                print(f"{c['id']:>3} BITES  ran={ran} failed={failed}  ({c['desc']})")
            else:
                broken.append((c["id"], "DOES-NOT-BITE", c["desc"]))
                print(f"{c['id']:>3} DOES-NOT-BITE  ({c['desc']})")
            sys.stdout.flush()
    finally:
        restore()

    print(f"\nControls: {len(controls)}  biting: {biting}  broken: {len(broken)}")
    for cid, verdict, desc in broken:
        print(f"  {cid} {verdict}: {desc}")
    return 0 if not broken and biting == len(controls) and controls else 1


if __name__ == "__main__":
    sys.exit(main())
