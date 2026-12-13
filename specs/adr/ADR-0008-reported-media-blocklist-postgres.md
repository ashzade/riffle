# ADR-0008 — Reported media blocklist: Firestore → Postgres

Status: Accepted | Date: 2026-12-12 | Story: audit finding DC2 (`docs/AUDIT_REPORT.md` §5.3); owner ruling recorded directly (no epic) | Supersedes: —

## Context — what was true in the repo when this decision was recorded

The reported-media blocklist — the permanent "never show this asset again"
list — was persisted across **three** backends at commit `32b6c9a`: the
in-memory key set + disk mirror (`server/reportedMediaStore.ts`), Firestore
(`reported_media` collection in the AI-Studio Firebase project
`smartscroll-513413`), and localStorage on the client
(`src/services/mediaSuppression.ts`). The product already runs a Postgres
layer (`src/db/`) for every other durable surface.

Evidence, read at `32b6c9a`:

- The Firestore blocklist functions live in `src/firebase.ts:158` ff.
  (`writeReportedMediaToFirestore`, `fetchReportedMediaFromFirestore`,
  `subscribeToReportedMedia`); the same file's `auth`/`getAuth` exports
  (`src/firebase.ts:2,24`) have **zero consumers** outside the file
  (`docs/AUDIT-RESULTS.md` item 9).
- `src/services/mediaSuppression.ts` was the only importer of `../firebase`
  (imports at `:17-21`): it raced the `/api/report` POST against a direct
  client→Firestore write (`:371`), fetched the collection at boot (`:200`),
  and held a realtime `onSnapshot` listener open (`:213`).
- `server/reportedMediaStore.ts` mirrored every report to Firestore over REST
  (`syncFromFirestore` ~`:106`, `pushReportToFirestore` ~`:169`), reading its
  credentials from `firebase-applet-config.json` via a `process.cwd()`
  literal (`:19-28`).
- The server enforces the guarantee: `POST /api/report`
  (`server.ts:850`) records to disk + Firestore and strips reported media
  from the live pool; `GET /api/reported-media` (`server.ts:840`) is a
  deliberate public keys-only endpoint (audit fix #2 deviation, pinned by
  `tests/adminGetGate.test.ts`).
- **The blocklist is not empty.** 78 active documents
  (measured 2026-12-12, Firestore REST `runQuery` `active == true` against
  `smartscroll-513413`, via this story's backfill script; corroborates the
  read-only measurement recorded in the audit trail on the same date).

Owner ruling, 2026-12-11 (DC2): **MIGRATE** — move the blocklist to Postgres,
verify the migrated data, and only then remove the dead Firebase layer.

## Decision

The Postgres `reported_media` table
(`src/db/schema.ts:197-213`, migration `drizzle/0003_tense_wilson_fisk.sql`,
additive: CREATE TABLE + one index) is the canonical blocklist store; the
server store merges active rows at boot and upserts new reports in the
background, and the client talks only to `/api/reported-media`. The dead
Firebase layer is removed in a second commit of the same story, strictly
after the migrated blocklist is verified (78/78 rows backfilled, idempotent
re-run, end-to-end probe).

**In scope:**

- The `reported_media` table + migration; server store rewiring
  (`server/reportedMediaStore.ts` — `loadFromDb`, `upsertReportInDb`,
  `isRemoteSyncDisabled` honoring `NODE_TEST_CONTEXT`,
  `DISABLE_REMOTE_SYNC=1`, and the legacy `DISABLE_REMOTE_FIRESTORE_SYNC=1`
  Render kill-switch name).
- Client rewiring (`src/services/mediaSuppression.ts`): all `../firebase`
  imports and call sites removed; `/api/report` is the single write path;
  boot hydration from `/api/reported-media` kept.
- One-shot backfill (`scripts/backfillReportedMediaToDb.ts`, run twice:
  78 inserted / 0 skipped, then 0 inserted / 78 skipped) — deleted in the
  removal commit, since it reads a config file that commit deletes.
- Removal commit (same story): `src/firebase.ts`,
  `firebase-applet-config.json`, `firestore.rules`,
  `firebase-blueprint.json`, the `firebase` and
  `@firebase/eslint-plugin-security-rules` deps, and their config
  references (eslint, vite manualChunks, Dockerfile COPY, deploy-check note).

**Out of scope:**

- Deleting the Firebase project `smartscroll-513413` itself — owner action,
  outside the repo.
- The PNG share payload (DC3, owner: KEEP), the duplicate menu components
  (DC4), and the operator-surface trim (DC5) — separate cards.
- `GET /api/reported-media` public exposure — confirmed as shipped, not
  modified (still the boot-hydration path for every client).
- Status sync in `docs/AUDIT_REPORT.md` / `docs/AUDIT-RESULTS.md` — owned by
  card t_5f11d6f7 after this story lands; the statuses are intentionally
  NOT edited here.

## Consequences

**What must now be true:**

- Postgres is the canonical blocklist store: every server boot merges active
  `reported_media` rows into the in-memory key set, every report upserts
  idempotently on `report_id`, and the never-reappear guarantee is enforced
  server-side (pool/feed strip), independent of any client.
- The disk JSON mirror (`DATA_DIR/reportedMedia.json`) remains as the
  offline fallback; with `SQL_HOST` unset the db layer no-ops and the store
  degrades to disk-only, exactly as before.

**What is no longer true:**

- The realtime cross-session push is gone: the Firestore `onSnapshot`
  listener no longer exists, so a new report reaches other open sessions at
  their next page load (boot hydration from `/api/reported-media`) instead of
  instantly. Accepted trade-off — the server-side strip already guarantees
  the asset leaves the pool for everyone; only the live-session edge shrinks.
- The client no longer writes to a database directly; `/api/report` is the
  single write path (no more client/server write race).

**What is not yet true:**

- At this commit the Firebase files and deps still exist on disk — the
  removal is the same story's second commit and is gated on the migration
  verification actually passing (backfill counts + end-to-end probe), per the
  owner's hard ordering. Nothing beyond what ships in these two commits.

## Alternatives considered

- **Keep Firestore as a third backend** (justify the 4th…3rd backend). Rejected:
  it keeps a second credential set (`firebase-applet-config.json` with a
  public API key baked into the client bundle), a REST-sync layer the server
  must maintain by hand, and a boot-time dependency on an AI-Studio-era
  project the product no longer otherwise uses — for data the Postgres layer
  already persists with migrations, typed schemas, and transactional
  idempotency (`ON CONFLICT`) the hand-rolled REST mirror lacks.
- **Migrate but keep the dead auth export / Firebase files.** Rejected: the
  `auth`/`getAuth` exports have zero consumers, and keeping
  `firebase-applet-config.json` in the image only to satisfy a deleted import
  path preserves the exact complexity DC2 was raised to remove (audit F6),
  including the Dockerfile COPY that once broke a deploy over it
  (`scripts/deploy-check.mjs` incident note 2).