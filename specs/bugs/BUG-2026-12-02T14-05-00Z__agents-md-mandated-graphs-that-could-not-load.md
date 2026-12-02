# BUG-2026-12-02T14-05-00Z — AGENTS.md mandated two graphs, and neither could load

**Date:** 2026-12-02
**Severity:** medium
**Priority:** P2
**Scope:** `bp-plan-graph.json`, `bp-review-graph.json`, `.pi/agents/*.md`, `AGENTS.md`
**Status:** fixed — both graphs rewritten to the tool schema and pinned by `tests/agentGraphSchema.test.ts`
**Fixed:** 2026-12-02
**Story:** found during e06 planning
**Anchors:** `tests/agentGraphSchema.test.ts`, `AGENTS.md` §Project/Agent Rules

## Symptom

`AGENTS.md` was amended on 2026-12-02 to say, in the fenced project block:

> **However, read-only `agent_team` graphs (`bp-plan-graph.json` and `bp-review-graph.json`) ARE
> enabled and MUST be used** for planning (`bp-planner`), architecture/code critique
> (`bp-architect-critic`), and Impeccable UI/UX review (`ui-design-critic`).

Three parts of that sentence were false at the same time:

1. `bp-plan-graph.json` did not exist. The file on disk was `bp-lifecycle-graph.json`.
2. Both graph files were rejected by the tool before any child launched. `agent_team start` with
   `graphFile: "bp-lifecycle-graph.json"` returned 8 schema errors:
   `authority.allowFilesystemWrite` and `authority.allowShell` are not authority keys, two step ids
   used underscores (`plan_slice`, `arch_critique`) where the pattern is `^[a-z][a-z0-9-]{0,62}$`,
   both `agent.ref` values used `workspace:`, which is not a library source (`package|user|project`),
   and one step spelled its dependency `dependsOn` instead of `needs`.
3. `library.sources` had been dropped, so even a correctly named `project:bp-planner` ref had no
   source to resolve from.

## Why this is filed rather than cosmetic

The instruction is a mandate, so an agent that obeys it spends a turn discovering it cannot. Because the
rejection happens at `start`, before any child process exists, the failure is a clean error with no
partial work — which is exactly why nothing downstream ever noticed: no gate, no test, and no CI step had
ever asked the tool to load those files. This is the shape this repo keeps fixing — a control that cannot
see that it never ran (`BUG-2026-11-29T23-05-00Z`).

The second-order risk is worse than the wasted turn. A graph that reads as ordinary JSON but is
schema-invalid looks like a working workflow, so a future reviewer checking "did the plan get critiqued
by a second agent?" would find a mandate on disk and no evidence anyone could have satisfied it.

## Fix

`bp-lifecycle-graph.json` is renamed to `bp-plan-graph.json` — the name the mandate actually cites — and
keeps only the two read-only planning steps. `bp-review-graph.json` is rewritten to the same shape. Both
declare `library.sources: ["project"]`, kebab-case step ids, `needs` for the one edge, and
`authority: { allowFilesystemRead: true }` with no shell or mutation grant, because this harness denies
both to detached children.

`bp-review-graph.json` carries one thing the old file did not: a `{{CHANGED_FILES}}` placeholder in every
task. Children here have no shell, so no lane can compute `git diff --name-only` for itself. Without a
declared substitution point a reviewer would silently audit whatever it guessed, and a guessed review
reads exactly like a review that passed. The prompt returns `VERDICT: BLOCKED` if the placeholder reaches
the child unsubstituted.

`.pi/agents/bp-worker.md` and `.pi/agents/bp-validator.md` are deleted. Both declared `tools: … write,
bash`, which the graph authority now refuses to grant, so keeping them would mean keeping agents that
cannot be launched. `.pi/agents/ui-design-critic.md` was mid-sentence at "with exact file/line number"
and instructed the child to run `npx impeccable detect` through bash; it is finished and now states the
parent's half of that split instead.

## Regression test

`tests/agentGraphSchema.test.ts` re-states the tool's own patterns rather than inventing them, and checks
six things per graph: allowed key sets, authority key names and the read-only mandate, step-id and ref
patterns, `needs`/`after` referential integrity, acyclicity, and that every `project:` ref resolves to a
`.pi/agents` file whose frontmatter name matches and whose declared tools are read-only. It also asserts
that every graph file `AGENTS.md` cites exists — the citation is part of the contract.

Twelve mutations were run against the fixed files, each expected to turn the gate red on a named
assertion: shell grant, invented authority key, underscore id, `workspace:` ref, `dependsOn`, missing
`library.sources`, deleted graph file, missing scope placeholder, dependency cycle, unknown `needs`
target, an agent declaring `write`, and a task ordering the child to run a backticked command. All
twelve went red for the expected reason; the restored tree is green.

## Not fixed by this record

Rewriting the graphs makes them loadable. It does not make a child runnable under every parent process.
That is `BUG-2026-12-02T14-10-00Z`.
