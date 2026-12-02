# BUG-2026-12-02T14-10-00Z — agent_team children re-exec the parent's entry point, so pi-web launches no child

**Date:** 2026-12-02
**Severity:** high
**Priority:** P1
**Scope:** `pi-multiagent` 0.9.8 `extensions/multiagent/src/child-launch.ts` → `getPiInvocation()`; consequence for `AGENTS.md`, `bp-plan-graph.json`, `bp-review-graph.json`
**Status:** open — root cause proven; the defect is in the installed package, not this repository
**Story:** found during e06 planning
**Anchors:** `AGENTS.md` §Agent Rules, `tests/agentGraphSchema.test.ts`

## Symptom

`agent_team start { graphFile: "bp-plan-graph.json" }` now returns a `runId` — validation passes, both
`project:` refs resolve, effective tools are `read,grep,find,ls`. Then the first step dies in under a
second:

```
- plan-slice: failed  stopReason="Subagent closed before agent_end."
- #7 diagnostic step=plan-slice stderr [done] error: unknown option '--mode'
```

`arch-critique` is then blocked, not because its input was bad, but because its dependency failed. Nothing
was read, nothing was planned.

## Root cause

`getPiInvocation()` builds the child command from the *parent's own* launch identity before it ever
consults `PATH`:

```ts
const currentScript = process.argv[1];
…
if (currentScriptPath && existsSync(currentScriptPath) && isExecutableFile(process.execPath) && …)
  return { command: process.execPath, args: [currentScriptPath, ...args] };
…
const command = resolvePiCommandFromPath(process.env.PATH ?? "", cwd);
```

That is sound when the parent is the `pi` CLI — then `argv[1]` *is* the CLI, and re-execing it with
`--mode rpc` is exactly right. It is wrong when the parent is a wrapper around `pi`. This session runs
under `pi-web`:

```
$ ps -o command= -p 31379
node /opt/homebrew/bin/pi-web
```

so the child becomes `node /opt/homebrew/bin/pi-web --mode rpc …`. `pi-web` is a Next.js launcher
(`bin/pi-web.js` spawns `next`); its own option parser has no `--mode`:

```
$ node /opt/homebrew/bin/pi-web --mode rpc --no-context-files </dev/null
Unknown option '--mode'. To specify a positional argument starting with a '-', …
```

The child exits immediately, and the run reports `Subagent closed before agent_end.`

The guard is reachable and its assumption is the defect: there is no check that `argv[1]` is a `pi` CLI,
and no override. Grepping the package's source for an escape hatch finds one environment read
(`process.env.PATH`) and no `piCommand`/`PI_MULTIAGENT_*` setting:

```
$ grep -rn "process.env." ~/.pi/agent/npm/node_modules/pi-multiagent/extensions/multiagent/src/*.ts
child-launch.ts:92:  const command = resolvePiCommandFromPath(process.env.PATH ?? "", cwd);
```

The `PATH` fallback would have worked. `~/.pi/agent/bin/pi` is 1.7.0 and speaks RPC on these exact
arguments — `pi --mode rpc …` streams RPC JSON (`extension_ui_request` records) rather than exiting.

## Reproduction

```bash
node --import tsx -e "
const m = await import('/Users/ashzade/.pi/agent/npm/node_modules/pi-multiagent/extensions/multiagent/src/child-launch.ts');
console.log(m.getPiInvocation(['--mode','rpc','--tools','read,grep,find,ls'], process.cwd()));
"
# → { command: '<node>', args: ['<argv[1]>', '--mode', 'rpc', …] }   # whatever argv[1] happens to be
```

Run that under `pi-web` and `argv[1]` is `/opt/homebrew/bin/pi-web`; run it under `pi` and it is the pi
CLI. The launcher inherits the parent's identity, so the same graph that works in one harness cannot
start in the other.

## Why this is filed rather than patched here

The defective file lives in a user-level installed package
(`~/.pi/agent/npm/node_modules/pi-multiagent`). Editing it would change every project on this machine,
would be silently reverted by the next `pi update`, and would not be reviewed anywhere. Per the
fix-or-log ladder in `CONVENTIONS.md`, this is the log rung: the defect has a proven root cause and no
in-repo fix.

The upstream fix is small and testable: only re-exec `argv[1]` when it resolves to a `pi` CLI (or accept an
explicit `PI_MULTIAGENT_PI_BIN`), otherwise fall through to `resolvePiCommandFromPath()`. A regression
control is available at no cost — assert that a parent whose `argv[1]` is a non-pi wrapper yields a
command whose first argument is a real `pi` entry point.

## What this repo does meanwhile

`AGENTS.md` states the constraint instead of mandating the workflow: use `agent_team` graphs when the
parent is the `pi` CLI, and do the planning/review pass in-parent when `PI_WEB_HOSTNAME` is set. That is
detectable from the environment, so an agent does not have to burn a failed `start` to learn it. The
parent-side review path is already proven on this project — the e01s01 critique ran as `agent_team` run
`r2` under a `pi` parent, and `specs/verifications/REVIEW-2026-11-30-closeout-dual-blind.md` records the
separate model-availability failure that is not this bug.
