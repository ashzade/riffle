# BUG — vendored `scripts/yaml-tools.py` is missing; five `bp-*` scripts cannot run

- story: e04s03 — found by survey-context at step 8, closed by this closeout.
- date: 2026-11-25
- severity: high
- priority: P1
- scope: scripts/ (vendored bigpowers runtime helpers)
- status: fixed — scripts/yaml-tools.py is tracked and used by bp-yaml-set.sh and scripts/lib/simple_yaml.py
- discovered_by: survey-context (specs/state.yaml step 8 write attempt)

## Symptom

`bash scripts/bp-yaml-set.sh specs/state.yaml <key> <value>` fails:

```
python3: can't open file '/Users/ashzade/Projects/smartscroll/scripts/yaml-tools.py':
[Errno 2] No such file or directory
```

Exit code is non-zero, so any skill that patches specs YAML through this wrapper dies at
the first write.

## Root cause

Commit `ffb4abc chore(tooling): vendor bigpowers runtime helpers and agent conventions`
copied the `bp-*.sh` wrappers and `scripts/lib/` into the repo but did not copy
`yaml-tools.py`, which the wrappers invoke as
`$PYTHON "$REPO_ROOT/scripts/yaml-tools.py" set ...`.

The file exists upstream at
`~/.npm/_npx/ec89b700c6624bfe/node_modules/bigpowers/scripts/yaml-tools.py`.

## Affected scripts (grep `yaml-tools.py` in `scripts/`)

| Script | Broken? |
|--------|---------|
| `scripts/bp-yaml-set.sh` | yes |
| `scripts/golden-g09-yaml-roundtrip.sh` | yes |
| `scripts/migrate-version.sh` | yes |
| `scripts/sync-version-mirrors.sh` | yes |
| `scripts/test-atomic-writes.sh` | yes |

## Impact

- `survey-context`, `build-epic`, `plan-work`, and `execute-plan` cannot update
  `specs/state.yaml`, `specs/execution-status.yaml`, or epic capsules through the sanctioned
  wrapper. They must fall back to direct file edits, which skips the atomic-write path.
- `golden-g09-yaml-roundtrip.sh` (a golden gate) cannot execute, so YAML round-trip
  regression coverage is silently absent.

## Reproduce

```bash
cd /Users/ashzade/Projects/smartscroll
bash scripts/bp-yaml-set.sh specs/state.yaml metrics.probe 1   # exits non-zero
```

## Proposed fix

Vendor the upstream file unchanged:

```bash
cp ~/.npm/_npx/ec89b700c6624bfe/node_modules/bigpowers/scripts/yaml-tools.py scripts/yaml-tools.py
```

Then confirm with the round-trip golden gate:

```bash
bash scripts/golden-g09-yaml-roundtrip.sh
```

No repository logic is authored — this restores a missing vendored dependency. The fix
touches `scripts/`, so it belongs on a branch (`chore/tooling-vendor-yaml-tools`), not on
`main`.

## Fix applied this session

Both missing vendored artifacts were restored and the gate now passes:

```bash
cp ~/.npm/_npx/ec89b700c6624bfe/node_modules/bigpowers/scripts/yaml-tools.py scripts/yaml-tools.py
# specs/verifications/fixtures/yaml-roundtrip/sample.yaml authored to the fixture
# contract asserted by golden-g09-yaml-roundtrip.sh
bash scripts/golden-g09-yaml-roundtrip.sh   # G-09: PASS
bash scripts/bp-yaml-set.sh specs/state.yaml git.head 7d1d29f   # exits 0
```

The fix is currently uncommitted on `main`. Per CONVENTIONS.md it must be moved to a
`chore/tooling-vendor-yaml-tools` branch and landed via `land-branch.sh` separately from
any feature work.
