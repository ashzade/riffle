# Riffle — AI Agents

> **Multi-agent context** — This file is the canonical project context for **Cline**, **Aider**, **OpenCode**, and other AGENTS.md-native tools. Claude Code and Cursor read it via the `CLAUDE.md` symlink.

Read CONVENTIONS.md before any GitHub or git operation.

## Development Workflow
- Always follow the `bigpowers` methodology for planning, coding, debugging, and verification in this repository.
- Before starting any task or after an interruption, read `specs/state.yaml` and load the matching `bigpowers` skill (such as `survey-context`, `plan-work`, or the skill listed in `handoff.next_skill`).
- Use `agent_team` (`/skill:pi-multiagent`) for read-only planning, architecture critique, and Impeccable UI/UX design reviews (`bp-planner`, `bp-architect-critic`, `ui-design-critic`), then execute code changes, tests, and `scripts/land-branch.sh` in the parent session.
- Scope every run to ONE story (`eNNsNN`) at a time and stop after landing.


## Front-End & UI Design Quality
- When creating or modifying any front-end, UI, layout, or styling code, load the `impeccable` skill and respect `PRODUCT.md` and `DESIGN.md` if present.
- After front-end changes, before final verification, run an `impeccable` review pass (`audit` and `polish`).
- Also run `npx impeccable detect` on modified UI files to catch anti-patterns, spacing/contrast issues, and layout bugs.

<!-- BEGIN bigpowers:context-routing -->
## Context Routing

| Glob | Load |
|------|------|
| `src/components/**` | `PRODUCT.md`, then the `impeccable` skill |
| `server/**`, `src/db/**` | `specs/tech-architecture/tech-stack.md` |
| `specs/**` | `specs/state.yaml` first; follow `handoff.next_skill` |
| `scripts/**` (app tools) | matching npm script in `package.json` |
<!-- END bigpowers:context-routing -->

<!-- BEGIN bigpowers:learned-preferences -->
## Learned User Preferences

- User reviews UI changes through headless screenshots before merge (see prior `fix(feed)` sessions).
- User approved the solo-git flow: local `land-branch.sh`, no `gh pr` ceremony.
- Always lead with a recommendation: when options exist, name the one to take and why,
  before listing alternatives.

## Workspace Facts

- `scripts/` mixes app tools (tracked, invoked by npm scripts) and vendored bigpowers helpers (`bp-*`, `validate-*`, `run-*`, `lib/`).
- Never symlink over `scripts/`; git reports symlinked tracked files as deleted.
- Land with the **repo's** `scripts/land-branch.sh`. The installed copies under
  `~/.npm/_npx/*/node_modules/bigpowers/scripts/` are upstream and lag this repo's fixes: one of them
  landed `main` without story trailers and printed "Branch: … (removed)" for a branch git had refused
  to delete.
- A squash land executes the **default branch's** copy of `scripts/land-branch.sh`, because the working
  tree is still on `main` when the script runs. A branch that edits the land script therefore shows no
  effect until the *following* land; the script warns when its own copy is newer than `main`'s.
- Git guard hooks block direct commits and merges on `main`, `git branch -D`, `git restore`, and `git clean`.
<!-- END bigpowers:learned-preferences -->

<!-- BEGIN bigpowers:project -->
## Project

Riffle turns Wikipedia articles into swipeable narrative card decks.
Stack: TypeScript, React + Vite frontend, Express server (`server.ts`), Supabase Postgres (drizzle-orm), Gemini (`@google/genai`), pino logging.

## Commands

| Action | Command |
|--------|---------|
| Run | `npm run dev` |
| Test | `npm test` |
| Test + coverage gate (>=80% lines) | `npm run test:coverage` |
| Build | `npm run build` |
| Lint | `npm run lint` |
| Typecheck | `npm run typecheck` |
| Preflight | `npm run typecheck && npm run lint && npm test` |
| Land (solo) | `GIT_BIGPOWERS_LAND=1 bash scripts/land-branch.sh <branch> "<msg>"` |
| CI | `gh pr checks` (when a PR is open) |

## Test

`npm test` — node:test via tsx, isolated `DATA_DIR`/`LOG_DIR` under /tmp.

## Lint

`npm run lint`; types via `npm run typecheck`.

## Build

`npm run build` (vite); deploy gate: `npm run deploy:check`.

## Architecture

A sourcing pipeline (fetch → Gemini curation → deck pool in Postgres/`data/`) feeds a mobile-first feed UI (`TopicRow` → `NarrativeHookCard`/`StatementTwistCard`/`SummaryCard`). `RiffleMediaViewer` renders proxied media with report/replace flows; user signals flow back into feed decisions.

## Conventions

- Use Conventional Commits; semantic-release derives version bumps.
- Work on feature branches; land via `land-branch.sh` (solo-git mode).
- Named exports only; match existing module style.
- Validate env at boot; never log secrets or full auth tokens.
- Never use `any` on public API types.

- Detached `agent_team` graphs are read-only by design and are the required path for planning and critique: `bp-plan-graph.json` (planner → architect critic) and `bp-review-graph.json` (impeccable `ui-design-critic` + architect critic, run in parallel). Children get `read, grep, find, ls` only — never bash, never edit/write — so every file change, test run, and `scripts/land-branch.sh` stays in the parent. `tests/agentGraphSchema.test.ts` pins both files to the tool's schema: a hand-edit the tool would reject fails `npm test` instead of costing a launch attempt.
- **A graph only launches when the parent session is the `pi` CLI** (`pi`, i.e. `~/.pi/agent/bin/pi`). `agent_team` builds the child command from the parent's own entry script, so under `pi-web` the child becomes `node …/pi-web --mode rpc …`, which dies at spawn with `Unknown option '--mode'` and the step reports `Subagent closed before agent_end.` See `specs/bugs/BUG-2026-12-02T14-10-00Z__agent-team-children-re-exec-the-parent-entry-point.md`. If `PI_WEB_HOSTNAME` is set, do the planning/critique pass in-parent and say why; do not promise a graph run.

## Never

- Never dismiss reproducible gate failures as pre-existing or out of scope.
- Never proceed on red Preflight or red CI — invoke quick-fix or fix-bug first.
- Never commit directly to `main`; use a feature branch and `land-branch.sh`.
- Never delete an unmerged branch; fold superseded branches with `git merge -s ours` first.
- Never bypass permission guards or safety hooks.
- Never touch `data/` production JSON by hand; use pipeline scripts.

## Agent Rules

- **Workflow Mandate:** Use bigpowers skills (e.g. `plan-work`, `develop-tdd`) for structured work.
- **Always Green:** Preflight and CI must be green before forward work.
- Read specs/ and CONVENTIONS.md before writing code.
- Write the minimum code that solves the stated problem.
- Run tests after every change. Show evidence before declaring done.
- All planning output goes in specs/.

## Token Economy — Minimal Footprint

1. **Check existing dependencies first.** DO inspect what your current dependencies already do before adding a package or writing your own code.
2. **Prefer mature, maintained libraries.** DO NOT rewrite a capability a maintained library provides without a documented reason.
3. **Copy validated patterns.** DO study how established products solve the same problem before inventing a new approach.
4. **Keep the simplest working implementation.** DO write the least code that satisfies the stated requirement. NEVER add preventive abstraction or unused config layers.
<!-- END bigpowers:project -->
