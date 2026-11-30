# BUG — `docs/countable-story-format.md` is referenced by five skills but not shipped by bigpowers 2.96.1

- bug_id: 2026-11-25T16-40-00Z
- date: 2026-11-25
**Story:** e02s01 (found while authoring the e02 capsule)
- severity: medium
- priority: P2
- scope: bigpowers upstream (`docs/`), consumed by `plan-work`, `plan-release`, `slice-tasks`,
  `elaborate-spec`, `verify-work`
- status: open — worked around locally; needs an upstream report
- discovered_by: plan-work (e02 capsule authoring)

## Symptom

`plan-work` gates every story spec on a document that cannot be read:

> Story spec: `specs/epics/<capsule>/eNNsYY-<slug>.md` — populated countable-story-format with
> **all 20 sections**. Minimum maturity: 3 (Countable). Acceptance criteria in **§17**.

The link target is `../../../docs/countable-story-format.md`. It does not exist in the installed
tree, in the `_npx` copy, or in the published package.

## Root cause

The reference is broken upstream, not a local extraction problem. Verified three ways:

```
find ~/.pi/agent/npm/node_modules/bigpowers ~/.npm/_npx -iname "*countable*"   # 0 results
node -e "…require('bigpowers/package.json').version"                          # 2.96.1
tar tzf bigpowers-2.96.1.tgz | grep -c "docs/countable-story-format.md"       # 0
```

`npm view bigpowers version` also returns 2.96.1, so the latest published release does not ship
it either. The only file under `docs/` in the tarball is `docs/templates/AGENTS.md`.

## Impact — what is actually enforced

The prose contract is unenforceable, but one script does gate on it, and it checks far less than
"20 sections":

`scripts/lib/plan-consistency-check.sh:81`

```bash
grep -qE '^#{2,3} (17\.|Acceptance|Verification Script)' "$spec" \
  || report HIGH "Story $sid spec missing §17 acceptance criteria or Verification Script"
```

So the machine-checked requirement is one heading matching `## 17.`, `## Acceptance`, or
`## Verification Script`, plus a resolvable `spec:` field in the tasks file. Sections 2-16 and 19-20
are not read by any script in the repo or the package.

Five skills still *narrate* the 20-section requirement (`plan-release/SKILL.md:20`, `:105`,
`slice-tasks/SKILL.md:39`, `elaborate-spec/SKILL.md:66-71`, `verify-work/SKILL.md:48`), which means
agents either invent fifteen headings to look compliant, or silently ignore a stated gate. Neither is
acceptable, so the contract is recorded here.

## Recovered anchors

The only section identities any document states, from `elaborate-spec/SKILL.md:66-71` and
`plan-work/REFERENCE.md`:

| Section | Name | Source |
|---|---|---|
| §1 | Business narrative | elaborate-spec:67 |
| §5 | Solution and main flow | elaborate-spec:68 |
| §6 | Key constraints and alternative flows | elaborate-spec:69 |
| §17 | Acceptance criteria, Gherkin, required at maturity ≥ 3 | plan-work:133, verify-work:48 |
| §18 | Out of scope | elaborate-spec:71 |
| — | Requirements, with `ADDED`/`MODIFIED`/`REMOVED`/`RENAMED` before/after blocks | plan-work SKILL |
| — | Verification Script, Risks | plan-work REFERENCE template |

## Workaround adopted (this repo)

Story specs are written with the recovered anchors above, in the section order the anchors imply,
plus the shipped plan-work template body (type / risk / context, numbered steps each carrying
`→ verify: <cmd>`, Verification Script, Out of scope, Risks), and satisfy the enforced regex.
Numbering is **1, 5, 6, 17, 18** with the rest unnumbered, so a future upstream doc can be diffed
against real headings instead of against invented ones.

First specs written under this convention:

- `specs/epics/e02-depth-conversion-closure/e02s01-dive-deeper-fires-dcr.md`
- `specs/epics/e02-depth-conversion-closure/e02s02-no-mid-deck-signals.md`
- `specs/epics/e02-depth-conversion-closure/e02s03-honest-chapter-promise.md`

`plan-consistency-check` reports CRITICAL=0 HIGH=0 MED=0 on that capsule.

## Fix

Upstream: ship `docs/countable-story-format.md` in the package `files` list, or delete the 20-section
claim from the five skills and let `plan-consistency-check.sh` be the single contract.

Local: file the upstream report, and if it stays unfixed, promote the table above to
`specs/templates/countable-story-format.md` and point the project skills at it.

## Related

Same class of failure as `BUG-2026-11-25T15-27-22Z__bp-yaml-set-missing-yaml-tools.md`: a vendored
bigpowers artefact is referenced but absent from the install. That one was a missing file inside this
repo's `scripts/`; this one is missing from the published package itself.
