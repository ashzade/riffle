# BUG-2026-11-30T02-00-00Z — the bug registry rebuilder deleted the registry it was meant to keep

**Date:** 2026-11-30
**Severity:** high
**Priority:** P1
**Scope:** `scripts/sync-bugs-registry.sh`, `specs/bugs/registry.yaml`, `specs/bugs/BUG-*.md`
**Status:** fixed — scripts/test-sync-bugs-registry.sh (red on the pre-fix script); registry rebuilds 21/21 from markdown
**Story:** e04s03 (metrics/delivery evidence closeout)
**anchors:** `scripts/sync-bugs-registry.sh` (phase 1 parser, the write), `specs/bugs/registry.yaml`, `scripts/lib/simple_yaml.py` (the fallback reader)

## Symptom

While registering the fourth closeout bug, one command was enough:

```
$ bash scripts/sync-bugs-registry.sh
python-env: Using python3
sync-bugs-registry: 0 bugs -> /Users/…/specs/bugs/registry.yaml
sync-bugs-registry: 0 OKF concept bundles -> /Users/…/specs/bugs/
$ echo $?
0
```

`specs/bugs/registry.yaml` went from 14 entries to `bugs:`. The script exited 0 and printed a count
that should have been alarming. The file is tracked, so the rows were recoverable from `HEAD` — but
only the 14 rows that happened to be committed there. The registry had been maintained by hand *next
to* 22 bug documents, and 8 of those documents had never been registered: their severities, statuses,
and scopes existed in markdown and nowhere else. A rebuild that parses nothing does not "lose a file
you can restore"; it silently re-baselines the summary onto whatever an old commit happened to hold.

## Root cause

Three faults, compounding:

1. **A parser that recognised nothing.** Phase 1 `continue`s past every `BUG-*.md` whose text does not
   start with a `---` frontmatter block. Not one of the 20 reports is written that way. The conventions
   actually in the wild are a `**Date:** / **Severity:** / **Status:**` bold-header run (most files, in
   three spelling variants), a `- bug_id: …` bullet block under the H1 (the two oldest), and mid-dot
   metadata on a single line (`**found by:** … · **severity:** … · **status:** …`).
2. **No floor on the output.** An empty parse result was written anyway, through `atomic_write_text`,
   which makes the destruction atomic and complete rather than partial and visible.
3. **A schema that did not match its consumer.** `scripts/generate-allure-report.sh` reads the registry
   via `scripts/lib/simple_yaml.py` and uses `bugs[].status` to count open bugs. The script emitted
   `id/status/severity/scope/title/file` — different keys, and no `date`, `priority`, or `summary` at
   all. A "successful" rebuild would therefore have been wrong even if it had found rows.

This is the same class as `scripts/generate-allure-report.sh` writing a report from a registry it could
not parse, and `scripts/sync-status-from-epics.sh` deleting the keys it did not own
(BUG-2026-11-29T21-40-00Z): a summariser that treats "I understood nothing" as "there is nothing".

## Fix

1. **Fail closed.** A run that parses 0 entries while the registry holds rows refuses (exit 1) and
   names the files it could not parse. A rebuild that would *shrink* the registry also refuses, so a
   parse gap cannot masquerade as a deletion. `--bugs <dir>` (and `BP_BUGS_ROOT`) aims the whole
   operation at a fixture tree, the way `BP_SPECS_ROOT` does for the status seeder — without it the
   only way to test this tool was to let it eat the real registry.
2. **Parse all three real conventions** — frontmatter, bold header (case-insensitive, mid-dot runs
   included), and the `- key: value` bullet block — with the bug id derived from the H1 or the filename
   (`BUG-<id>__slug.md`), and the document title carried as `summary`.
3. **One-line quoted rows, because the fallback reader cannot do otherwise with multi-line ones.**
   `scripts/lib/simple_yaml.py` — the no-PyYAML path `scripts/generate-allure-report.sh` runs on —
   returns 24 junk keys when it parses the previously committed registry, because those rows carry
   summaries whose continuation lines it mistakes for mapping keys. The rebuilt file parses to 22 rows
   with 0 junk keys under *both* readers. A summary is a summary; it does not get a paragraph.
4. **Emit the schema consumers already read**: `- bug_id/date/severity/priority/scope/summary/status/
   file`. `bug_id` and `date` are quoted, because unquoted `2026-11-30T02-00-00Z` is read by
   `simple_yaml` as the text before its first colon.
5. **The documents became the source of truth.** 13 reports had no machine-readable `**Status:**` line,
   so their status existed only in the hand-maintained registry. Each now carries its real status —
   copied from the registry rows, with `2026-11-25T15-27-22Z` corrected to fixed because
   `scripts/yaml-tools.py` is tracked and `bp-yaml-set.sh` runs. A cold rebuild over a fresh clone now
   produces 21 rows for 21 documents and 21 OKF concept bundles, none of them defaulting to `open` by
   accident.
6. `scripts/test-sync-bugs-registry.sh` runs the real tool against a throwaway `specs/bugs/` tree and
   asserts: the pre-fix script (read from `git show HEAD:…`) is caught destroying a registry; a 0-entry
   run refuses; the refusal names the unparseable file; the refused run leaves the registry
   byte-identical; a shrinking rebuild is refused; and a cold rebuild's output parses through
   `scripts/lib/simple_yaml.py` with a `status` on every row. Registered as the `bugs-registry-sync`
   gate.

## Evidence

The harness's first assertion inverts the usual polarity: it runs the **pre-fix** script, read out of
`git show HEAD:scripts/sync-bugs-registry.sh`, against a throwaway registry, and passes only if that
script is caught clobbering it. Had the old behaviour been harmless the harness would report
`FAIL … unexpectedly kept the registry — which is what this harness exists to catch`, so the guard
cannot go vacuous through disuse.

Final run against the fixed tool:

```
PASS the pre-fix script is caught: exit 0, registry changed: yes
PASS a run that parses 0 entries refuses instead of overwriting
PASS the refusal names the file it could not parse
PASS the refused run left the registry byte-identical
PASS rebuild parses the bold headers: 21 rows for 16 registry entries
PASS cold rebuild emits 21 rows and 21 OKF bundles for 21 bug documents
PASS the no-PyYAML reader parses the rebuilt registry (22 rows, 0 junk keys; the committed one yields 24)
```

`bash scripts/generate-allure-report.sh` afterwards reports a non-zero open-bug count derived from the
documents themselves rather than from an empty list.
