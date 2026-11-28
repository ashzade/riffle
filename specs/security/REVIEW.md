# Security Review — branch `feat/e01s01-runnable-p1-gate`

**Date:** 2026-11-28 · **Reviewed range:** `main`…`HEAD` (12 commits, 18 files, +2143/−368) ·
**Mode:** full-diff read, not a scanner
**Verdict:** no HIGH finding at confidence ≥ 8. Landing is not blocked. The prior record for
`test/e03s01-media-render-contract` is preserved in git history and referenced from `state.yaml`
`release.security_gate`.

## What the diff actually is

No runtime source. `git diff --name-only main...HEAD | grep -E '^(src|server)/'` is empty. The branch
adds a local quality gate and the evidence that the gate measures something:

| File | Change | Surface |
|---|---|---|
| `scripts/feed-audit.sh` | new gate: launches Chrome, opens the feed, inspects it over CDP, runs the detector | spawns a browser, talks CDP on loopback, writes a temp profile, evaluates JS |
| `.impeccable/config.json` | detector waiver for `cream-palette` | suppresses a rule; i.e. gate integrity |
| `tests/feedAuditGate.test.ts` | 17 contract tests, 6 of which spawn Chrome and the CLI | process spawning, loopback ports |
| `package.json` | `feed:audit` script | invocation |
| `.gitignore`, `DESIGN.md`, `specs/**` | docs and status | no execution |

## Findings

### Fixed in this review: the checkout path was interpolated into evaluated JS

The browser lookup was:

```bash
node --input-type=module -e "import { findChrome } from '${ROOT}/scripts/lib/headless-browser.mjs'; …"
```

`ROOT` comes from `BASH_SOURCE`, so it is attacker-influenceable in the sense that a repository can
be cloned to a path chosen by someone else. A directory name containing a single quote made the
spliced string syntax-invalid; a name containing `'; require('child_process').…` made it code. It was
never shell injection — the value is quoted in bash — but it was string injection into a JS source
literal, which is the same class of mistake the script had already avoided twice elsewhere (the CDP
probe passes its port and target through `FEED_AUDIT_PORT` / `FEED_AUDIT_TARGET` rather than
splicing them into `-e`).

Measured, not argued. With `ROOT=/tmp/od'd repo`, the old form dies in the *parser*:

```
import { findChrome } from '/tmp/od'd repo/scripts/lib/headless-browser.mjs';
                                     ^
SyntaxError
```

which is proof the path was being read as code. The new form prints
`file:///tmp/od%27d%20repo/…` — the same bytes become an argument, and the only failure left is a
missing file.

Now the path travels in the environment and is converted with `pathToFileURL`:

```bash
FEED_AUDIT_RESOLVER="${ROOT}/scripts/lib/headless-browser.mjs" node --input-type=module -e "
  const mod = await import(pathToFileURL(process.env.FEED_AUDIT_RESOLVER).href); …"
```

`tests/feedAuditGate.test.ts` pins all three halves: the env assignment, the `pathToFileURL` call,
and the absence of `from '${ROOT}`. That last assertion is the one that would have failed before the
fix and cannot be satisfied by an equivalent-looking rewrite.

### Accepted, with rationale: `--no-sandbox` on the headless launch

`scripts/feed-audit.sh:108` launches Chrome with `--no-sandbox`, which removes the renderer sandbox
that would otherwise contain a compromised page. Three things bound the exposure, and none of them is
my judgment alone:

- It is the established pattern in this repo, not a new decision: the shared helper
  `scripts/lib/headless-browser.mjs:121` and `scripts/dcr-inflation-measure.mjs:295` pass the same
  flag, and CI containers cannot run the setuid sandbox without extra privileges.
- The browser gets a fresh `mktemp -d` profile that is removed by the EXIT trap, so it holds no
  signed-in state, no cookies, and no user data to exfiltrate.
- It navigates only to a URL the operator chose via `FEED_AUDIT_URL` (default
  `http://localhost:3000/feed`) and to `about:blank`. This is a local development gate; it is not
  pointed at arbitrary third-party content by anything in the repo.

The residual is real but local, and removing the flag would break the gate in CI, which is the only
place the contract tests can run their browser assertions. Not a HIGH finding at confidence ≥ 8.

### Accepted: the DevTools port is unauthenticated for the life of the run

`--remote-debugging-port` (default 9333) grants full CDP — evaluate, navigate, read the DOM — to any
process that can reach `127.0.0.1:9333` while the gate runs (tens of seconds). Chrome binds it to
loopback, so the audience is other local processes, i.e. code already running as this user, which is
outside the threat model for a dev-time gate. Tests use high ports (9494/9497/9498) for the same
reason. Recorded, not fixed.

### Gate integrity: what can silence the gate, and what now stops that happening quietly

The detector reads `.impeccable/config.json` from the repo, so any commit can suppress a rule. The
first version of this waiver was a project-wide `ignoreValues` entry whose reason named a story that
does not exist. Three assertions now make that shape impossible to commit by accident:

- `files` must equal exactly `["http://127.0.0.1:3000/feed*", "http://localhost:3000/feed*"]` — the
  audited route, not the dev origin, and not `*`. A widened glob fails the suite (controls 4, 24, 31).
- the `reason` string must name `specs/bugs/BUG-2026-11-27T22-20-00Z__cream-page-ground-waived-without-an-owner.md`,
  and that file must exist on disk (control 25). The waiver is owned by a record, not by prose.
- no `ignoreRules` form is accepted anywhere in the config.

Separately, the gate can no longer pass while measuring nothing: dead server, wrong app, and unmounted
shell all exit 1 before the detector runs, and the browser-dependent tests fail rather than skip under
CI, because a skip in the one environment that installs a browser is how a control disappears.

## Checks that came back clean

- No secrets in the diff (`sk-`, `ghp_`, `AKIA`, private key blocks, service-role keys).
- No `gh issue create`, no direct `api.github.com` calls; `gh` appears only in workflow files that
  already existed.
- No new dependencies; the detector is pinned (`impeccable@4.11.1`) and the cache is used only when it
  reports the pinned version.
- All unquoted expansions in the script are quoted or derived from a constant; `set -euo pipefail`
  holds, and the one deliberate `set +e` window opens immediately before the detector call and closes
  on the line that captures its status.
