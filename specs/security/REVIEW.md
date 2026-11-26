# Security Review — branch `test/e03s01-media-render-contract`

**Date:** 2026-11-26 · **Reviewed range:** `main`…`cbe7473` (14 commits) · **Mode:** full-diff read, not a scanner
**Verdict:** no HIGH finding at confidence ≥ 8. Landing is not blocked. This record does **not** substitute for
`e04s02`, which remains the standing review of the media proxy and the auth surface. The prior record for
`fix/dcr-depth-conversion-closure` is preserved in git history and referenced from `state.yaml` `release.security_gate`.

## What the diff actually is

Two source files, two scripts, one CI step, three test files; the rest is specs:

| File | Change | Surface |
|---|---|---|
| `scripts/lib/headless-browser.mjs` | new shared Chrome lookup + raw-CDP client, moved verbatim from the DCR harness | spawns a local browser; talks CDP to 127.0.0.1 |
| `scripts/dcr-inflation-measure.mjs` | deletes its private `findChrome()`, imports the lib | none — refactor |
| `src/components/media/RiffleMediaViewer.tsx` | the 10s poster-grace timer now judges the mounted `<img>` and falls back instead of assuming load; comment + eslint-disable | client-side state transitions only |
| `tests/mediaRenderContract.test.ts`, `tests/fixtures/*` | render-contract harness: Vite dev middleware on an ephemeral port, Chromium over CDP, `Fetch.failRequest` interception of `https://media.invalid/*` | dev-time only |
| `.github/workflows/ci.yml` | step that discovers a browser and falls back to `npx --yes playwright@1 install` | CI supply chain |

No new route, no new SQL, no new external fetch in shipped code, no deserialization of a shape
the app did not already read. The component diff reads no data it did not already have.

## Traced flows (phase 3)

- **Untrusted data → `Runtime.evaluate`.** Every evaluated expression (`SAMPLE_EXPRESSION`,
  the mount/hang tokens at `:208`/`:450`) is a string constant in the test source. Card
  names discovered by `readdirSync` appear only in assertion messages, never inside code the
  browser evaluates. The deck payloads are hardcoded fixtures (`baseCard` in
  `mediaRenderContract.entry.tsx`) pointing at `media.invalid`; no `data/` or network content
  reaches an eval sink. **Not injectable.**
- **Command execution.** `spawn(chrome, [...])` uses no shell; every argument is a literal in
  `--name=value` form built from numeric parameters. Binary resolution honours
  `IMPECCABLE_BROWSER` — the same trust class as `PATH` for any developer tool. **No injection.**
- **Network.** The browser binds CDP to `127.0.0.1` for the lifetime of one test and is killed
  with its process group and temp profile (`killChrome`). Outbound media requests are
  intercepted with `Fetch.failRequest` before leaving the browser; the fixture page has no
  `fetch`/`XMLHttpRequest`/`innerHTML`/`eval` sinks. **No SSRF, no XSS sink.**
- **Secrets.** `git diff main...HEAD | grep -inE "sk-|ghp_|AKIA|password=|secret"` → the only
  hit is an audit-report line quoting that command. **Clean.**

## Suppressed-by-confidence notes (informational, < 8/10)

1. `launchHeadlessChrome` passes `--no-sandbox` — required for Chrome as root in containers;
   the page it loads is the repo's own fixture over localhost. Standard CI posture.
2. The CI fallback runs `npx --yes playwright@1 install` on `pull_request` events. It is a
   real package, the install is a fallback path, and no secret is in the job context — but the
   workflow has no `permissions:` block, which is a pre-existing gap worth closing separately.
3. `playwright@1` is major-pinned, not exactly pinned. Acceptable for an ephemeral runner;
   revisit if the workflow ever gains write-scoped tokens.

## Result

0 HIGH at confidence ≥ 8. Nothing requires `specs/security/EXCEPTIONS.md`.
