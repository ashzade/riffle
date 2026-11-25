# Riffle — Agent Conventions

Rules for every AI agent working in this repository. `AGENTS.md` is the session spine; this file is the doctrine. Read both before any git or GitHub operation.

## Commits and Branches

- Use Conventional Commits (`fix(feed): …`, `feat(media): …`). semantic-release derives version bumps from them.
- NEVER commit directly to `main`. Create a feature branch.
- Land solo work with `land-branch.sh` (`GIT_BIGPOWERS_LAND=1`). Do not open `gh pr` unless asked.
- Never delete an unmerged branch. Fold a superseded branch with `git merge -s ours <branch>` first, then `git branch -d`.

## Always Green / Shift Left

Catch defects at the cheapest stage: 1 unit here beats 10 at review beats 100 in production.
- Preflight = `npm run typecheck && npm run lint && npm test`. It MUST be green before you write the next feature.
- CI (when configured) MUST be green before release.
- Run the narrowest check that reproduces your change first; run full Preflight before every land.

## Discovered Defects — fix-or-log ladder

When you find a defect you did not cause, DO NOT ignore it and DO NOT silently refactor around it.
1. **quick-fix** — trivial data-only change with no logic risk.
2. **fix-bug** — anything with logic; write a failing test first.
3. **specs/bugs/BUG-\*.md** — when neither fits in the current task, log it and continue.
Commit discovered fixes separately from feature work.

## Banned dismissive phrases

| Do NOT say | Instead |
|------------|---------|
| "pre-existing" | fix-or-log via the ladder above |
| "unrelated to my session" | verify ownership, then log a BUG-\*.md |
| "not introduced by my changes" | state the defect and the plan |
| "out of scope" (to ignore a red gate) | a red gate is always in scope |

## Testing

- `npm test` runs node:test via tsx against `tests/*.test.ts` with isolated `DATA_DIR`/`LOG_DIR`.
- Follow develop-tdd: failing test first, then the minimum code that passes it.
- UI changes require a headless screenshot verification pass before review.

## Defensive code categories in scope

- **Timeout** — every external fetch (Wikipedia, media proxy, Gemini) MUST carry an explicit timeout and honor caller signals.
- **Retry** — retry transient transport errors with backoff; NEVER retry a terminal API status.
- **Terminal quota handling** — Gemini 429s are terminal; fail the unit durably into the upgrade queue.
- **Graceful degradation** — media failures MUST fall back: poster → lead image → gradient plate. Never render a blank void.
- **Rate limit** — respect external quotas (YouTube, Wikimedia); track them in `data/*Quota.json`.
- **Circuit breaker** — session-blacklist un-embeddable assets (`brokenYouTubeEmbeds` pattern).

## Stack conventions

- API shape: routes → handlers → services → repositories (`server/`, `src/db/`).
- Use structured JSON logging via pino.
- Named exports only; match existing module style.
- Validate environment variables at boot. Never log secrets or full auth tokens.
- Never use `any` on public API types.

## Output locations

- All planning, specs, ADRs, bug reports, and verification records go in `specs/`.
- `specs/state.yaml` is the session cockpit; update it on handoff.
- User prose in `AGENTS.md` outside `bigpowers:*` fences is sacred — replace fenced content only.

## Glossary

Canonical domain vocabulary lives in PRODUCT.md and specs/product/GLOSSARY_LATEST.yaml. Do not invent synonyms.

## Related Skills

- seed-conventions (this file)
- define-language / model-domain (keep glossary and PRODUCT.md in sync)
- impeccable (front-end design quality; reads PRODUCT.md / DESIGN.md)
- audit-code → request-review → respond-review
- develop-tdd + enforce-first (test authoring)
- validate-contracts (cross-boundary data shape checks)
